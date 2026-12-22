import React, { useEffect, useState } from "react";

const LINES = [
  "Finding the invoice...",
  "Reading the PDF...",
  "Laying out the invoice...",
];

export default function LookupLoader() {
  const [lineIndex, setLineIndex] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      setLineIndex((value) => (value + 1) % LINES.length);
    }, 1400);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="lookup-loader" role="status" aria-live="polite">
      <span className="lookup-loader-pulse" aria-hidden="true" />
      <div>
        <strong>Opening invoice</strong>
        <span>{LINES[lineIndex]}</span>
      </div>
    </div>
  );
}
