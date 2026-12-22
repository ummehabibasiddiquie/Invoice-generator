import React from "react";
import LookupLoader from "./LookupLoader";

export default function LookupBar({
  poSearch,
  onPoSearchChange,
  onLookupPO,
  selectedPdfId,
  showPdf,
  onTogglePdf,
  lookupWarnings,
  lookupLoading = false,
  project = "corrigo",
}) {
  return (
    <section className="shell-card">
      <div className="shell-step">
        <h3>Open by invoice number or PO</h3>
        <p>
          {project === "tjx"
            ? "Search the invoice number or PO. The invoice below stays in the ServiceChannel layout."
            : "Search the invoice number or PO. The invoice below stays in the usual invoice layout."}
        </p>
        <div className="shell-field">
          <input
            id="poSearchInput"
            type="text"
            placeholder="155697 or 00092460"
            aria-label="Invoice number or PO"
            value={poSearch}
            onChange={(e) => onPoSearchChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !lookupLoading) onLookupPO(poSearch);
            }}
            disabled={lookupLoading}
          />
          <button type="button" className="shell-btn" onClick={() => onLookupPO(poSearch)} disabled={lookupLoading}>
            {lookupLoading ? "Opening..." : "Open"}
          </button>
        </div>
        {lookupLoading ? <LookupLoader /> : null}
        {selectedPdfId && (
          <button type="button" className="shell-link" onClick={onTogglePdf}>
            {showPdf ? "Hide source PDF" : "Show source PDF"}
          </button>
        )}
      </div>

      {lookupWarnings && lookupWarnings.length > 0 && (
        <div className="banner">{lookupWarnings.join(" | ")}</div>
      )}
    </section>
  );
}
