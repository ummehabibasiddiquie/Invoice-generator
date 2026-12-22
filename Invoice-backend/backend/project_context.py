"""Project switching for Invoice - Corrigo and Invoice - TJX."""
from __future__ import annotations

from contextvars import ContextVar, Token
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parents[2]

PROJECTS = {
    "corrigo": {
        "id": "corrigo",
        "label": "Invoice - Corrigo",
        "data_dir": ROOT_DIR / "Invoice-database",
        "excel_name": "alb_tracker.xlsx",
        "sample_pdf_dir": "alb_pdfs",
    },
    "tjx": {
        "id": "tjx",
        "label": "Invoice - TJX",
        "data_dir": ROOT_DIR / "Invoice-database-tjx",
        "excel_name": "tjx_tracker.xlsx",
        "sample_pdf_dir": "tjx_pdfs",
    },
}

_current_project: ContextVar[str] = ContextVar("invoice_project", default="corrigo")


def normalize_project(value: str | None) -> str:
    project = str(value or "corrigo").strip().lower()
    return project if project in PROJECTS else "corrigo"


def set_project(value: str | None) -> Token:
    return _current_project.set(normalize_project(value))


def reset_project(token: Token) -> None:
    _current_project.reset(token)


def current_project() -> str:
    return _current_project.get()


def project_label(project: str | None = None) -> str:
    return PROJECTS[normalize_project(project or current_project())]["label"]


def data_dir(project: str | None = None) -> Path:
    return PROJECTS[normalize_project(project or current_project())]["data_dir"]


def db_path(project: str | None = None) -> Path:
    return data_dir(project) / "invoice_history.sqlite3"


def uploaded_pdf_dir(project: str | None = None) -> Path:
    return data_dir(project) / "uploads"


def uploaded_excel_dir(project: str | None = None) -> Path:
    return uploaded_pdf_dir(project) / "excel"


def sample_pdf_dir(project: str | None = None) -> Path:
    info = PROJECTS[normalize_project(project or current_project())]
    return info["data_dir"] / info["sample_pdf_dir"]


def excel_path(project: str | None = None) -> Path:
    info = PROJECTS[normalize_project(project or current_project())]
    return info["data_dir"] / info["excel_name"]


def ensure_project_dirs(project: str | None = None) -> None:
    target = normalize_project(project or current_project())
    uploaded_pdf_dir(target).mkdir(parents=True, exist_ok=True)
    uploaded_excel_dir(target).mkdir(parents=True, exist_ok=True)
    sample_pdf_dir(target).mkdir(parents=True, exist_ok=True)
    db_path(target).parent.mkdir(parents=True, exist_ok=True)
