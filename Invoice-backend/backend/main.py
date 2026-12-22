"""FastAPI backend for Corrigo Invoice Automation."""
from __future__ import annotations

import base64
import binascii
import json
from datetime import datetime
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .corrigo_service import execute_corrigo_transfer, upload_pdf_with_retry
from . import database
from .excel_service import (
    clear_excel_tracker,
    delete_excel_rows,
    find_excel_record_by_invoice_number,
    find_excel_record_by_po,
    identifiers_match,
    list_excel_records,
    merge_excel_records,
    update_excel_record,
)
from .models import (
    ALBExcelRecord,
    ExtractedInvoiceData,
    SOPStatus,
    SubmitInvoiceRequest,
    SubmitInvoiceResponse,
    UploadTargetStatus,
    ValidateAndPrepareRequest,
    ValidationReport,
)
from .pdf_extractor import (
    extract_invoice_from_pdf,
    is_work_order_sheet,
    rebucket_extracted_invoice,
    rebucket_tjx_invoice,
    render_pdf_page_png,
)
from .project_context import (
    PROJECTS,
    current_project,
    ensure_project_dirs,
    reset_project,
    set_project,
)
from .validator import validate_and_build_payload

ROOT_DIR = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT_DIR / "Invoice-database"
ALB_PDF_DIR = DATA_DIR / "alb_pdfs"
UPLOADED_PDF_DIR = DATA_DIR / "uploads"
UPLOADED_EXCEL_DIR = UPLOADED_PDF_DIR / "excel"
ALB_EXCEL_PATH = DATA_DIR / "alb_tracker.xlsx"
TJX_DATA_DIR = ROOT_DIR / "Invoice-database-tjx"
TJX_PDF_DIR = TJX_DATA_DIR / "tjx_pdfs"
TJX_UPLOADED_PDF_DIR = TJX_DATA_DIR / "uploads"
TJX_UPLOADED_EXCEL_DIR = TJX_UPLOADED_PDF_DIR / "excel"
TJX_EXCEL_PATH = TJX_DATA_DIR / "tjx_tracker.xlsx"
FRONTEND_DIR = ROOT_DIR / "Invoice-frontend"
FRONTEND_DIST_DIR = FRONTEND_DIR / "dist"


def uploaded_pdf_dir() -> Path:
    return TJX_UPLOADED_PDF_DIR if current_project() == "tjx" else UPLOADED_PDF_DIR


def uploaded_excel_dir() -> Path:
    return TJX_UPLOADED_EXCEL_DIR if current_project() == "tjx" else UPLOADED_EXCEL_DIR


def sample_pdf_dir() -> Path:
    return TJX_PDF_DIR if current_project() == "tjx" else ALB_PDF_DIR


def excel_path() -> Path:
    return TJX_EXCEL_PATH if current_project() == "tjx" else ALB_EXCEL_PATH


def apply_project_rebucket(extracted: ExtractedInvoiceData) -> ExtractedInvoiceData:
    if current_project() == "tjx":
        return rebucket_tjx_invoice(extracted)
    return rebucket_extracted_invoice(extracted)


def _registry_key(pdf_id: str) -> str:
    return f"{current_project()}:{pdf_id}"


ensure_project_dirs("corrigo")
ensure_project_dirs("tjx")

# In-memory registry mapping pdf_id -> Path for fast page rendering
PDF_REGISTRY: dict[str, Path] = {}
PDF_EXTRACTION_CACHE: dict[str, tuple[float, ExtractedInvoiceData]] = {}

