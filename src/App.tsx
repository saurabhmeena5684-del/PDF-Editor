import { useState } from 'react';
import PdfEditor from './PdfEditor';
import './App.css';

function App() {
  const [file, setFile] = useState<File | null>(null);

  return (
    <div className="app-container">
      {!file ? (
        <div className="upload-section">
          <h1>📄 PDF Editor V1</h1>
          <p style={{ marginBottom: 20, color: '#aaa' }}>
            Upload a PDF to start editing text, drawing, and highlighting
          </p>
          <label htmlFor="file-upload" className="upload-btn">
            📁 Choose PDF File
          </label>
          <input
            id="file-upload"
            type="file"
            accept=".pdf"
            onChange={(e) => {
              const selectedFile = e.target.files?.[0];
              if (selectedFile) setFile(selectedFile);
            }}
          />
        </div>
      ) : (
        <PdfEditor file={file} onReset={() => setFile(null)} />
      )}
    </div>
  );
}

export default App;