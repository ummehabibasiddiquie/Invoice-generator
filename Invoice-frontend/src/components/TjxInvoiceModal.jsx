import React, { useMemo, useState } from "react";

const TABS = [
  { id: "summary", label: "SUMMARY" },
  { id: "labor", label: "LABOR" },
  { id: "travel", label: "TRAVEL" },
  { id: "material", label: "MATERIAL" },
  { id: "other", label: "OTHER" },
  { id: "attachments", label: "ATTACHMENTS" },
];

const EMPTY_INVOICE = {
  repairTitle: "REPAIR / 10 BUSINESS DAYS",
  repairNote: "",
  completionNotes: "",
  labor: [],
  travel: [],
  material: [],
  other: [],
  freight: null,
  tax: null,
  attachments: [{ name: "T.pdf" }, { name: "WO.pdf" }, { name: "SR.pdf" }],
};

function fieldValue(extracted, key) {
  const field = extracted?.[key];
  if (field && typeof field === "object" && "value" in field) return field.value ?? "";
  return field ?? "";
}

function toNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function amountOf(unitPrice, qty) {
  const price = toNumber(unitPrice);
  const quantity = toNumber(qty);
  if (price == null || quantity == null) return 0;
  return Math.round(price * quantity * 100) / 100;
}

function formatAmount(value, { blankZero = false } = {}) {
  const number = toNumber(value);
  if (number == null) return "";
  if (blankZero && number === 0) return "";
  return number.toFixed(2);
}

function completionNotes(extracted) {
  const separate = String(fieldValue(extracted, "completion_notes") || "").trim();
  if (separate) return separate;
  return String(fieldValue(extracted, "work_description") || "").trim();
}

function splitTravelAndFreight(extracted) {
  const travel = [];
  let freight = 0;
  let hasFreight = false;
  (extracted?.misc_entries || []).forEach((item) => {
    const text = String(item.description || "").toLowerCase();
    if (text.includes("freight") || text.includes("shipping") || item.bucket === "Freight") {
      freight += item.rate != null && item.rate !== ""
        ? amountOf(item.rate, item.quantity ?? 1)
        : Number(item.amount || 0);
      hasFreight = true;
    } else {
      travel.push({
        description: item.description || "",
        unit: "Each",
        unitPrice: item.rate ?? "",
        qty: item.quantity ?? 1,
      });
    }
  });
  return { travel, freight: hasFreight ? freight : null };
}

function mapExtractedInvoice(extracted) {
  const { travel, freight } = splitTravelAndFreight(extracted);
  return {
    repairTitle: "REPAIR / 10 BUSINESS DAYS",
    repairNote: "",
    completionNotes: completionNotes(extracted),
    labor: (extracted?.labor_entries || []).map((item) => ({
      skillLevel: "Technician",
      type: "Regular",
      techs: "1",
      hourlyRate: item.rate ?? "",
      hours: item.hours ?? "",
    })),
    travel,
    material: (extracted?.material_entries || []).map((item) => ({
      description: item.description || "",
      partNumber: "",
      unit: "Each",
      unitPrice: item.rate ?? "",
      qty: item.quantity ?? "",
    })),
    other: (extracted?.services_entries || []).map((item) => ({
      description: item.description || "",
      type: "Discount",
      amount: item.rate != null && item.rate !== ""
        ? amountOf(item.rate, item.quantity ?? 1)
        : (item.amount ?? ""),
    })),
    freight,
    tax: fieldValue(extracted, "tax"),
    attachments: [{ name: "T.pdf" }, { name: "WO.pdf" }, { name: "SR.pdf" }],
  };
}

function laborAmount(labor) {
  const techs = toNumber(labor?.techs) || 1;
  const rate = toNumber(labor?.hourlyRate);
  const hours = toNumber(labor?.hours);
  if (rate == null || hours == null) return 0;
  return Math.round(techs * rate * hours * 100) / 100;
}

