import React, { useCallback, useEffect, useState } from "react";
import TopBar from "./components/TopBar";
import LookupBar from "./components/LookupBar";
import UploadTask from "./components/UploadTask";
import PdfViewerPane from "./components/PdfViewerPane";
import CorrigoInvoiceModal from "./components/CorrigoInvoiceModal";
import TjxInvoiceModal from "./components/TjxInvoiceModal";
import ExcelTrackerTab from "./components/ExcelTrackerTab";
import AdminPage from "./components/AdminPage";
import CategoryLibraryTab from "./components/CategoryLibraryTab";
import { fetchJson, getActiveProject, PROJECTS, setActiveProject, withProject } from "./utils/invoiceHelpers";

const DEFAULT_CORRIGO_CTX = {
  action: "Create",
  portal_state: "ready",
  existing_corrigo_total: null,
  nte_amount: null,
  repair_code: "",
  technician_count: 1,
  refrigerant: "NO",
  existing_work_description: "",
};

const DEFAULT_CONFIRMATIONS = {
  confirm_wo_filename: false,
  confirm_tax_absent_or_zero: false,
  confirmed_low_confidence_fields: [],
};

function uploadStatusNotice(savedCount, alreadyCount) {
  if (savedCount && alreadyCount) {
    const savedLabel = savedCount === 1 ? "1 new invoice was saved" : `${savedCount} new invoices were saved`;
    const alreadyLabel = alreadyCount === 1 ? "1 invoice already exists" : `${alreadyCount} invoices already exist`;
    return {
      tone: "warn",
      title: "Some invoices already exist",
      message: `${savedLabel}. ${alreadyLabel}.`,
    };
  }
  if (alreadyCount) {
    return {
      tone: "warn",
      title: alreadyCount === 1 ? "Invoice already exists" : "Invoices already exist",
      message: alreadyCount === 1
        ? "This invoice already exists. You can open it by invoice number."
        : `These ${alreadyCount} invoices already exist. You can open them by invoice number.`,
    };
  }
  if (savedCount) {
    return {
      tone: "ok",
      title: savedCount === 1 ? "Invoice saved" : "Invoices saved",
      message: savedCount === 1
        ? "1 invoice was saved. You can open it by invoice number."
        : `${savedCount} invoices were saved. You can open them by invoice number.`,
    };
  }
  return {
    tone: "warn",
    title: "No invoices saved",
    message: "No PDFs were uploaded.",
  };
}

