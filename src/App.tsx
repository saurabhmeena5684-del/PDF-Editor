import { useRef, useState } from "react";
import ErrorBoundary from "./ErrorBoundary";
import PdfEditor from "./PdfEditor";
import "./App.css";

export default function App() {
  const [file, setFile] = useState<File | null>(null);
  const dragRef = useRef(false);

  return (
    <ErrorBoundary>
      <div className="app">
        {!file ? (
          <div
            className="dropzone"
            onDragOver={(e) => { e.preventDefault(); dragRef.current = true; e.currentTarget.classList.add("hot"); }}
            onDragLeave={(e) => { dragRef.current = false; e.currentTarget.classList.remove("hot"); }}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0];
              if (f && f.type === "application/pdf") setFile(f);
            }}
          >
            <div className="dz-logo">📄 PDF Editor Pro</div>
            <p>Edit text (OCR + native), draw, highlight, shapes, arrows — on any PDF.</p>
            <label className="dz-btn">
              Choose PDF
              <input type="file" accept="application/pdf" hidden
                onChange={(e) => { const f = e.target.files?.[0]; if (f) setFile(f); }} />
            </label>
            <span className="dz-hint">or drop a PDF here</span>
          </div>
        ) : (
          <PdfEditor key={file.name + file.size} file={file} onReset={() => setFile(null)} />
        )}
      </div>
    </ErrorBoundary>
  );
}