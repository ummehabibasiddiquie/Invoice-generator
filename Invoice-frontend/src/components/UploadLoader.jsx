import React, { useEffect, useState } from "react";

const PDF_LINES = [
  "Reading the invoice stack...",
  "Checking invoice numbers...",
  "Filing each PDF into the task...",
  "Keep this page open until it finishes.",
];

const EXCEL_LINES = [
  "Finishing the upload...",
  "Updating the invoices list...",
  "Keep this page open until it finishes.",
];

export default function UploadLoader({ progress }) {
  const isExcel = progress?.phase === "excel";
  const lines = isExcel ? EXCEL_LINES : PDF_LINES;
  const [lineIndex, setLineIndex] = useState(0);
  const total = Number(progress?.total || 0);
  const current = Math.min(Number(progress?.current || 0), total || 0);
  const percent = total ? Math.max(6, Math.round((current / total) * 100)) : 8;

  useEffect(() => {
    setLineIndex(0);
    const timer = setInterval(() => {
      setLineIndex((value) => (value + 1) % lines.length);
    }, 1800);
    return () => clearInterval(timer);
  }, [isExcel, lines.length]);

  return (
    <div className="upload-loader-overlay">
    <div className="upload-loader" role="status" aria-live="polite">
      <div className="upload-loader-stack" aria-hidden="true">
        <span className="upload-loader-sheet sheet-back" />
        <span className="upload-loader-sheet sheet-mid" />
        <span className="upload-loader-sheet sheet-front">
          <i />
          <i />
          <i />
        </span>
      </div>
      <div className="upload-loader-copy">
        <strong>Saving invoices</strong>
        <span className="upload-loader-line">{lines[lineIndex]}</span>
        <div className="upload-loader-meta">
          <span>
            {isExcel
              ? "Almost done"
              : `${current} of ${total} PDF${total === 1 ? "" : "s"}`}
          </span>
          {!isExcel && progress?.filename ? <em>{progress.filename}</em> : null}
        </div>
        <div className="upload-loader-track" aria-hidden="true">
          <span style={{ width: `${percent}%` }} />
        </div>
      </div>
    </div>
    </div>
  );
}