export default function App() {
  const [activeTab, setActiveTab] = useState(window.location.pathname === "/admin" ? "admin" : "workspace");
  const [project, setProject] = useState(getActiveProject());
  const agentName = "Universal Agent";
  const [saveState, setSaveState] = useState("Saved to database");
  const [poSearch, setPoSearch] = useState("");
  const [quickRecords, setQuickRecords] = useState([]);
  const [lookupWarnings, setLookupWarnings] = useState([]);
  const [uploadNotices, setUploadNotices] = useState([]);
  const [uploadProgress, setUploadProgress] = useState(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [extracted, setExtracted] = useState(null);
  const [excelRecord, setExcelRecord] = useState(null);
  const [validation, setValidation] = useState(null);

  const [corrigoCtx, setCorrigoCtx] = useState(DEFAULT_CORRIGO_CTX);
  const [repairCategoryOverride, setRepairCategoryOverride] = useState("");
  const [confirmations, setConfirmations] = useState(DEFAULT_CONFIRMATIONS);
  const [submitResultMessage, setSubmitResultMessage] = useState("");

  const [showPdf, setShowPdf] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [activeBboxField, setActiveBboxField] = useState(null);

  const loadExcelRecords = useCallback(async () => {
    try {
      const data = await fetchJson("/api/invoices");
      setQuickRecords(data.records || []);
    } catch (err) {
      console.error("Failed loading invoices:", err);
    }
  }, [project]);

  const runValidation = useCallback(
    async (nextExtracted, nextExcel, nextCtx, nextConfs, nextRepairCat) => {
      if (!nextExtracted) {
        setValidation(null);
        return;
      }
      try {
        const res = await fetchJson("/api/validate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            agent_name: agentName,
            extracted: nextExtracted,
            excel_record: nextExcel,
            corrigo: nextCtx,
            confirmations: nextConfs,
            repair_category_override: nextRepairCat.trim() || null,
          }),
        });
        setValidation(res.validation);
      } catch (err) {
        console.error("Validation error:", err);
      }
    },
    [agentName]
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      runValidation(extracted, excelRecord, corrigoCtx, confirmations, repairCategoryOverride);
    }, 150);
    return () => clearTimeout(timer);
  }, [extracted, excelRecord, corrigoCtx, confirmations, repairCategoryOverride, runValidation]);

  useEffect(() => {
    if (!extracted?.pdf_id) return undefined;
    setSaveState("Saving...");
    const payload = { extracted, excel_record: excelRecord, corrigo: corrigoCtx,
      confirmations, repair_category_override: repairCategoryOverride, agent_name: agentName };
    const timer = setTimeout(async () => {
      try {
        await fetchJson("/api/invoices/autosave", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        setSaveState("Saved to database");
      } catch (err) {
        setSaveState(`Save failed: ${err.message}`);
      }
    }, 500);
    const flushOnClose = () => {
      const body = new Blob([JSON.stringify(payload)], { type: "application/json" });
      if (navigator.sendBeacon) navigator.sendBeacon(withProject("/api/invoices/autosave"), body);
    };
    window.addEventListener("pagehide", flushOnClose);
    return () => { clearTimeout(timer); window.removeEventListener("pagehide", flushOnClose); };
  }, [extracted, excelRecord, corrigoCtx, confirmations, repairCategoryOverride, agentName]);

  const applyLookupResponse = (data) => {
    const draft = data.saved_draft || {};
    setExcelRecord(data.excel_record || draft.excel_record);
    setExtracted(data.extracted || draft.extracted);
    setLookupWarnings(data.lookup_warnings || []);
    setShowPdf(false);
    setCurrentPage(1);
    setActiveBboxField(null);
    setConfirmations(draft.confirmations || DEFAULT_CONFIRMATIONS);
    setSubmitResultMessage("");
    setCorrigoCtx(draft.corrigo || { ...DEFAULT_CORRIGO_CTX });
    setRepairCategoryOverride(data.excel_record?.repair_category || draft.repair_category_override || "");
  };

  const handleLookupPO = useCallback(async (po) => {
    const cleaned = (po || "").trim();
    if (!cleaned) return;
    setUploadNotices([]);
    setLookupLoading(true);
    setLookupWarnings([]);
    setExtracted(null);
    setExcelRecord(null);
    setValidation(null);
    setShowPdf(false);
    setSubmitResultMessage("");
    try {
      const data = await fetchJson(`/api/lookup-invoice?invoice_number=${encodeURIComponent(cleaned)}`);
      applyLookupResponse(data);
    } catch (err) {
      setLookupWarnings([err.message]);
    } finally {
      setLookupLoading(false);
    }
  }, []);

  const fileAsDataUrl = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });

    const handleUploadPdf = async (files) => {
    const selectedFiles = Array.from(files || []);
    if (!selectedFiles.length) return { loadedCount: 0 };
    setUploadNotices([]);
    setUploadProgress({
      phase: "pdfs",
      current: 0,
      total: selectedFiles.length,
      filename: selectedFiles[0]?.name || "",
    });
    const warnings = [];
    const uploaded = [];
    const alreadySaved = [];
    let replacePreviousUploads = true;
    try {
      for (const [index, file] of selectedFiles.entries()) {
        setUploadProgress({
          phase: "pdfs",
          current: index,
          total: selectedFiles.length,
          filename: file.name,
        });
        try {
          const data = await fetchJson("/api/upload-pdf", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              filename: file.name,
              content_base64: await fileAsDataUrl(file),
              po_number: null,
              replace_previous_uploads: replacePreviousUploads,
            }),
          });
          if (data.extracted && data.already_saved) {
            alreadySaved.push(data.extracted);
          } else if (data.extracted) {
            uploaded.push(data.extracted);
          } else if (data.lookup_warnings?.length) {
            warnings.push(...data.lookup_warnings);
          }
          replacePreviousUploads = false;
        } catch (err) {
          warnings.push(`${file.name}: ${err.message}`);
        }
        setUploadProgress({
          phase: "pdfs",
          current: index + 1,
          total: selectedFiles.length,
          filename: file.name,
        });
      }
      const otherWarnings = warnings.filter((message) => !message.toLowerCase().includes("work order sheet"));
      setUploadNotices([
        uploadStatusNotice(uploaded.length, alreadySaved.length),
        ...otherWarnings.map((message) => ({ tone: "warn", title: "Upload warning", message })),
      ]);
      await loadExcelRecords();
      return { loadedCount: uploaded.length + alreadySaved.length };
    } finally {
      setUploadProgress((current) => (current?.phase === "excel" ? current : null));
    }
  };

  const handleUploadExcel = async (file) => {
    if (!file) return false;
    setUploadProgress({
      phase: "excel",
      current: 0,
      total: 1,
      filename: file.name,
    });
    try {
      await fetchJson("/api/upload-excel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, content_base64: await fileAsDataUrl(file) }),
      });
      await loadExcelRecords();
      return true;
    } catch (_err) {
      return false;
    }
  };

  useEffect(() => {
    loadExcelRecords();
  }, [loadExcelRecords]);

  const handleFieldChange = (key, value) => {
    setExtracted((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        [key]: { ...(prev[key] || { confidence: 1.0 }), value },
      };
    });
  };

  const handleToggleLowConf = (fieldKey, checked) => {
    setConfirmations((prev) => {
      const list = prev.confirmed_low_confidence_fields;
      const next = checked
        ? list.includes(fieldKey)
          ? list
          : [...list, fieldKey]
        : list.filter((x) => x !== fieldKey);
      return { ...prev, confirmed_low_confidence_fields: next };
    });
  };

  const handleFocusField = (fieldKey) => {
    setActiveBboxField(fieldKey);
    const bboxPage = extracted?.[fieldKey]?.bbox?.page;
    if (bboxPage && bboxPage !== currentPage) {
      setCurrentPage(bboxPage);
    }
  };

  const handleSubmit = async () => {
    if (!extracted) return;
    try {
      const res = await fetchJson("/api/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent_name: agentName,
          extracted,
          excel_record: excelRecord,
          corrigo: corrigoCtx,
          confirmations,
          repair_category_override: repairCategoryOverride.trim() || null,
          simulate_invoicing_upload_fail_attempts: 0,
          simulate_chat_upload_fail_attempts: 0,
        }),
      });
      setValidation(res.validation);
      setSubmitResultMessage(`[${res.sop_status}] ${res.message}`);
      await loadExcelRecords();
    } catch (err) {
      setSubmitResultMessage(`Error: ${err.message}`);
    }
  };

  return (
    <div className="app-shell">
      <TopBar
        activeTab={activeTab}
        invoiceCount={quickRecords.length}
        project={project}
        onSwitchProject={(nextProject) => {
          const selected = setActiveProject(nextProject);
          setProject(selected);
          setActiveTab("workspace");
          setExtracted(null);
          setExcelRecord(null);
          setLookupWarnings([]);
          setUploadNotices([]);
          setPoSearch("");
          window.scrollTo(0, 0);
          const target = `/?project=${selected}`;
          if (`${window.location.pathname}${window.location.search}` !== target) {
            window.history.pushState({}, "", target);
          }
        }}
        onSwitchTab={(tab) => {
          setActiveTab(tab);
          window.scrollTo(0, 0);
          const target = `${tab === "admin" ? "/admin" : "/"}?project=${project}`;
          if (`${window.location.pathname}${window.location.search}` !== target) {
            window.history.pushState({}, "", target);
          }
          if (tab === "tracker") loadExcelRecords();
        }}
      />
      <div className="app-main">

      {project === "tjx" ? (
        <main className="upload-view">
          <p className="page-kicker">{PROJECTS.tjx.label}</p>
          <h2 className="page-title">Invoice - TJX</h2>
          <p className="page-lead">TJX does not have a menu yet.</p>
        </main>
      ) : activeTab === "admin" ? (
        <AdminPage key={project} onDeleted={loadExcelRecords} project={project} />
      ) : activeTab === "library" ? (
        <CategoryLibraryTab key={project} project={project} />
      ) : activeTab === "upload" ? (
        <main className="upload-view">
          <p className="page-kicker">Team leader · {PROJECTS[project].label}</p>
          <h2 className="page-title">Upload task</h2>
          <p className="page-lead">
            Upload the {project === "tjx" ? "TJX" : "Corrigo"} invoice PDFs here. You can open the invoices from Open an invoice.
          </p>
          <UploadTask
            key={project}
            onUploadPdf={handleUploadPdf}
            onUploadExcel={handleUploadExcel}
            onBeginUpload={() => setUploadNotices([])}
            onUploadFinished={() => setUploadProgress(null)}
            uploadNotices={uploadNotices}
            uploadProgress={uploadProgress}
          />
        </main>
      ) : activeTab === "workspace" ? (
        <main className="workspace">
          <p className="page-kicker">Agent · {PROJECTS[project].label}</p>
          <h2 className="page-title">Open an invoice</h2>
          <p className="page-lead">
            {project === "tjx"
              ? "Search by invoice number or PO. The invoice below stays in the ServiceChannel layout."
              : "Search by invoice number or PO. The invoice below stays in the usual invoice layout."}
          </p>
          <LookupBar
            poSearch={poSearch}
            onPoSearchChange={setPoSearch}
            onLookupPO={handleLookupPO}
            selectedPdfId={extracted?.pdf_id}
            showPdf={showPdf}
            onTogglePdf={() => setShowPdf((v) => !v)}
            lookupWarnings={lookupWarnings}
            lookupLoading={lookupLoading}
            project={project}
          />

          {extracted && !lookupLoading && (
            <section className={`split-grid ${showPdf ? "" : "pdf-hidden"}`}>
              {showPdf && (
                <PdfViewerPane
                  extracted={extracted}
                  currentPage={currentPage}
                  onPageChange={setCurrentPage}
                  activeBboxField={activeBboxField}
                />
              )}

              <div className="right-pane">
                {project === "tjx" ? (
                  <TjxInvoiceModal
                    extracted={extracted}
                    excelRecord={excelRecord}
                    poSearch={poSearch}
                  />
                ) : (
                  <CorrigoInvoiceModal
                    extracted={extracted}
                    excelRecord={excelRecord}
                    validation={validation}
                    poSearch={poSearch}
                    confirmations={confirmations}
                    submitResultMessage={submitResultMessage}
                    onConfirmWoChange={(value) =>
                      setConfirmations((prev) => ({ ...prev, confirm_wo_filename: value }))
                    }
                    onConfirmTaxChange={(value) =>
                      setConfirmations((prev) => ({ ...prev, confirm_tax_absent_or_zero: value }))
                    }
                    onFieldChange={handleFieldChange}
                    onToggleLowConf={handleToggleLowConf}
                    onFocusField={handleFocusField}
                  />
                )}
              </div>
            </section>
          )}
          {extracted && !lookupLoading && <div className="save-status" role="status">{saveState}</div>}
        </main>
      ) : (
        <ExcelTrackerTab
          records={quickRecords}
          onRefresh={loadExcelRecords}
          project={project}
        />
      )}
      </div>
    </div>
  );
}