function laborRowsAmount(rows) {
  return (rows || []).reduce((sum, row) => sum + laborAmount(row), 0);
}

function WarnMark() {
  return <span className="sc-warn" aria-hidden="true">!</span>;
}

function AmountBox({ label, value }) {
  return (
    <div className="sc-amount-box">
      <span>{label}</span>
      <strong>{formatAmount(value)}</strong>
    </div>
  );
}

function TotalBar({ total }) {
  return (
    <div className="sc-total-bar">
      <span>USD</span>
      <strong>Total {formatAmount(total)}</strong>
    </div>
  );
}

function SummaryTab({ invoice, totals }) {
  return (
    <div className="sc-summary">
      <div className="sc-summary-left">
        <h3>{invoice.repairTitle}</h3>
        {invoice.repairNote ? <p className="sc-repair-note">{invoice.repairNote}</p> : null}
        <textarea value={invoice.completionNotes} readOnly aria-readonly="true" rows={8} />
      </div>
      <div className="sc-summary-right">
        <div className="sc-summary-head">
          <span />
          <span>Amount</span>
        </div>
        {[
          ["1", "Labor", totals.labor, true],
          ["2", "Travel", totals.travel, false],
          ["3", "Material", totals.material, false],
          ["4", "Freight", totals.freight, true],
          ["5", "Other", totals.other, false],
        ].map(([num, label, value, blankZero]) => (
          <label key={label} className="sc-summary-row">
            <span>
              {num} {label}
            </span>
            <input type="text" value={formatAmount(value, { blankZero })} readOnly aria-readonly="true" />
          </label>
        ))}
        <label className="sc-summary-row sc-subtotal-row">
          <span>Sub Total</span>
          <input type="text" value={formatAmount(totals.subtotal)} readOnly aria-readonly="true" />
        </label>
        <label className="sc-summary-row">
          <span>Tax</span>
          <input type="text" value={formatAmount(invoice.tax)} readOnly aria-readonly="true" />
        </label>
      </div>
    </div>
  );
}

function LaborTab({ rows, amount }) {
  const laborRows = rows.length
    ? rows
    : [{ skillLevel: "Technician", type: "Regular", techs: "1", hourlyRate: "", hours: "" }];
  return (
    <div className="sc-labor">
      <div className="sc-checkin">
        <strong>Check-In</strong>
        <span>No Check-in Information</span>
      </div>
      <div className="sc-labor-head">
        <span />
        <span />
        <span />
        <span># of Techs</span>
        <span>Hourly Rate</span>
        <span>Hours</span>
        <span>Amount</span>
        <span />
      </div>
      {laborRows.map((labor, index) => {
        const techsMissing = !String(labor.techs || "").trim();
        const hoursMissing = !String(labor.hours || "").trim();
        return (
          <div key={`labor-${index}`} className="sc-labor-row">
            <span className="sc-row-num">{index + 1}</span>
            <input type="text" value={labor.skillLevel} readOnly aria-readonly="true" />
            <input type="text" value={labor.type} readOnly aria-readonly="true" />
            <div className={`sc-input-wrap ${techsMissing ? "needs-value" : ""}`}>
              <input type="text" value={labor.techs} readOnly aria-readonly="true" />
              {techsMissing ? <WarnMark /> : null}
            </div>
            <div className="sc-rate-wrap">
              <input type="text" value={formatAmount(labor.hourlyRate)} readOnly aria-readonly="true" />
              <em>agreed rate</em>
            </div>
            <div className={`sc-input-wrap ${hoursMissing ? "needs-value" : ""}`}>
              <input type="text" value={formatAmount(labor.hours)} readOnly aria-readonly="true" />
              {hoursMissing ? <WarnMark /> : null}
            </div>
            <input className="sc-amount-input" type="text" value={formatAmount(laborAmount(labor))} readOnly aria-readonly="true" />
            <span className="sc-remove">Remove</span>
          </div>
        );
      })}
      <div className="sc-labor-row sc-labor-required">
        <span />
        <input type="text" value="Skill Level Required" readOnly aria-readonly="true" />
        <input type="text" value="Type Required" readOnly aria-readonly="true" />
        <input type="text" value="" readOnly aria-readonly="true" />
        <input type="text" value="" readOnly aria-readonly="true" />
        <input type="text" value="" readOnly aria-readonly="true" />
        <input className="sc-amount-input" type="text" value="0.00" readOnly aria-readonly="true" />
        <span />
      </div>
      <AmountBox label="Labor Amount" value={amount} />
    </div>
  );
}

