import React from "react";
import { money } from "../utils/invoiceHelpers";

export default function ExcelTrackerTab({ records, onRefresh, project = "corrigo" }) {
  const invoiceCount = records.length;
  const isTjx = project === "tjx";

  return (
    <main className="tracker-view">
      <div className="shell-toolbar">
        <div>
          <p className="page-kicker">Records</p>
          <h2 className="page-title">Invoices</h2>
          <p className="page-lead">
            {isTjx
              ? "Invoice number, PO, site, repair category, and amount from the saved TJX invoices."
              : "Invoice number, PO, and amount from the saved invoices."}
          </p>
        </div>
        <div className="shell-actions">
          <button type="button" className="shell-btn" onClick={onRefresh}>Refresh</button>
        </div>
      </div>
      <div className="invoice-count-card" role="status">
        <strong>{invoiceCount}</strong>
        <span>{invoiceCount === 1 ? "invoice" : "invoices"}</span>
      </div>
      <section className="shell-card">
        <div className="table-scroll">
          <table className="shell-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Invoice #</th>
                <th>PO #</th>
                {isTjx && <th>Site</th>}
                {isTjx && <th>Repair Category</th>}
                <th>Amount</th>
              </tr>
            </thead>
            <tbody>
              {records.map((rec, index) => (
                <tr key={`${rec.row_index}-${rec.po_number}`}>
                  <td>{index + 1}</td>
                  <td><strong>{rec.invoice_number || "—"}</strong></td>
                  <td>{rec.po_number}</td>
                  {isTjx && <td>{rec.site_name || "—"}</td>}
                  {isTjx && <td>{rec.repair_category || "—"}</td>}
                  <td>{money(rec.invoice_amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