app = FastAPI(title="Corrigo Invoice Automation API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def project_middleware(request: Request, call_next):
    project = request.query_params.get("project") or request.headers.get("x-project")
    token = set_project(project)
    try:
        return await call_next(request)
    finally:
        reset_project(token)


class UploadPDFRequest(BaseModel):
    filename: str
    content_base64: str
    po_number: Optional[str] = None
    replace_previous_uploads: bool = False


class UploadExcelRequest(BaseModel):
    filename: str
    content_base64: str


class AutoSaveInvoiceRequest(BaseModel):
    extracted: dict
    excel_record: Optional[dict] = None
    corrigo: dict
    confirmations: dict
    repair_category_override: str = ""
    agent_name: str = "Universal Agent"


class DeleteInvoiceRequest(BaseModel):
    po_number: str


class BulkDeleteInvoicesRequest(BaseModel):
    po_numbers: list[str]


class BulkDeleteByInvoiceRequest(BaseModel):
    invoice_numbers: list[str]


class RetryUploadRequest(BaseModel):
    pdf_id: str
    target: str
    simulated_failures: int = 0


class LookupResponse(BaseModel):
    po_number: str
    excel_record: Optional[ALBExcelRecord] = None
    extracted: Optional[ExtractedInvoiceData] = None
    available_pdfs: list[ExtractedInvoiceData] = Field(default_factory=list)
    lookup_warnings: list[str] = Field(default_factory=list)
    saved_draft: Optional[dict] = None
    duplicate_po: Optional[dict] = None
    already_saved: bool = False


def _register_pdf(extracted: ExtractedInvoiceData) -> None:
    PDF_REGISTRY[_registry_key(extracted.pdf_id)] = Path(extracted.pdf_path)


def _rebucket_saved_draft(draft: Optional[dict]) -> Optional[dict]:
    if not draft:
        return draft
    extracted = draft.get("extracted")
    if not isinstance(extracted, dict):
        return draft
    try:
        rebinned = apply_project_rebucket(ExtractedInvoiceData.model_validate(extracted))
    except Exception:
        return draft
    return {**draft, "extracted": rebinned.model_dump()}


def _apply_labor_bucket_rule_to_saved_invoices() -> None:
    for row in database.list_invoice_records():
        payload = json.loads(row["invoice_json"] or "{}")
        extracted = payload.get("extracted")
        if not isinstance(extracted, dict):
            continue
        try:
            rebinned = apply_project_rebucket(ExtractedInvoiceData.model_validate(extracted))
        except Exception:
            continue
        payload["extracted"] = rebinned.model_dump()
        database.save_invoice(
            row["pdf_id"],
            row["pdf_filename"],
            row.get("po_number") or "",
            row.get("agent_name") or "Universal Agent",
            payload,
            invoice_number=row.get("invoice_number") or "",
        )
    database.recategorize_nonstandard_labor_library()


def _extract_and_register(pdf_path: Path) -> ExtractedInvoiceData:
    cache_key = str(pdf_path.resolve())
    modified = pdf_path.stat().st_mtime
    cached = PDF_EXTRACTION_CACHE.get(cache_key)
    if cached and cached[0] == modified:
        extracted = cached[1]
    else:
        extracted = extract_invoice_from_pdf(pdf_path)
        PDF_EXTRACTION_CACHE[cache_key] = (modified, extracted)
    extracted = apply_project_rebucket(extracted.model_copy(deep=True))
    _register_pdf(extracted)
    return extracted


def _remove_previous_uploaded_pdfs(except_path: Path) -> None:
    keep_path = except_path.resolve()
    for pdf_path in uploaded_pdf_dir().glob("*.pdf"):
        previous_path = pdf_path.resolve()
        if previous_path == keep_path:
            continue
        try:
            pdf_path.unlink()
        except OSError as exc:
            raise HTTPException(
                status_code=500,
                detail=f"Could not replace previous uploaded PDF '{pdf_path.name}': {exc}",
            ) from exc

        PDF_EXTRACTION_CACHE.pop(str(previous_path), None)
        prefix = f"{current_project()}:"
        for pdf_id, registered_path in list(PDF_REGISTRY.items()):
            if pdf_id.startswith(prefix) and registered_path.resolve() == previous_path:
                PDF_REGISTRY.pop(pdf_id, None)


def _invoice_storage_name(filename: str, invoice_pdf: bool) -> str:
    path = Path(filename)
    if invoice_pdf and path.stem.endswith("_WO"):
        return f"{path.stem[:-3]}{path.suffix}"
    return path.name


def _saved_pdf_for_invoice_number(invoice_number: str, exclude_name: str = "") -> Optional[Path]:
    target = str(invoice_number or "").strip()
    if not target:
        return None
    excluded = Path(exclude_name).name.casefold()
    for row in database.find_invoices_by_invoice_number(target):
        filename = Path(str(row.get("pdf_filename") or "")).name
        if not filename or filename.casefold() == excluded:
            continue
        candidate = uploaded_pdf_dir() / filename
        if candidate.exists():
            return candidate
    return None


def _invoice_is_saved(extracted: ExtractedInvoiceData) -> bool:
    if database.get_invoice(extracted.pdf_id):
        return True
    invoice_number = str(extracted.invoice_number.value or "").strip()
    return bool(invoice_number and database.find_invoices_by_invoice_number(invoice_number))


def _clear_uploaded_excel_files() -> None:
    excel_dir = uploaded_excel_dir()
    if not excel_dir.exists():
        return
    for excel_file in excel_dir.glob("*"):
        if excel_file.is_file():
            try:
                excel_file.unlink()
            except OSError:
                continue


def _clear_uploaded_pdf_files() -> None:
    for pdf_path in uploaded_pdf_dir().glob("*.pdf"):
        resolved = str(pdf_path.resolve())
        try:
            pdf_path.unlink()
        except OSError:
            continue
        PDF_EXTRACTION_CACHE.pop(resolved, None)
        prefix = f"{current_project()}:"
        for pdf_id, registered in list(PDF_REGISTRY.items()):
            if pdf_id.startswith(prefix) and str(registered.resolve()) == resolved:
                PDF_REGISTRY.pop(pdf_id, None)


def _remember_invoice(extracted: ExtractedInvoiceData, excel_record: Optional[ALBExcelRecord]) -> None:
    category = excel_record.repair_category if excel_record and excel_record.repair_category else ""
    database.save_invoice(
        extracted.pdf_id,
        extracted.pdf_filename,
        str(extracted.po_number.value or ""),
        "Universal Agent",
        {
            "extracted": extracted.model_dump(),
            "excel_record": excel_record.model_dump() if excel_record else None,
            "corrigo": {
                "action": "Create",
                "existing_work_description": "",
                "existing_corrigo_total": None,
                "nte_amount": None,
                "repair_code": "",
                "technician_count": 1,
                "refrigerant": "NO",
                "portal_state": "ready",
                "existing_invoice_link": "",
                "simulate_upload_failure_once": False,
            },
            "confirmations": {
                "confirm_wo_filename": False,
                "confirm_tax_absent_or_zero": False,
                "confirmed_low_confidence_fields": [],
            },
            "repair_category_override": category,
        },
        invoice_number=str(extracted.invoice_number.value or ""),
    )


def _extracted_field_value(extracted: dict, key: str):
    field = extracted.get(key)
    if isinstance(field, dict):
        return field.get("value")
    return field


def _saved_invoice_list() -> list[dict]:
    records = []
    for row in database.list_invoice_records():
        payload = json.loads(row.get("invoice_json") or "{}")
        extracted = payload.get("extracted") if isinstance(payload.get("extracted"), dict) else {}
        invoice_number = str(_extracted_field_value(extracted, "invoice_number") or row.get("invoice_number") or "").strip()
        po_number = str(_extracted_field_value(extracted, "po_number") or row.get("po_number") or "").strip()
        amount = _extracted_field_value(extracted, "invoice_total")
        try:
            amount = float(amount) if amount not in (None, "") else None
        except (TypeError, ValueError):
            amount = None
        excel_record = payload.get("excel_record") if isinstance(payload.get("excel_record"), dict) else {}
        found = find_excel_record_by_invoice_number(excel_path(), invoice_number) if invoice_number else None
        if found is None and po_number:
            found = find_excel_record_by_po(excel_path(), po_number)
        repair_category = str(
            payload.get("repair_category_override")
            or excel_record.get("repair_category")
            or (found.repair_category if found else "")
            or ""
        ).strip()
        records.append({
            "pdf_id": row.get("pdf_id") or "",
            "pdf_filename": row.get("pdf_filename") or "",
            "invoice_number": invoice_number,
            "po_number": po_number,
            "repair_category": repair_category,
            "invoice_amount": amount,
            "site_name": (found.site_name if found else "") or str(_extracted_field_value(extracted, "service_location") or ""),
            "job_number": (found.work_order_number if found else "") or str(_extracted_field_value(extracted, "work_order_number") or ""),
            "customer_name": (found.customer_name if found else "") or str(_extracted_field_value(extracted, "customer_name") or ""),
            "invoice_date": (found.invoice_date if found else "") or str(_extracted_field_value(extracted, "invoice_date") or ""),
            "solis_notes": found.solis_notes if found else "",
            "division": found.division if found else "",
        })
    records.sort(key=lambda item: (item["invoice_number"] or "", item["po_number"] or "", item["pdf_filename"] or ""))
    return records


def _sync_repair_categories() -> int:
    """Copy only the spreadsheet repair category onto invoices already stored in SQL."""
    updated = 0
    for row in database.list_invoice_records():
        payload = json.loads(row["invoice_json"] or "{}")
        extracted = payload.get("extracted") or {}
        invoice_field = extracted.get("invoice_number") or {}
        po_field = extracted.get("po_number") or {}
        invoice_number = invoice_field.get("value") if isinstance(invoice_field, dict) else invoice_field
        po_number = po_field.get("value") if isinstance(po_field, dict) else po_field
        invoice_number = str(invoice_number or row.get("invoice_number") or "").strip()
        po_number = str(po_number or row.get("po_number") or "").strip()
        excel_record = None
        if invoice_number:
            excel_record = find_excel_record_by_invoice_number(excel_path(), invoice_number)
        if excel_record is None and po_number:
            excel_record = find_excel_record_by_po(excel_path(), po_number)
        if excel_record is None or not excel_record.repair_category:
            if invoice_number and invoice_number != (row.get("invoice_number") or ""):
                database.save_invoice(
                    row["pdf_id"], row["pdf_filename"], po_number, row.get("agent_name") or "Universal Agent",
                    payload, invoice_number=invoice_number,
                )
            continue
        payload["repair_category_override"] = excel_record.repair_category
        payload["excel_record"] = excel_record.model_dump()
        database.save_invoice(
            row["pdf_id"], row["pdf_filename"], po_number, row.get("agent_name") or "Universal Agent",
            payload, invoice_number=invoice_number,
        )
        updated += 1
    return updated


def _remove_uploaded_files(filenames: list[str]) -> None:
    for name in filenames:
        pdf_path = uploaded_pdf_dir() / Path(name).name
        if pdf_path.exists():
            pdf_path.unlink()
        resolved = str(pdf_path.resolve()) if pdf_path else ""
        PDF_EXTRACTION_CACHE.pop(resolved, None)
        prefix = f"{current_project()}:"
        for pdf_id, registered in list(PDF_REGISTRY.items()):
            if pdf_id.startswith(prefix) and registered.name == Path(name).name:
                PDF_REGISTRY.pop(pdf_id, None)


def _resolve_pdf_path(pdf_id: str) -> Optional[Path]:
    registry_key = _registry_key(pdf_id)
    if registry_key in PDF_REGISTRY and PDF_REGISTRY[registry_key].exists():
        return PDF_REGISTRY[registry_key]
    for folder in (sample_pdf_dir(), uploaded_pdf_dir()):
        for pdf in folder.glob("*.pdf"):
            ext = _extract_and_register(pdf)
            if ext.pdf_id == pdf_id:
                return pdf
    return None


@app.get("/api/library")
def category_library() -> dict:
    return database.list_category_library()


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok", "excel_path": str(excel_path()), "alb_pdf_dir": str(sample_pdf_dir())}


@app.get("/admin", include_in_schema=False)
def admin_refresh_redirect() -> RedirectResponse:
    return RedirectResponse(url="/", status_code=302)


@app.post("/api/invoices/autosave")
def autosave_invoice(req: AutoSaveInvoiceRequest) -> dict:
    extracted = req.extracted
    pdf_id = str(extracted.get("pdf_id") or "")
    if not pdf_id:
        raise HTTPException(status_code=400, detail="Invoice PDF id is required.")
    po = extracted.get("po_number") or {}
    po_number = str(po.get("value") or "") if isinstance(po, dict) else str(po)
    database.save_invoice(
        pdf_id, str(extracted.get("pdf_filename") or ""), po_number, req.agent_name,
        {"extracted": extracted, "excel_record": req.excel_record, "corrigo": req.corrigo,
         "confirmations": req.confirmations, "repair_category_override": req.repair_category_override},
    )
    return {"status": "saved", "updated_at": datetime.now().isoformat(timespec="seconds")}


@app.get("/api/admin/invoices")
def admin_invoices() -> dict:
    return {
        "pos": database.list_admin_pos(),
        "recently_deleted": database.list_recently_deleted_pos(10),
        "recently_deleted_invoices": database.list_recently_deleted_invoices(10),
    }


@app.post("/api/admin/invoices/delete")
@app.delete("/api/admin/invoices/delete")
def delete_invoice_history(req: DeleteInvoiceRequest) -> dict:
    po_number = req.po_number.strip()
    if not po_number:
        raise HTTPException(status_code=400, detail="PO number is required.")
    deleted = database.delete_invoices_by_po(po_number)
    if not deleted:
        raise HTTPException(status_code=404, detail=f"No saved invoice history found for PO '{po_number}'.")
    return {"po_number": po_number, "deleted": deleted}


@app.post("/api/admin/invoices/delete-bulk")
def delete_invoice_history_bulk(req: BulkDeleteInvoicesRequest) -> dict:
    po_numbers = list(dict.fromkeys(po.strip() for po in req.po_numbers if po.strip()))
    if not po_numbers:
        raise HTTPException(status_code=400, detail="Enter at least one PO number.")
    if len(po_numbers) > 1000:
        raise HTTPException(status_code=400, detail="A maximum of 1000 PO numbers can be deleted at once.")
    deleted, missing = [], []
    for po in po_numbers:
        count = database.delete_invoices_by_po(po)
        (deleted if count else missing).append({"po_number": po, "deleted": count})
    return {"requested": len(po_numbers), "deleted": deleted, "missing": missing}


def _delete_saved_invoice_files(result: dict) -> None:
    _remove_uploaded_files(result.get("filenames") or [])
    delete_excel_rows(
        excel_path(),
        invoice_numbers=result.get("invoice_numbers") or [],
        po_numbers=result.get("po_numbers") or [],
    )


@app.post("/api/admin/invoices/delete-by-invoice")
def delete_invoices_by_invoice_number(req: BulkDeleteByInvoiceRequest) -> dict:
    invoice_numbers = list(dict.fromkeys(number.strip() for number in req.invoice_numbers if number.strip()))
    if not invoice_numbers:
        raise HTTPException(status_code=400, detail="Enter at least one invoice number.")
    if len(invoice_numbers) > 1000:
        raise HTTPException(status_code=400, detail="A maximum of 1000 invoice numbers can be deleted at once.")
    deleted, missing = [], []
    for invoice_number in invoice_numbers:
        result = database.delete_invoices_by_invoice_number(invoice_number)
        if not result["deleted"]:
            missing.append({"invoice_number": invoice_number})
            continue
        result["invoice_numbers"] = [invoice_number]
        _delete_saved_invoice_files(result)
        deleted.append({"invoice_number": invoice_number, "deleted": result["deleted"]})
    return {"requested": len(invoice_numbers), "deleted": deleted, "missing": missing}


@app.post("/api/admin/invoices/delete-all")
def delete_uploaded_task() -> dict:
    result = database.delete_all_invoices()
    leftover_pdfs = list(uploaded_pdf_dir().glob("*.pdf"))
    leftover_excels = [path for path in uploaded_excel_dir().glob("*") if path.is_file()] if uploaded_excel_dir().exists() else []
    leftover_excel_rows = list_excel_records(excel_path())
    if not result["deleted"] and not leftover_pdfs and not leftover_excels and not leftover_excel_rows:
        raise HTTPException(status_code=404, detail="There is no uploaded invoice data to delete.")
    _delete_saved_invoice_files(result)
    _clear_uploaded_pdf_files()
    _clear_uploaded_excel_files()
    clear_excel_tracker(excel_path())
    return {"deleted": result["deleted"]}


@app.get("/api/excel/records")
def get_excel_records() -> dict:
    records = list_excel_records(excel_path())
    return {"records": [r.model_dump() for r in records], "excel_path": str(excel_path())}


@app.get("/api/invoices")
def get_saved_invoices() -> dict:
    records = _saved_invoice_list()
    return {"records": records, "count": len(records)}


@app.get("/api/excel/download")
def download_excel():
    if not excel_path().exists():
        raise HTTPException(status_code=404, detail="ALB Excel tracker not found.")
    return FileResponse(
        path=excel_path(),
        filename=excel_path().name,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


@app.get("/api/alb-pdfs")
def list_alb_pdfs() -> dict:
    files = sorted(p.name for p in sample_pdf_dir().glob("*.pdf"))
    return {"files": files, "folder": str(sample_pdf_dir())}


@app.get("/api/uploaded-pdfs")
def list_uploaded_pdfs() -> dict:
    files: list[ExtractedInvoiceData] = []
    warnings: list[str] = []
    for pdf_path in sorted(uploaded_pdf_dir().glob("*.pdf")):
        try:
            files.append(_extract_and_register(pdf_path))
        except Exception as exc:
            warnings.append(f"Could not read uploaded PDF '{pdf_path.name}': {exc}")
    return {"files": [item.model_dump() for item in files], "warnings": warnings}


def _query_matches_pdf(query: str, pdf_path: Path, item: ExtractedInvoiceData) -> bool:
    invoice_number = str(item.invoice_number.value or "").strip()
    po_number = str(item.po_number.value or "").strip()
    if identifiers_match(invoice_number, query) or identifiers_match(po_number, query):
        return True
    stem = pdf_path.stem.casefold()
    target = query.strip().casefold()
    if target and target in stem:
        return True
    stripped = target.lstrip("0")
    return bool(stripped) and stripped in stem


def _pdfs_matching_query(query: str) -> tuple[list[ExtractedInvoiceData], list[str]]:
    invoice_matches: list[ExtractedInvoiceData] = []
    po_matches: list[ExtractedInvoiceData] = []
    warnings: list[str] = []
    target = query.strip()
    for folder in (uploaded_pdf_dir(), sample_pdf_dir()):
        for pdf_path in sorted(folder.glob("*.pdf")):
            try:
                item = _extract_and_register(pdf_path)
            except Exception as exc:
                warnings.append(f"Could not read PDF '{pdf_path.name}': {exc}")
                continue
            if identifiers_match(str(item.invoice_number.value or "").strip(), target):
                invoice_matches.append(item)
            elif _query_matches_pdf(target, pdf_path, item):
                po_matches.append(item)
    return (invoice_matches or po_matches), warnings


def _missing_invoice_warning() -> str:
    return "This invoice does not exist."


@app.get("/api/lookup", response_model=LookupResponse)
def lookup_by_po(po_number: str) -> LookupResponse:
    po_clean = po_number.strip()
    if not po_clean:
        raise HTTPException(status_code=400, detail="PO number is required.")

    excel_rec = find_excel_record_by_po(excel_path(), po_clean)
    preferred = excel_rec.pdf_filename if excel_rec else None
    matched, warnings = _pdfs_matching_query(po_clean)
    if preferred:
        matched.sort(key=lambda item: (
            database.get_invoice(item.pdf_id) is None,
            item.pdf_filename.casefold() != preferred.casefold(),
        ))
    else:
        matched.sort(key=lambda item: database.get_invoice(item.pdf_id) is None)
    extracted = apply_project_rebucket(matched[0]) if matched else None
    if not matched:
        warnings = [_missing_invoice_warning()]

    return LookupResponse(
        po_number=po_clean,
        excel_record=excel_rec,
        extracted=extracted,
        available_pdfs=matched,
        lookup_warnings=warnings,
        saved_draft=_rebucket_saved_draft(database.get_invoice(extracted.pdf_id) if extracted else None),
    )


@app.get("/api/lookup-invoice", response_model=LookupResponse)
def lookup_by_invoice_number(invoice_number: str) -> LookupResponse:
    invoice_clean = invoice_number.strip()
    if not invoice_clean:
        raise HTTPException(status_code=400, detail="Invoice number or PO is required.")

    matched, warnings = _pdfs_matching_query(invoice_clean)
    excel_rec = find_excel_record_by_invoice_number(excel_path(), invoice_clean)
    if excel_rec is None:
        excel_rec = find_excel_record_by_po(excel_path(), invoice_clean)
    if not matched:
        warnings = [_missing_invoice_warning()]
        return LookupResponse(
            po_number=(excel_rec.po_number if excel_rec else invoice_clean),
            excel_record=excel_rec,
            lookup_warnings=warnings,
        )

    extracted = apply_project_rebucket(matched[0])
    po_number = str(extracted.po_number.value or "").strip()
    if excel_rec is None and po_number:
        excel_rec = find_excel_record_by_po(excel_path(), po_number)
    return LookupResponse(
        po_number=po_number or invoice_clean,
        excel_record=excel_rec,
        extracted=extracted,
        available_pdfs=matched,
        lookup_warnings=warnings,
        saved_draft=_rebucket_saved_draft(database.get_invoice(extracted.pdf_id)),
    )


@app.post("/api/upload-excel")
def upload_excel(req: UploadExcelRequest) -> dict:
    if not database.list_invoice_records():
        raise HTTPException(
            status_code=400,
            detail="Invoice PDFs are not added.",
        )
    safe_name = Path(req.filename).name
    if Path(safe_name).suffix.lower() not in (".xlsx", ".csv"):
        raise HTTPException(status_code=400, detail="Please upload a .csv or .xlsx ALB workbook.")
    raw_b64 = req.content_base64.split(",", 1)[-1]
    try:
        workbook_bytes = base64.b64decode(raw_b64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=400, detail="Invalid Excel upload payload.") from exc

    uploaded_excel_dir().mkdir(parents=True, exist_ok=True)
    uploaded_path = uploaded_excel_dir() / safe_name
    if uploaded_path.exists():
        uploaded_path = uploaded_excel_dir() / (
            f"{uploaded_path.stem}-{datetime.now().strftime('%Y%m%d%H%M%S%f')}{uploaded_path.suffix}"
        )
    uploaded_path.write_bytes(workbook_bytes)
    try:
        database.save_document(uploaded_path.name, "excel", workbook_bytes)
        records_added, records_updated = merge_excel_records(excel_path(), uploaded_path)
        _sync_repair_categories()
    except Exception as exc:
        uploaded_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=f"Could not import this Excel workbook: {exc}") from exc
    return {
        "status": "ok",
        "filename": uploaded_path.name,
        "records_added": records_added,
        "records_updated": records_updated,
        "records": len(list_excel_records(excel_path())),
    }


@app.post("/api/upload-pdf", response_model=LookupResponse)
def upload_pdf(req: UploadPDFRequest) -> LookupResponse:
    safe_name = Path(req.filename).name
    if not safe_name.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only PDF files are supported.")

    raw_b64 = req.content_base64
    if "," in raw_b64:
        raw_b64 = raw_b64.split(",", 1)[1]
    try:
        pdf_bytes = base64.b64decode(raw_b64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid base64 PDF payload: {exc}") from exc

    uploaded_pdf_dir().mkdir(parents=True, exist_ok=True)
    incoming_path = uploaded_pdf_dir() / f".incoming-{datetime.now().strftime('%Y%m%d%H%M%S%f')}.pdf"
    incoming_path.write_bytes(pdf_bytes)
    try:
        if is_work_order_sheet(incoming_path):
            incoming_path.unlink(missing_ok=True)
            return LookupResponse(
                po_number="",
                lookup_warnings=[
                    f"Skipped '{safe_name}' because it is a work order sheet, not the vendor invoice."
                ],
            )
        stored_name = _invoice_storage_name(safe_name, True)
        dest_path = uploaded_pdf_dir() / stored_name
        reused_existing_file = False
        if dest_path.exists() and dest_path.read_bytes() == pdf_bytes:
            incoming_path.unlink(missing_ok=True)
            reused_existing_file = True
        else:
            incoming_extracted = _extract_and_register(incoming_path)
            invoice_number = str(incoming_extracted.invoice_number.value or "").strip()
            existing_pdf = _saved_pdf_for_invoice_number(invoice_number, stored_name)
            if existing_pdf is not None:
                incoming_path.unlink(missing_ok=True)
                dest_path = existing_pdf
                reused_existing_file = True
            else:
                incoming_path.replace(dest_path)
    except HTTPException:
        incoming_path.unlink(missing_ok=True)
        raise
    except Exception as exc:
        incoming_path.unlink(missing_ok=True)
        raise HTTPException(status_code=422, detail=f"PDF extraction failed: {exc}") from exc

    try:
        extracted = _extract_and_register(dest_path)
    except Exception as exc:
        if not reused_existing_file:
            dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=422, detail=f"PDF extraction failed: {exc}") from exc

    already_saved = _invoice_is_saved(extracted)
    if not reused_existing_file:
        database.save_document(dest_path.name, "pdf", pdf_bytes)

    effective_po = (req.po_number or str(extracted.po_number.value or "")).strip()
    invoice_number = str(extracted.invoice_number.value or "").strip()
    excel_rec = find_excel_record_by_invoice_number(excel_path(), invoice_number) if invoice_number else None
    if excel_rec is None and effective_po:
        excel_rec = find_excel_record_by_po(excel_path(), effective_po)
    if not already_saved:
        _remember_invoice(extracted, excel_rec)

    return LookupResponse(
        po_number=effective_po,
        excel_record=excel_rec,
        extracted=extracted,
        available_pdfs=[extracted],
        lookup_warnings=extracted.extraction_warnings,
        already_saved=already_saved,
        saved_draft=_rebucket_saved_draft(database.get_invoice(extracted.pdf_id)),
    )


@app.get("/api/pdfs/{pdf_id}/page/{page_num}")
def get_pdf_page_image(pdf_id: str, page_num: int = 1):
    pdf_path = _resolve_pdf_path(pdf_id)
    if pdf_path is None:
        raise HTTPException(status_code=404, detail="PDF not found.")
    try:
        png_bytes = render_pdf_page_png(pdf_path, page_num=page_num, zoom=2.0)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return Response(content=png_bytes, media_type="image/png")


@app.post("/api/validate")
def validate_invoice(req: ValidateAndPrepareRequest) -> dict:
    report, payload = validate_and_build_payload(
        extracted=req.extracted,
        excel_record=req.excel_record,
        corrigo=req.corrigo,
        confirmations=req.confirmations,
        repair_category_override=req.repair_category_override,
    )
    return {
        "validation": report.model_dump(),
        "corrigo_payload": payload.model_dump() if payload else None,
    }


@app.post("/api/retry-upload", response_model=UploadTargetStatus)
def retry_upload(req: RetryUploadRequest) -> UploadTargetStatus:
    if req.target not in ("Invoicing", "Service Chat"):
        raise HTTPException(status_code=400, detail="Target must be 'Invoicing' or 'Service Chat'.")
    pdf_path = _resolve_pdf_path(req.pdf_id)
    if pdf_path is None:
        raise HTTPException(status_code=404, detail="PDF not found for retry.")
    return upload_pdf_with_retry(
        target=req.target,  # type: ignore[arg-type]
        pdf_path=pdf_path,
        simulated_failures=req.simulated_failures,
    )


@app.post("/api/submit", response_model=SubmitInvoiceResponse)
def submit_invoice(req: SubmitInvoiceRequest) -> SubmitInvoiceResponse:
    report, payload = validate_and_build_payload(
        extracted=req.extracted,
        excel_record=req.excel_record,
        corrigo=req.corrigo,
        confirmations=req.confirmations,
        repair_category_override=req.repair_category_override,
    )
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    assert payload is not None
    database.save_invoice(
        req.extracted.pdf_id, req.extracted.pdf_filename,
        str(req.extracted.po_number.value or ""), req.agent_name,
        {"extracted": req.extracted.model_dump(),
         "excel_record": req.excel_record.model_dump() if req.excel_record else None,
         "corrigo": req.corrigo.model_dump(), "confirmations": req.confirmations.model_dump(),
         "repair_category_override": req.repair_category_override,
         "validation": report.model_dump(), "corrigo_payload": payload.model_dump()},
    )

    pdf_path = Path(req.extracted.pdf_path)
    summary_dict = {
        "invoice_number": payload.invoice_number,
        "customer_name": payload.customer_name,
        "service_location": payload.service_location,
        "terms": payload.terms,
        "service_date": payload.service_date,
        "invoice_date": payload.invoice_date,
        "labor": payload.labor_total,
        "materials": payload.materials_total,
        "misc": payload.misc_total,
        "services": payload.services_total,
        "trip": payload.trip_charge,
        "freight": payload.freight,
        "maintenance": payload.maintenance_fee,
        "subtotal": payload.subtotal,
        "tax": payload.tax,
        "total": payload.invoice_total,
        "repair_category": payload.repair_category,
        "repair_code": payload.repair_code,
    }
    validation_summary = "; ".join(f"[{it.severity.value}] {it.title}" for it in report.items) or "All checks passed"

    # Portal short-circuit states save link & SOP status directly to Excel without re-entering
    if req.corrigo.portal_state in ("already_completed", "duplicate_invoice", "rejected_invoice", "limit_exceeded"):
        sop_status, link, uploads, msg = execute_corrigo_transfer(
            payload=payload,
            corrigo=req.corrigo,
            pdf_path=pdf_path,
        )
        excel_ok = update_excel_record(
            excel_path(),
            po_number=payload.po_number,
            invoice_link=link,
            submission_status=sop_status,
            agent_name=req.agent_name,
            validation_results=validation_summary,
            extracted_data_summary=json.dumps(summary_dict),
            work_order_number=payload.work_order_number,
            invoice_number=payload.invoice_number,
            repair_category=payload.repair_category,
            invoice_amount=payload.invoice_total,
            pdf_filename=req.extracted.pdf_filename,
            timestamp=ts,
        )
        database.set_invoice_status(req.extracted.pdf_id, str(sop_status.value if hasattr(sop_status, "value") else sop_status))
        return SubmitInvoiceResponse(
            submitted=False,
            sop_status=sop_status,
            invoice_link=link,
            validation=report,
            corrigo_payload=payload,
            uploads=uploads,
            excel_updated=excel_ok,
            timestamp=ts,
            message=msg,
        )

    # Normal path: block if hard blocks or unconfirmed warnings remain
    if not report.can_submit:
        excel_ok = update_excel_record(
            excel_path(),
            po_number=payload.po_number,
            invoice_link="",
            submission_status=report.suggested_sop_status,
            agent_name=req.agent_name,
            validation_results=validation_summary,
            extracted_data_summary=json.dumps(summary_dict),
            work_order_number=payload.work_order_number,
            invoice_number=payload.invoice_number,
            repair_category=payload.repair_category,
            invoice_amount=payload.invoice_total,
            pdf_filename=req.extracted.pdf_filename,
            timestamp=ts,
        )
        database.set_invoice_status(req.extracted.pdf_id, str(report.suggested_sop_status.value))
        return SubmitInvoiceResponse(
            submitted=False,
            sop_status=report.suggested_sop_status,
            invoice_link="",
            validation=report,
            corrigo_payload=payload,
            uploads=[],
            excel_updated=excel_ok,
            timestamp=ts,
            message="Submission blocked due to unresolved validation errors or required confirmations.",
        )

    sop_status, link, uploads, msg = execute_corrigo_transfer(
        payload=payload,
        corrigo=req.corrigo,
        pdf_path=pdf_path,
        simulate_invoicing_fail_attempts=req.simulate_invoicing_upload_fail_attempts,
        simulate_chat_fail_attempts=req.simulate_chat_upload_fail_attempts,
    )
    excel_ok = update_excel_record(
        excel_path(),
        po_number=payload.po_number,
        invoice_link=link,
        submission_status=sop_status,
        agent_name=req.agent_name,
        validation_results=validation_summary,
        extracted_data_summary=json.dumps(summary_dict),
        work_order_number=payload.work_order_number,
        invoice_number=payload.invoice_number,
        repair_category=payload.repair_category,
        invoice_amount=payload.invoice_total,
        pdf_filename=req.extracted.pdf_filename,
        timestamp=ts,
    )
    database.set_invoice_status(req.extracted.pdf_id, str(sop_status.value if hasattr(sop_status, "value") else sop_status))

    return SubmitInvoiceResponse(
        submitted=(sop_status == SOPStatus.SUBMITTED),
        sop_status=sop_status,
        invoice_link=link,
        validation=report,
        corrigo_payload=payload,
        uploads=uploads,
        excel_updated=excel_ok,
        timestamp=ts,
        message=msg,
    )


def _prepare_project_data() -> None:
    for project in PROJECTS:
        token = set_project(project)
        try:
            ensure_project_dirs(project)
            database.initialize()
            _apply_labor_bucket_rule_to_saved_invoices()
        finally:
            reset_project(token)


_prepare_project_data()

STATIC_FRONTEND_DIR = FRONTEND_DIST_DIR if (FRONTEND_DIST_DIR / "index.html").exists() else FRONTEND_DIR
if STATIC_FRONTEND_DIR.exists():
    app.mount("/", StaticFiles(directory=str(STATIC_FRONTEND_DIR), html=True), name="frontend")
