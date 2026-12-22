import React, { useState } from "react";

export default function UploadTask({
  onUploadPdf,
  onUploadExcel,
  onBeginUpload,
  uploadNotices,
  invoiceCount = 0,
}) {
  const [dragOver, setDragOver] = useState(false);
  const [selectedPdfFiles, setSelectedPdfFiles] = useState([]);
  const [selectedExcelFile, setSelectedExcelFile] = useState(null);
  const [fileSelectionWarning, setFileSelectionWarning] = useState("");
  const invoicesInTask = invoiceCount > 0;
  const canSave = selectedPdfFiles.length > 0 || (Boolean(selectedExcelFile) && invoicesInTask);

  const handleDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length) {
      const droppedFiles = Array.from(e.dataTransfer.files);
      const pdfFiles = droppedFiles.filter((file) => file.name.toLowerCase().endsWith(".pdf"));
      setSelectedPdfFiles(pdfFiles);
      setFileSelectionWarning(
        pdfFiles.length === droppedFiles.length ? "" : "Only PDF files can be added here."
      );
    }
  };

  const submitSelectedFiles = async () => {
    const hasPdfs = selectedPdfFiles.length > 0;
    const hasExcel = Boolean(selectedExcelFile);
    if (!hasPdfs && !hasExcel) {
      setFileSelectionWarning("Select the invoice PDFs first.");
      return;
    }
    if (!hasPdfs && hasExcel && !invoicesInTask) {
      setFileSelectionWarning("Select the invoice PDFs first. The spreadsheet is only used with PDFs.");
      return;
    }
    onBeginUpload?.();
    let loadedCount = invoicesInTask ? invoiceCount : 0;
    if (hasPdfs) {
      const pdfResult = await onUploadPdf(selectedPdfFiles);
      loadedCount = pdfResult?.loadedCount || 0;
      setSelectedPdfFiles([]);
    }
    setFileSelectionWarning("");
    if (hasExcel && loadedCount) {
      await onUploadExcel(selectedExcelFile);
    }
    setSelectedExcelFile(null);
  };

  return (
    <section className="shell-card">
      <div className="shell-step">
        <h3>Upload the task</h3>
        <p>Save the invoice PDFs first. Add the spreadsheet only when it is needed.</p>
        <div className="shell-files">
          <label
            className={`shell-file ${dragOver ? "dragover" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
          >
            <input
              type="file"
              accept=".pdf,application/pdf"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files?.length) {
                  setSelectedPdfFiles(Array.from(e.target.files));
                  setFileSelectionWarning("");
                }
                e.target.value = "";
              }}
            />
            <strong>Invoice PDFs</strong>
            <span>
              {selectedPdfFiles.length
                ? `${selectedPdfFiles.length} selected`
                : "Drop PDFs here or click to choose"}
            </span>
          </label>
          <label className="shell-file">
            <input
              type="file"
              accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              hidden
              onChange={(e) => {
                if (e.target.files?.[0]) {
                  setSelectedExcelFile(e.target.files[0]);
                  setFileSelectionWarning("");
                }
                e.target.value = "";
              }}
            />
            <strong>Spreadsheet</strong>
            <span>
              {selectedExcelFile
                ? selectedExcelFile.name
                : invoicesInTask
                  ? "Optional. CSV or Excel"
                  : "CSV or Excel, after the PDFs"}
            </span>
          </label>
        </div>
        <div className="shell-actions">
          <button
            type="button"
            className="shell-btn"
            disabled={!canSave}
            onClick={submitSelectedFiles}
          >
            Save upload
          </button>
        </div>
      </div>

      {fileSelectionWarning && (
        <div className="upload-notice warn" role="alert">
          <strong>Files needed</strong>
          <span>{fileSelectionWarning}</span>
        </div>
      )}
      {(uploadNotices || []).map((notice, index) => (
        <div
          key={`${notice.title}-${index}`}
          className={`upload-notice ${notice.tone || "info"}`}
          role={notice.tone === "warn" ? "alert" : "status"}
        >
          <strong>{notice.title}</strong>
          <span>{notice.message}</span>
        </div>
      ))}
    </section>
  );
}
