import React from "react";
import { withProject } from "../utils/invoiceHelpers";

const NAV = [
  { id: "workspace", label: "Open an invoice" },
  { id: "upload", label: "Upload task" },
  { id: "tracker", label: "Invoices" },
  { id: "library", label: "Category library" },
  { id: "admin", label: "Delete task" },
];

export default function TopBar({ activeTab, onSwitchTab, invoiceCount = 0 }) {
  return (
    <aside className="app-side">
      <p className="app-side-kicker">Invoice Checker</p>
      <p className="app-side-title">Invoices</p>
      <nav className="app-nav" aria-label="Main">
        {NAV.map((item) => (
          <button
            key={item.id}
            type="button"
            className={activeTab === item.id ? "active" : ""}
            onClick={() => onSwitchTab(item.id)}
          >
            {item.id === "tracker" ? `${item.label} (${invoiceCount})` : item.label}
          </button>
        ))}
      </nav>
      <div className="app-side-foot">
        <a href={withProject("/api/excel/download")} download>Download spreadsheet</a>
      </div>
    </aside>
  );
}
