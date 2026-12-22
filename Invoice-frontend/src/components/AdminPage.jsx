import React, { useState } from "react";
import { fetchJson } from "../utils/invoiceHelpers";

export default function AdminPage({ onDeleted, project = "corrigo" }) {
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [notice, setNotice] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const deleteInvoice = async (event) => {
    event.preventDefault();
    const invoiceNumbers = [...new Set(invoiceNumber.split(/[\s,;]+/).map((value) => value.trim()).filter(Boolean))];
    if (!invoiceNumbers.length || deleting) return;
    setDeleting(true);
    setNotice(null);
    try {
      const result = await fetchJson("/api/admin/invoices/delete-by-invoice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invoice_numbers: invoiceNumbers }),
      });
      const deletedCount = result.deleted.length;
      setNotice({
        tone: result.missing.length ? "warn" : "ok",
        title: deletedCount === 1 ? "Invoice deleted" : "Invoices deleted",
        message: result.missing.length
          ? `${deletedCount} invoice${deletedCount === 1 ? "" : "s"} deleted. Not found: ${result.missing.map((item) => item.invoice_number).join(", ")}.`
          : deletedCount === 1
            ? "1 invoice is deleted."
            : `${deletedCount} invoices are deleted.`,
      });
      setInvoiceNumber("");
      await onDeleted?.();
    } catch (err) {
      setNotice({ tone: "warn", title: "Delete failed", message: err.message });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <main className="admin-view">
      <p className="page-kicker">Assistant manager</p>
      <h2 className="page-title">Delete a task</h2>
      <p className="page-lead">
        Remove finished invoices from the database, the saved PDFs, and the invoices list. The category library is kept.
      </p>
      <section className="shell-card">
        <form className="po-delete-form" onSubmit={deleteInvoice}>
          <label htmlFor="delete-invoice-number">Invoice numbers (one per line, or separated by commas/spaces)
            <textarea
              id="delete-invoice-number"
              value={invoiceNumber}
              onChange={(event) => setInvoiceNumber(event.target.value)}
              placeholder="Enter invoice numbers"
              rows={7}
              autoComplete="off"
              required
            />
          </label>
          <button className="shell-btn danger" type="submit" disabled={deleting || !invoiceNumber.trim()}>
            {deleting ? "Deleting..." : "Delete these invoices"}
          </button>
        </form>
        <button
          className="shell-btn danger"
          type="button"
          disabled={deleting}
          onClick={async () => {
            if (!window.confirm("Delete every uploaded invoice for this task?")) return;
            setDeleting(true);
            setNotice(null);
            try {
              await fetchJson("/api/admin/invoices/delete-all", { method: "POST" });
              setNotice({
                tone: "ok",
                title: "All invoices deleted",
                message: "All invoices are deleted.",
              });
              await onDeleted?.();
            } catch (err) {
              setNotice({ tone: "warn", title: "Delete failed", message: err.message });
            } finally {
              setDeleting(false);
            }
          }}
        >
          Delete all uploaded invoices
        </button>
        {notice && (
          <div className={`upload-notice ${notice.tone || "info"}`} role={notice.tone === "warn" ? "alert" : "status"}>
            <strong>{notice.title}</strong>
            <span>{notice.message}</span>
          </div>
        )}
      </section>
    </main>
  );
}
