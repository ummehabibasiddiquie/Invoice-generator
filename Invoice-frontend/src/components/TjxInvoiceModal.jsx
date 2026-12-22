import React from "react";
import { money } from "../utils/invoiceHelpers";

function fieldValue(extracted, key) {
  const field = extracted?.[key];
  if (field && typeof field === "object" && "value" in field) return field.value ?? "";
  return field ?? "";
}

function completionNotes(extracted) {
  const separate = String(fieldValue(extracted, "completion_notes") || "").trim();
  if (separate) return separate;
  const text = String(fieldValue(extracted, "work_description") || "");
  const marker = /(?:^|\n)(?:Completion Notes?|REPAIR\s*\/\s*10 BUSINESS DAYS)\s*:?[ \t]*/i.exec(text);
  if (marker) return text.slice(marker.index + marker[0].length).trim();
  return text.trim();
}

function splitSummary(extracted) {
  const travel = [];
  const freight = [];
  (extracted?.misc_entries || []).forEach((item) => {
    const text = String(item.description || "").toLowerCase();
    if (text.includes("freight") || text.includes("shipping") || item.bucket === "Freight") {
      freight.push(item);
    } else {
      travel.push(item);
    }
  });
  return { travel, freight };
}

function sumAmount(items) {
  return (items || []).reduce((total, item) => total + Number(item.amount || 0), 0);
}

function sumHours(items) {
  return (items || []).reduce((total, item) => total + Number(item.hours || 0), 0);
}

