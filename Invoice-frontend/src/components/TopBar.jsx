import React from "react";
import { PROJECTS, withProject } from "../utils/invoiceHelpers";

const NAV = [
  { id: "workspace", label: "Open an invoice" },
  { id: "upload", label: "Upload task" },
  { id: "tracker", label: "Invoices" },
  { id: "library", label: "Category library" },
  { id: "admin", label: "Delete task" },
];

export default function TopBar({
  activeTab,
  onSwitchTab,
  invoiceCount = 0,
  project = "corrigo",
  onSwitchProject,
}) {
  const showMenu = project !== "tjx";

  return (
    <aside className="app-side">
      <p className="app-side-kicker">Invoice Checker</p>
      <p className="app-side-title">Invoices</p>
      <div className="project-switch" role="tablist" aria-label="Project">
        {Object.values(PROJECTS).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={project === item.id}
            className={project === item.id ? "active" : ""}
            onClick={() => onSwitchProject(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      {showMenu && (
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
      )}
      {showMenu && (
        <div className="app-side-foot">
          <a href={withProject("/api/excel/download")} download>Download spreadsheet</a>
        </div>
      )}
    </aside>
  );
}
