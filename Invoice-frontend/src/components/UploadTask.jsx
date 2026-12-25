import React, { useState } from "react";
import UploadLoader from "./UploadLoader";

export default function UploadTask({
  onUploadPdf,
  onUploadExcel,
  onBeginUpload,
  onUploadFinished,
  uploadNotices,
  uploadProgress,
  project = "corrigo",
}) {
  const needsSpreadsheet = project !== "tjx";
  const [dragOver, setDragOver] = useState(false);
  const [selectedPdfFiles, setSelectedPdfFiles] = useState([]);
  const [selectedExcelFile, setSelectedExcelFile] = useState(null);
  const [fileSelectionWarning, setFileSelectionWarning] = useState("");
  const uploading = Boolean(uploadProgress);
  const canSave = !uploading;

  const handleDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length) {
      const droppedFiles = Array.from(e.dataTransfer.files);
      const pdfFiles = droppedFiles.filter((file) => file.name.toLowerCase().endsWith(".pdf"));
      const excelFile = droppedFiles.find((file) => /\.(csv|xlsx)$/i.test(file.name));
      if (pdfFiles.length) setSelectedPdfFiles(pdfFiles);
      if (needsSpreadsheet && excelFile) setSelectedExcelFile(excelFile);
      setFileSelectionWarning(
        pdfFiles.length || excelFile
          ? ""
          : needsSpreadsheet
            ? "Add the invoice PDFs and the spreadsheet."
            : "Invoice PDFs are not added."
      );
    }
  };

  const submitSelectedFiles = async () => {
    const hasPdfs = selectedPdfFiles.length > 0;
    const hasExcel = Boolean(selectedExcelFile);
    if (!hasPdfs && needsSpreadsheet && !hasExcel) {
      setFileSelectionWarning("Add the invoice PDFs and the spreadsheet.");
      return;
    }
    if (!hasPdfs) {
      setFileSelectionWarning("Invoice PDFs are not added.");
      return;
    }
    if (needsSpreadsheet && !hasExcel) {
      setFileSelectionWarning("Spreadsheet is not added.");
      return;
    }
    onBeginUpload?.();
    try {
      const pdfResult = await onUploadPdf(selectedPdfFiles);
      const loadedCount = pdfResult?.loadedCount || 0;
      setSelectedPdfFiles([]);
      setFileSelectionWarning("");
      if (loadedCount && needsSpreadsheet) {
        await onUploadExcel(selectedExcelFile);
      }
      setSelectedExcelFile(null);
    } finally {
      onUploadFinished?.();
    }
  };

  return (
    <section className="shell-card">
      <div className="shell-step">
        <h3>Upload the task</h3>
        <div className="shell-files">
          <label
            className={`shell-file ${dragOver ? "dragover" : ""} ${uploading ? "disabled" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              if (!uploading) setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              if (uploading) {
                e.preventDefault();
                return;
              }
              handleDrop(e);
            }}
          >
            <input
              type="file"
              accept=".pdf,application/pdf"
              multiple
              hidden
              disabled={uploading}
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
          {needsSpreadsheet && (
            <label className={`shell-file ${uploading ? "disabled" : ""}`}>
              <input
                type="file"
                accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                hidden
                disabled={uploading}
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
                {selectedExcelFile ? selectedExcelFile.name : "CSV or Excel"}
              </span>
            </label>
          )}
        </div>
        <div className="shell-actions">
          <button
            type="button"
            className="shell-btn"
            disabled={!canSave}
            onClick={submitSelectedFiles}
          >
            {uploading ? "Saving..." : "Save upload"}
          </button>
        </div>
      </div>

      {fileSelectionWarning && (
        <div className="upload-notice warn" role="alert">
          <strong>Files needed</strong>
          <span>{fileSelectionWarning}</span>
        </div>
      )}
      {uploading ? <UploadLoader progress={uploadProgress} /> : null}
      {!uploading && (uploadNotices || []).map((notice, index) => (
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