export default function TjxInvoiceModal({ extracted, excelRecord, poSearch }) {
  const invoiceNumber = excelRecord?.invoice_number || fieldValue(extracted, "invoice_number") || "—";
  const poNumber = excelRecord?.po_number || fieldValue(extracted, "po_number") || poSearch.trim() || "—";
  const { travel, freight } = splitSummary(extracted);
  const laborHours = sumHours(extracted?.labor_entries);
  const materialRows = extracted?.material_entries || [];
  const otherRows = extracted?.services_entries || [];
  const notes = completionNotes(extracted);
  const subtotal = fieldValue(extracted, "subtotal");
  const tax = fieldValue(extracted, "tax");
  const invoiceTotal = fieldValue(extracted, "invoice_total");

  return (
    <div className="card tjx-modal-card">
      <div className="tjx-modal-top">
        <div>
          <p className="page-kicker">ServiceChannel</p>
          <h2>Invoice entry</h2>
        </div>
        <span className={`status-pill ${excelRecord ? "success" : "warning"}`}>
          {excelRecord ? `Excel Row #${excelRecord.row_index}` : "Excel: No Match"}
        </span>
      </div>

      <div className="excel-strip tjx-excel-strip">
        <div><span>NAME</span><strong>{excelRecord?.customer_name || fieldValue(extracted, "customer_name") || "—"}</strong></div>
        <div><span>SITE NAME</span><strong>{excelRecord?.site_name || fieldValue(extracted, "service_location") || "—"}</strong></div>
        <div><span>JOB #</span><strong>{excelRecord?.work_order_number || fieldValue(extracted, "work_order_number") || "—"}</strong></div>
        <div><span>PO #</span><strong>{poNumber}</strong></div>
        <div><span>INVOICE #</span><strong>{invoiceNumber}</strong></div>
        <div><span>AMOUNT</span><strong>{money(excelRecord?.invoice_amount ?? invoiceTotal)}</strong></div>
        <div><span>INVOICE DATE</span><strong>{excelRecord?.invoice_date || fieldValue(extracted, "invoice_date") || "—"}</strong></div>
        <div><span>REPAIR CATEGORY</span><strong>{excelRecord?.repair_category || "—"}</strong></div>
        <div><span>SOLIS NOTES</span><strong>{excelRecord?.solis_notes || "—"}</strong></div>
        <div><span>DIVISION</span><strong>{excelRecord?.division || "—"}</strong></div>
      </div>

      <section className="tjx-section">
        <h3>Invoice Number</h3>
        <input type="text" value={invoiceNumber === "—" ? "" : invoiceNumber} readOnly aria-readonly="true" />
      </section>

      <section className="tjx-section">
        <h3>Completion Notes</h3>
        <textarea value={notes} readOnly aria-readonly="true" rows={4} />
      </section>

      <section className="tjx-section">
        <h3>Summary</h3>
        <div className="tjx-summary-grid">
          <label>
            <span>Travel</span>
            <input type="text" value={money(sumAmount(travel))} readOnly aria-readonly="true" />
          </label>
          <label>
            <span>Freight</span>
            <input type="text" value={money(sumAmount(freight))} readOnly aria-readonly="true" />
          </label>
          <label>
            <span>Tax</span>
            <input type="text" value={tax === "" || tax == null ? "" : money(tax)} readOnly aria-readonly="true" />
          </label>
          <label>
            <span>Subtotal</span>
            <input type="text" value={subtotal === "" || subtotal == null ? "" : money(subtotal)} readOnly aria-readonly="true" />
          </label>
          <label>
            <span>Invoice Total</span>
            <input type="text" value={invoiceTotal === "" || invoiceTotal == null ? "" : money(invoiceTotal)} readOnly aria-readonly="true" />
          </label>
        </div>
      </section>

      <section className="tjx-section">
        <h3>Labor</h3>
        <div className="tjx-labor-grid">
          <label><span>Skill Level Required</span><input type="text" value="Technician" readOnly aria-readonly="true" /></label>
          <label><span>Type Required</span><input type="text" value="Regular" readOnly aria-readonly="true" /></label>
          <label><span>Techs</span><input type="text" value="1" readOnly aria-readonly="true" /></label>
          <label><span>Hours</span><input type="text" value={laborHours.toFixed(2)} readOnly aria-readonly="true" /></label>
        </div>
        {(extracted?.labor_entries || []).length > 0 && (
          <ul className="tjx-line-list">
            {extracted.labor_entries.map((item, index) => (
              <li key={`labor-${index}`}>
                <span>{item.description}</span>
                <strong>{Number(item.hours || 0).toFixed(2)} hrs</strong>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="tjx-section">
        <h3>Material</h3>
        <table className="corrigo-line-table">
          <thead>
            <tr>
              <th>DESCRIPTION</th>
              <th style={{ width: "110px" }}>QTY</th>
              <th style={{ width: "115px" }}>RATE</th>
              <th style={{ width: "115px" }}>TOTAL</th>
            </tr>
          </thead>
          <tbody>
            {materialRows.length === 0 ? (
              <tr>
                <td colSpan={4} className="muted-small" style={{ textAlign: "center", padding: "14px" }}>
                  No material lines extracted from this PDF.
                </td>
              </tr>
            ) : (
              materialRows.map((item, index) => (
                <tr key={`material-${index}`}>
                  <td><input type="text" value={item.description ?? ""} readOnly aria-readonly="true" /></td>
                  <td><input type="text" value={Number(item.quantity || 0).toFixed(2)} readOnly aria-readonly="true" /></td>
                  <td><input type="text" value={money(item.rate ?? 0)} readOnly aria-readonly="true" /></td>
                  <td><input type="text" value={money(item.amount ?? 0)} readOnly aria-readonly="true" /></td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>

      <section className="tjx-section">
        <h3>Other</h3>
        {otherRows.length === 0 ? (
          <p className="muted-small">No maintenance or other charges extracted from this PDF.</p>
        ) : (
          <ul className="tjx-line-list">
            {otherRows.map((item, index) => (
              <li key={`other-${index}`}>
                <span>{item.description}</span>
                <strong>{money(item.amount)}</strong>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="tjx-section">
        <h3>Attachment</h3>
        <p className="muted-small">Upload the supporting PDFs in this order: T.pdf, WO.pdf, SR.pdf.</p>
        <ol className="tjx-attachments">
          <li>T.pdf</li>
          <li>WO.pdf</li>
          <li>SR.pdf</li>
        </ol>
      </section>
    </div>
  );
}