function TravelTab({ rows, amount }) {
  return (
    <div className="sc-travel">
      <div className="sc-line-head sc-travel-grid">
        <span />
        <span />
        <span>Unit</span>
        <span>Unit Price</span>
        <span>Qty</span>
        <span>Amount</span>
        <span />
      </div>
      {rows.map((row, index) => (
        <div key={`travel-${index}`} className="sc-line-row sc-travel-grid">
          <span className="sc-row-num">{index + 1}</span>
          <input type="text" value={row.description} readOnly aria-readonly="true" />
          <input type="text" value={row.unit || "Each"} readOnly aria-readonly="true" />
          <input type="text" value={formatAmount(row.unitPrice)} readOnly aria-readonly="true" />
          <input type="text" value={formatAmount(row.qty)} readOnly aria-readonly="true" />
          <input className="sc-amount-input" type="text" value={formatAmount(row.amount ?? amountOf(row.unitPrice, row.qty))} readOnly aria-readonly="true" />
          <span className="sc-remove">Remove</span>
        </div>
      ))}
      <div className="sc-line-row sc-travel-grid">
        <span />
        <input type="text" placeholder="Description Required" value="" readOnly aria-readonly="true" />
        <input type="text" value="Each" readOnly aria-readonly="true" />
        <input type="text" value="" readOnly aria-readonly="true" />
        <input type="text" value="" readOnly aria-readonly="true" />
        <input className="sc-amount-input" type="text" value="0.00" readOnly aria-readonly="true" />
        <span />
      </div>
      <AmountBox label="Travel Amount" value={amount} />
    </div>
  );
}

function MaterialTab({ rows, amount }) {
  return (
    <div className="sc-material">
      <div className="sc-line-head sc-material-grid">
        <span />
        <span />
        <span>Part #</span>
        <span>Unit</span>
        <span>Unit Price</span>
        <span>Qty</span>
        <span>Amount</span>
        <span />
      </div>
      {rows.map((row, index) => (
        <div key={`material-${index}`} className="sc-line-row sc-material-grid">
          <span className="sc-row-num">{index + 1}</span>
          <input type="text" value={row.description} readOnly aria-readonly="true" />
          <input type="text" value={row.partNumber || ""} readOnly aria-readonly="true" />
          <input type="text" value={row.unit || "Each"} readOnly aria-readonly="true" />
          <input type="text" value={formatAmount(row.unitPrice)} readOnly aria-readonly="true" />
          <input type="text" value={formatAmount(row.qty)} readOnly aria-readonly="true" />
          <input className="sc-amount-input" type="text" value={formatAmount(row.amount ?? amountOf(row.unitPrice, row.qty))} readOnly aria-readonly="true" />
          <span className="sc-remove">Remove</span>
        </div>
      ))}
      <div className="sc-line-row sc-material-grid">
        <span />
        <div className="sc-input-wrap needs-value">
          <input type="text" placeholder="Description Required" value="" readOnly aria-readonly="true" />
          <WarnMark />
        </div>
        <input type="text" value="" readOnly aria-readonly="true" />
        <input type="text" value="Each" readOnly aria-readonly="true" />
        <div className="sc-input-wrap needs-value">
          <input type="text" value="" readOnly aria-readonly="true" />
          <WarnMark />
        </div>
        <div className="sc-input-wrap needs-value">
          <input type="text" value="" readOnly aria-readonly="true" />
          <WarnMark />
        </div>
        <input className="sc-amount-input" type="text" value="0.00" readOnly aria-readonly="true" />
        <span />
      </div>
      <AmountBox label="Material Amount" value={amount} />
    </div>
  );
}

