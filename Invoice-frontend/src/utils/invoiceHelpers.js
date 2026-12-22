export const BUCKET_OPTIONS = [
  { id: "labor", label: "Labor" },
  { id: "misc", label: "Miscellaneous" },
  { id: "services", label: "Services" },
  { id: "material", label: "Materials" },
];

export const META_LEFT_DEFS = [
  { key: "po_number", label: "PO #", coreLowChecked: true },
];

export const META_RIGHT_DEFS = [
  { key: "job_service_date", label: "JOB DATE", coreLowChecked: true },
  { key: "invoice_date", label: "INVOICE DATE", coreLowChecked: true },
  { key: "invoice_number", label: "INVOICE #", coreLowChecked: true },
  { key: "work_order_number", label: "WORK ORDER #", coreLowChecked: true },
];

export function money(val) {
  if (val === null || val === undefined || val === "") return "—";
  return `$${Number(val).toFixed(2)}`;
}

export function formatHoursMinutes(decimalHours) {
  const hNum = Number(decimalHours || 0);
  if (Number.isNaN(hNum) || hNum < 0) return "0 hour(s) 0 minute(s)";
  const totalMinutes = Math.round(hNum * 60);
  const hrs = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return `${hrs} hour(s) ${mins} minute(s)`;
}

export function statusClass(sopStatus) {
  if (!sopStatus) return "neutral";
  if (sopStatus === "Submitted") return "success";
  if (sopStatus === "Pending - already done") return "info";
  if (sopStatus.startsWith("Pending") || sopStatus === "Manual verification required") return "warning";
  return "danger";
}

export const PROJECTS = {
  corrigo: { id: "corrigo", label: "Invoice - Corrigo" },
  tjx: { id: "tjx", label: "Invoice - TJX" },
};

function normalizeProject(value) {
  return value === "tjx" ? "tjx" : "corrigo";
}

function readInitialProject() {
  if (typeof window === "undefined") return "corrigo";
  const fromUrl = new URLSearchParams(window.location.search).get("project");
  const stored = window.localStorage.getItem("invoice-project");
  const project = normalizeProject(fromUrl || stored || "corrigo");
  window.localStorage.setItem("invoice-project", project);
  return project;
}

let activeProject = readInitialProject();

export function getActiveProject() {
  return activeProject;
}

export function setActiveProject(value) {
  activeProject = normalizeProject(value);
  if (typeof window !== "undefined") {
    window.localStorage.setItem("invoice-project", activeProject);
  }
  return activeProject;
}

export function withProject(url) {
  const value = String(url || "");
  const join = value.includes("?") ? "&" : "?";
  return `${value}${join}project=${encodeURIComponent(activeProject)}`;
}

export async function fetchJson(url, options = {}) {
  const res = await fetch(withProject(url), options);
  const data = await res.json();
  if (!res.ok) {
    const error = new Error(data.detail || "Request failed");
    error.status = res.status;
    throw error;
  }
  return data;
}

export function firstProductDescriptionLine(description) {
  const text = String(description ?? "").replace(/\r\n?/g, "\n");
  for (const line of text.split("\n")) {
    const cleaned = line.replace(/\s+/g, " ").trim();
    if (cleaned) return cleaned;
  }
  return text.replace(/\s+/g, " ").trim();
}

export function getUnifiedRows(extracted) {
  if (!extracted) return [];
  const rows = [];
  let order = 0;
  (extracted.labor_entries || []).forEach((item, idx) =>
    rows.push({ bucket: "labor", idx, item, qtyKey: "hours", order: order++ })
  );
  (extracted.material_entries || []).forEach((item, idx) =>
    rows.push({ bucket: "material", idx, item, qtyKey: "quantity", order: order++ })
  );
  (extracted.misc_entries || []).forEach((item, idx) =>
    rows.push({ bucket: "misc", idx, item, qtyKey: "quantity", order: order++ })
  );
  (extracted.services_entries || []).forEach((item, idx) =>
    rows.push({ bucket: "services", idx, item, qtyKey: "quantity", order: order++ })
  );
  rows.sort((left, right) => {
    const leftBox = left.item.bbox;
    const rightBox = right.item.bbox;
    if (!leftBox && !rightBox) return left.order - right.order;
    if (!leftBox) return 1;
    if (!rightBox) return -1;
    return (
      (leftBox.page ?? 1) - (rightBox.page ?? 1) ||
      leftBox.y0 - rightBox.y0 ||
      leftBox.x0 - rightBox.x0 ||
      left.order - right.order
    );
  });
  return rows.map(({ order: _order, ...row }) => row);
}
