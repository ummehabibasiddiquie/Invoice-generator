"""Durable SQLite storage for uploaded documents, invoice drafts, and agent names."""
from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any, Iterator

from .pdf_extractor import classify_corrigo_bucket, classify_tjx_bucket
from .project_context import current_project

ROOT_DIR = Path(__file__).resolve().parents[2]
DB_PATH = ROOT_DIR / "Invoice-database" / "invoice_history.sqlite3"
TJX_DB_PATH = ROOT_DIR / "Invoice-database-tjx" / "invoice_history.sqlite3"


def current_db_path() -> Path:
    if current_project() == "tjx":
        return TJX_DB_PATH
    return DB_PATH


def connect() -> sqlite3.Connection:
    path = current_db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


@contextmanager
def _transaction() -> Iterator[sqlite3.Connection]:
    db = connect()
    try:
        with db:
            yield db
    finally:
        db.close()


def initialize() -> None:
    with _transaction() as db:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS agents (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL COLLATE NOCASE UNIQUE,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS documents (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            filename TEXT NOT NULL,
            kind TEXT NOT NULL CHECK(kind IN ('pdf', 'excel')),
            content BLOB NOT NULL,
            uploaded_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS invoices (
            pdf_id TEXT PRIMARY KEY,
            pdf_filename TEXT NOT NULL,
            po_number TEXT NOT NULL DEFAULT '',
            agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
            agent_name TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'Draft',
            invoice_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS po_open_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            po_number TEXT NOT NULL COLLATE NOCASE,
            opened_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS deleted_pos (
            po_number TEXT PRIMARY KEY COLLATE NOCASE,
            deleted_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS deleted_invoices (
            invoice_number TEXT PRIMARY KEY COLLATE NOCASE,
            deleted_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS category_library (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            category TEXT NOT NULL,
            description TEXT NOT NULL,
            first_seen_at TEXT NOT NULL,
            last_seen_at TEXT NOT NULL,
            seen_count INTEGER NOT NULL DEFAULT 1,
            UNIQUE(category, description)
        );
        CREATE TABLE IF NOT EXISTS category_library_sources (
            library_id INTEGER NOT NULL REFERENCES category_library(id),
            pdf_id TEXT NOT NULL,
            seen_at TEXT NOT NULL,
            PRIMARY KEY (library_id, pdf_id)
        );
        """)
        columns = {row["name"] for row in db.execute("PRAGMA table_info(invoices)")}
        if "invoice_number" not in columns:
            db.execute("ALTER TABLE invoices ADD COLUMN invoice_number TEXT NOT NULL DEFAULT ''")
        db.execute(
            "INSERT OR IGNORE INTO agents(name, created_at) VALUES (?, ?)",
            ("Universal Agent", datetime.now().isoformat(timespec="seconds")),
        )
        universal_id = db.execute("SELECT id FROM agents WHERE name = 'Universal Agent'").fetchone()["id"]
        db.execute("UPDATE invoices SET agent_id = ?, agent_name = 'Universal Agent' WHERE agent_name <> 'Universal Agent'", (universal_id,))
        db.execute("DELETE FROM agents WHERE name <> 'Universal Agent'")


def save_document(filename: str, kind: str, content: bytes) -> None:
    with _transaction() as db:
        db.execute(
            "INSERT INTO documents(filename, kind, content, uploaded_at) VALUES (?, ?, ?, ?)",
            (filename, kind, sqlite3.Binary(content), datetime.now().isoformat(timespec="seconds")),
        )


def _same_identifier(left: str, right: str) -> bool:
    a = str(left or "").strip()
    b = str(right or "").strip()
    if not a or not b:
        return False
    if a.casefold() == b.casefold():
        return True
    if a.isdigit() and b.isdigit():
        return (a.lstrip("0") or "0") == (b.lstrip("0") or "0")
    return False


def save_invoice(
    pdf_id: str,
    pdf_filename: str,
    po_number: str,
    agent_name: str,
    payload: dict[str, Any],
    invoice_number: str = "",
) -> None:
    now = datetime.now().isoformat(timespec="seconds")
    agent_name = "Universal Agent"
    payload = {**payload, "agent_name": agent_name}
    if not invoice_number:
        extracted = payload.get("extracted") or {}
        number = extracted.get("invoice_number") or {}
        invoice_number = str(number.get("value") or "") if isinstance(number, dict) else str(number or "")
    invoice_number = invoice_number.strip()
    serialized = json.dumps(payload, ensure_ascii=False, default=str)
    with _transaction() as db:
        agent = db.execute("SELECT id FROM agents WHERE name = ? COLLATE NOCASE", (agent_name,)).fetchone()
        db.execute("""
            INSERT INTO invoices(pdf_id, pdf_filename, po_number, invoice_number, agent_id, agent_name, invoice_json, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(pdf_id) DO UPDATE SET
                pdf_filename=excluded.pdf_filename, po_number=excluded.po_number,
                invoice_number=excluded.invoice_number,
                agent_id=excluded.agent_id, agent_name=excluded.agent_name,
                invoice_json=excluded.invoice_json, updated_at=excluded.updated_at
        """, (pdf_id, pdf_filename, po_number, invoice_number, agent["id"] if agent else None, agent_name, serialized, now))
        _record_category_library(db, pdf_id, payload, now)


def _clean_library_text(value: Any) -> str:
    return " ".join(str(value or "").split())[:400]


def _library_entries(payload: dict[str, Any]) -> list[tuple[str, str]]:
    extracted = payload.get("extracted") or {}
    if not isinstance(extracted, dict):
        extracted = {}
    entries: list[tuple[str, str]] = []

    def add(category: str, description: Any) -> None:
        text = _clean_library_text(description)
        if text:
            entries.append((category, text))

    tjx = current_project() == "tjx"
    material_name = "Material" if tjx else "Materials"
    misc_name = "Travel" if tjx else "Miscellaneous"
    services_name = "Other" if tjx else "Services"
    for item in extracted.get("labor_entries") or []:
        if isinstance(item, dict):
            add("Labor", item.get("description"))
    for item in extracted.get("material_entries") or []:
        if isinstance(item, dict):
            add(material_name, item.get("description"))
    for item in extracted.get("misc_entries") or []:
        if isinstance(item, dict):
            description = item.get("description")
            if tjx:
                add(classify_tjx_bucket(str(description or "")), description)
            else:
                add(misc_name, description)
    for item in extracted.get("services_entries") or []:
        if isinstance(item, dict):
            add(services_name, item.get("description"))
    repair = _clean_library_text(payload.get("repair_category_override"))
    excel_record = payload.get("excel_record") or {}
    if not repair and isinstance(excel_record, dict):
        repair = _clean_library_text(excel_record.get("repair_category"))
    if repair:
        entries.append(("Repair Category", repair))
    unique: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for entry in entries:
        if entry not in seen:
            seen.add(entry)
            unique.append(entry)
    return unique


def _record_category_library(db: sqlite3.Connection, pdf_id: str, payload: dict[str, Any], seen_at: str) -> None:
    """Keep category descriptions permanently. Deleting an invoice does not remove them."""
    for category, description in _library_entries(payload):
        row = db.execute(
            "SELECT id FROM category_library WHERE category = ? AND description = ?",
            (category, description),
        ).fetchone()
        if row is None:
            cursor = db.execute(
                """INSERT INTO category_library(category, description, first_seen_at, last_seen_at, seen_count)
                   VALUES (?, ?, ?, ?, 1)""",
                (category, description, seen_at, seen_at),
            )
            db.execute(
                "INSERT INTO category_library_sources(library_id, pdf_id, seen_at) VALUES (?, ?, ?)",
                (cursor.lastrowid, pdf_id, seen_at),
            )
            continue
        inserted = db.execute(
            "INSERT OR IGNORE INTO category_library_sources(library_id, pdf_id, seen_at) VALUES (?, ?, ?)",
            (row["id"], pdf_id, seen_at),
        )
        if inserted.rowcount:
            db.execute(
                "UPDATE category_library SET seen_count = seen_count + 1, last_seen_at = ? WHERE id = ?",
                (seen_at, row["id"]),
            )


def _move_library_row(db: sqlite3.Connection, row: sqlite3.Row, target_category: str) -> None:
    existing = db.execute(
        "SELECT id, seen_count, first_seen_at, last_seen_at FROM category_library WHERE category = ? AND description = ?",
        (target_category, row["description"]),
    ).fetchone()
    if existing is None:
        db.execute(
            "UPDATE category_library SET category = ? WHERE id = ?",
            (target_category, row["id"]),
        )
        return
    db.execute(
        """UPDATE category_library
           SET seen_count = ?, first_seen_at = ?, last_seen_at = ?
           WHERE id = ?""",
        (
            int(existing["seen_count"]) + int(row["seen_count"]),
            min(existing["first_seen_at"], row["first_seen_at"]),
            max(existing["last_seen_at"], row["last_seen_at"]),
            existing["id"],
        ),
    )
    sources = db.execute(
        "SELECT pdf_id, seen_at FROM category_library_sources WHERE library_id = ?",
        (row["id"],),
    ).fetchall()
    for source in sources:
        db.execute(
            "INSERT OR IGNORE INTO category_library_sources(library_id, pdf_id, seen_at) VALUES (?, ?, ?)",
            (existing["id"], source["pdf_id"], source["seen_at"]),
        )
    db.execute("DELETE FROM category_library_sources WHERE library_id = ?", (row["id"],))
    db.execute("DELETE FROM category_library WHERE id = ?", (row["id"],))


def recategorize_nonstandard_labor_library() -> None:
    """Apply the same invoice bucket rules to the category library."""
    if current_project() == "tjx":
        classify = classify_tjx_bucket
        category_names = {
            "Labor": "Labor",
            "Material": "Material",
            "Travel": "Travel",
            "Freight": "Freight",
            "Other": "Other",
        }
    else:
        classify = classify_corrigo_bucket
        category_names = {
            "Labor": "Labor",
            "Materials": "Materials",
            "Misc": "Miscellaneous",
            "Services": "Services",
        }
    with _transaction() as db:
        rows = db.execute(
            "SELECT id, category, description, first_seen_at, last_seen_at, seen_count FROM category_library"
        ).fetchall()
        for row in rows:
            if row["category"] == "Repair Category":
                continue
            target = category_names[classify(row["description"])]
            if row["category"] != target:
                _move_library_row(db, row, target)


def list_category_library() -> dict[str, Any]:
    with _transaction() as db:
        rows = db.execute(
            """SELECT category, description, first_seen_at, last_seen_at, seen_count
               FROM category_library
               ORDER BY category, last_seen_at DESC, description"""
        ).fetchall()
    entries = [dict(row) for row in rows]
    summary: dict[str, dict[str, Any]] = {}
    for entry in entries:
        bucket = summary.setdefault(
            entry["category"],
            {"category": entry["category"], "descriptions": 0, "times_seen": 0},
        )
        bucket["descriptions"] += 1
        bucket["times_seen"] += entry["seen_count"]
    order = (
        ["Labor", "Travel", "Freight", "Other", "Material"]
        if current_project() == "tjx"
        else ["Labor", "Miscellaneous", "Services", "Materials"]
    )
    entries = [entry for entry in entries if entry["category"] != "Repair Category"]
    categories = sorted(
        (item for item in summary.values() if item["category"] != "Repair Category"),
        key=lambda item: order.index(item["category"]) if item["category"] in order else len(order),
    )
    return {"categories": categories, "entries": entries}


def list_invoices() -> list[dict[str, Any]]:
    with _transaction() as db:
        return [dict(r) for r in db.execute(
            "SELECT pdf_id, pdf_filename, po_number, invoice_number, agent_name, status, updated_at FROM invoices ORDER BY updated_at DESC"
        )]


def list_invoice_records() -> list[dict[str, Any]]:
    with _transaction() as db:
        return [dict(r) for r in db.execute(
            "SELECT pdf_id, pdf_filename, po_number, invoice_number, agent_name, invoice_json, updated_at FROM invoices"
        )]


def find_invoices_by_invoice_number(invoice_number: str) -> list[dict[str, Any]]:
    target = invoice_number.strip()
    if not target:
        return []
    return [row for row in list_invoice_records() if _same_identifier(row.get("invoice_number") or "", target)]


def find_prior_po_invoice(po_number: str, exclude_pdf_id: str = "") -> dict[str, Any] | None:
    po = po_number.strip()
    if not po:
        return None
    with _transaction() as db:
        row = db.execute(
            "SELECT pdf_id, pdf_filename, updated_at FROM invoices WHERE trim(po_number) = ? COLLATE NOCASE AND pdf_id <> ? ORDER BY updated_at ASC LIMIT 1",
            (po, exclude_pdf_id),
        ).fetchone()
    return dict(row) if row else None


def find_prior_po_open(po_number: str) -> dict[str, Any] | None:
    po = po_number.strip()
    if not po:
        return None
    with _transaction() as db:
        row = db.execute(
            "SELECT po_number, opened_at FROM po_open_events WHERE po_number = ? COLLATE NOCASE ORDER BY id ASC LIMIT 1",
            (po,),
        ).fetchone()
    return dict(row) if row else None


def record_po_opened(po_number: str) -> None:
    po = po_number.strip()
    if not po:
        return
    with _transaction() as db:
        db.execute("DELETE FROM deleted_pos WHERE po_number = ? COLLATE NOCASE", (po,))
        db.execute("INSERT INTO po_open_events(po_number, opened_at) VALUES (?, ?)",
                   (po, datetime.now().isoformat(timespec="seconds")))


def list_admin_pos() -> list[dict[str, Any]]:
    with _transaction() as db:
        rows = db.execute("""
            SELECT po_number, MAX(updated_at) AS last_seen, COUNT(*) AS invoice_count
            FROM invoices
            WHERE trim(po_number) <> '' AND po_number COLLATE NOCASE NOT IN (SELECT po_number FROM deleted_pos)
            GROUP BY po_number COLLATE NOCASE
            UNION ALL
            SELECT po_number, MAX(opened_at) AS last_seen, 0 AS invoice_count
            FROM po_open_events
            WHERE trim(po_number) <> '' AND po_number COLLATE NOCASE NOT IN (SELECT po_number FROM deleted_pos)
            GROUP BY po_number COLLATE NOCASE
        """).fetchall()
    grouped: dict[str, dict[str, Any]] = {}
    for row in rows:
        key = row["po_number"].casefold()
        item = grouped.get(key)
        if item is None:
            grouped[key] = {"po_number": row["po_number"], "last_seen": row["last_seen"], "invoice_count": row["invoice_count"]}
        else:
            item["last_seen"] = max(item["last_seen"], row["last_seen"])
            item["invoice_count"] += row["invoice_count"]
    return sorted(grouped.values(), key=lambda item: item["last_seen"], reverse=True)


def list_recently_deleted_pos(limit: int = 10) -> list[dict[str, Any]]:
    with _transaction() as db:
        rows = db.execute(
            "SELECT po_number, deleted_at FROM deleted_pos ORDER BY deleted_at DESC LIMIT ?",
            (max(10, limit),),
        ).fetchall()
    return [dict(row) for row in rows]


def list_recently_deleted_invoices(limit: int = 10) -> list[dict[str, Any]]:
    with _transaction() as db:
        rows = db.execute(
            "SELECT invoice_number, deleted_at FROM deleted_invoices ORDER BY deleted_at DESC LIMIT ?",
            (max(10, limit),),
        ).fetchall()
    return [dict(row) for row in rows]


def delete_invoices_by_po(po_number: str) -> int:
    with _transaction() as db:
        normalized_po = po_number.strip()
        invoice_count = db.execute("SELECT COUNT(*) FROM invoices WHERE trim(po_number) = ? COLLATE NOCASE", (normalized_po,)).fetchone()[0]
        open_count = db.execute("SELECT COUNT(*) FROM po_open_events WHERE po_number = ? COLLATE NOCASE", (normalized_po,)).fetchone()[0]
        if not invoice_count and not open_count:
            return 0
        db.execute("INSERT OR REPLACE INTO deleted_pos(po_number, deleted_at) VALUES (?, ?)",
                   (normalized_po, datetime.now().isoformat(timespec="seconds")))
        db.execute("DELETE FROM po_open_events WHERE po_number = ? COLLATE NOCASE", (normalized_po,))
        db.execute(
            """DELETE FROM documents
            WHERE kind = 'pdf' AND filename IN (
                SELECT pdf_filename FROM invoices
                WHERE trim(po_number) = ? COLLATE NOCASE
            )""",
            (normalized_po,),
        )
        cursor = db.execute(
            "DELETE FROM invoices WHERE trim(po_number) = ? COLLATE NOCASE",
            (normalized_po,),
        )
        return max(cursor.rowcount, open_count)


def delete_invoices_by_invoice_number(invoice_number: str) -> dict[str, Any]:
    """Remove one invoice, its saved PDF copy, and leave every other invoice in place."""
    matches = find_invoices_by_invoice_number(invoice_number)
    if not matches:
        return {"deleted": 0, "filenames": [], "po_numbers": []}
    now = datetime.now().isoformat(timespec="seconds")
    filenames = [row["pdf_filename"] for row in matches if row.get("pdf_filename")]
    po_numbers = [row["po_number"] for row in matches if row.get("po_number")]
    with _transaction() as db:
        db.execute(
            "INSERT OR REPLACE INTO deleted_invoices(invoice_number, deleted_at) VALUES (?, ?)",
            (invoice_number.strip(), now),
        )
        for name in filenames:
            db.execute("DELETE FROM documents WHERE kind = 'pdf' AND filename = ?", (name,))
        for row in matches:
            db.execute("DELETE FROM invoices WHERE pdf_id = ?", (row["pdf_id"],))
    return {"deleted": len(matches), "filenames": filenames, "po_numbers": po_numbers}


def delete_all_invoices() -> dict[str, Any]:
    """Remove every saved invoice and its PDF copy. Category library rows are kept."""
    rows = list_invoice_records()
    now = datetime.now().isoformat(timespec="seconds")
    filenames = [row["pdf_filename"] for row in rows if row.get("pdf_filename")]
    po_numbers = [row["po_number"] for row in rows if row.get("po_number")]
    invoice_numbers = [row["invoice_number"] for row in rows if row.get("invoice_number")]
    with _transaction() as db:
        for number in invoice_numbers:
            db.execute(
                "INSERT OR REPLACE INTO deleted_invoices(invoice_number, deleted_at) VALUES (?, ?)",
                (number, now),
            )
        if filenames:
            db.execute(
                f"DELETE FROM documents WHERE kind = 'pdf' AND filename IN ({','.join('?' for _ in filenames)})",
                filenames,
            )
        db.execute("DELETE FROM invoices")
        db.execute("DELETE FROM po_open_events")
    return {
        "deleted": len(rows),
        "filenames": filenames,
        "po_numbers": po_numbers,
        "invoice_numbers": invoice_numbers,
    }


def get_invoice(pdf_id: str) -> dict[str, Any] | None:
    with _transaction() as db:
        row = db.execute("SELECT invoice_json FROM invoices WHERE pdf_id = ?", (pdf_id,)).fetchone()
    return json.loads(row["invoice_json"]) if row else None


def set_invoice_status(pdf_id: str, status: str) -> None:
    with _transaction() as db:
        db.execute("UPDATE invoices SET status = ?, updated_at = ? WHERE pdf_id = ?", (status, datetime.now().isoformat(timespec="seconds"), pdf_id))


initialize()