function OtherTab({ rows, amount }) {
  const displayRows = rows.length ? rows : [{ description: "", type: "Discount", amount: "" }];
  return (
    <div className="sc-other">
      <div className="sc-line-head sc-other-grid">
        <span />
        <span>Description</span>
        <span />
        <span>Amount</span>
      </div>
      {displayRows.map((row, index) => (
        <div key={`other-${index}`} className="sc-line-row sc-other-grid">
          <span />
          <input
            type="text"
            placeholder="Comments (100 char max)"
            value={row.description || ""}
            readOnly
            aria-readonly="true"
          />
          <input type="text" value={row.type || "Discount"} readOnly aria-readonly="true" />
          <input type="text" value={formatAmount(row.amount)} readOnly aria-readonly="true" />
        </div>
      ))}
      <button type="button" className="sc-add-charge">+ Another Charge</button>
      <AmountBox label="Other Amount" value={amount} />
    </div>
  );
}

function AttachmentsTab({ attachments }) {
  return (
    <div className="sc-attachments">
      <p>{attachments.length} attachments</p>
      <ol>
        {attachments.map((file) => (
          <li key={file.name}>{file.name}</li>
        ))}
      </ol>
    </div>
  );
}

export default function TjxInvoiceModal({ extracted }) {
  const [activeTab, setActiveTab] = useState("summary");
  const invoice = useMemo(
    () => (extracted ? mapExtractedInvoice(extracted) : EMPTY_INVOICE),
    [extracted]
  );

  const totals = useMemo(() => {
    const labor = laborRowsAmount(invoice.labor);
    const travel = invoice.travel.reduce((sum, row) => sum + amountOf(row.unitPrice, row.qty), 0);
    const material = invoice.material.reduce((sum, row) => sum + amountOf(row.unitPrice, row.qty), 0);
    const other = invoice.other.reduce((sum, row) => sum + (toNumber(row.amount) || 0), 0);
    const freight = toNumber(invoice.freight) || 0;
    const tax = toNumber(invoice.tax) || 0;
    const subtotal = Math.round((labor + travel + material + freight + other) * 100) / 100;
    return {
      labor,
      travel,
      material,
      other,
      freight,
      tax,
      subtotal,
      total: Math.round((subtotal + tax) * 100) / 100,
    };
  }, [invoice]);

  const tabLabel = (tab) =>
    tab.id === "attachments" ? `${invoice.attachments.length} ATTACHMENTS` : tab.label;

  return (
    <div className="card tjx-modal-card sc-invoice">
      <div className="sc-tabs" role="tablist" aria-label="ServiceChannel invoice tabs">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={activeTab === tab.id ? "active" : ""}
            onClick={() => setActiveTab(tab.id)}
          >
            {tabLabel(tab)}
          </button>
        ))}
      </div>

      <div className="sc-tab-panel" role="tabpanel">
        {activeTab === "summary" && <SummaryTab invoice={invoice} totals={totals} />}
        {activeTab === "labor" && <LaborTab rows={invoice.labor} amount={totals.labor} />}
        {activeTab === "travel" && <TravelTab rows={invoice.travel} amount={totals.travel} />}
        {activeTab === "material" && <MaterialTab rows={invoice.material} amount={totals.material} />}
        {activeTab === "other" && <OtherTab rows={invoice.other} amount={totals.other} />}
        {activeTab === "attachments" && <AttachmentsTab attachments={invoice.attachments} />}
        <TotalBar total={totals.total} />
      </div>
    </div>
  );
}
