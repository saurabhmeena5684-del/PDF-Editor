import { useEffect, useRef, useState, useCallback } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';

// Setup PDF.js worker
pdfjsLib.GlobalWorkerOptions.workerSrc = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${pdfjsLib.version}/pdf.worker.min.mjs`;

interface Props {
  file: File;
  onReset: () => void;
}

interface TextItem {
  id: string;
  str: string;
  pdfX: number;
  pdfY: number;
  pdfFontSize: number;
  viewportX: number;
  viewportY: number;
  viewportFontSize: number;
  width: number;
  height: number;
  fontName: string;
  color: string;
  pageIndex: number;
}

interface TextEdit {
  itemId: string;
  pageIndex: number;
  originalText: string;
  newText: string;
  pdfX: number;
  pdfY: number;
  pdfFontSize: number;
  viewportX: number;
  viewportY: number;
  viewportFontSize: number;
  width: number;
  fontName: string;
  color: string;
}

interface Stroke {
  points: { x: number; y: number }[];
  color: string;
  width: number;
  opacity: number;
  pageIndex: number;
  type: 'draw' | 'highlight';
}

type Tool = 'select' | 'pan' | 'text' | 'draw' | 'highlight' | 'shape';

// ====== Font Mapper ======
const mapPdfFontToWeb = (fontName: string): string => {
  const clean = fontName.replace(/^[A-Z]{6}\+/, '').toLowerCase();
  if (clean.includes('times')) return 'Times New Roman';
  if (clean.includes('arial') || clean.includes('helvetic')) return 'Arial';
  if (clean.includes('courier')) return 'Courier New';
  if (clean.includes('georgia')) return 'Georgia';
  if (clean.includes('calibri')) return 'Calibri';
  if (clean.includes('verdana')) return 'Verdana';
  if (clean.includes('tahoma')) return 'Tahoma';
  return 'Times New Roman';
};

const getStandardFont = (fontName: string, pdfDoc: PDFDocument) => {
  const clean = fontName.toLowerCase();
  if (clean.includes('arial') || clean.includes('helvetic')) {
    return pdfDoc.embedFont(StandardFonts.Helvetica);
  }
  if (clean.includes('courier')) {
    return pdfDoc.embedFont(StandardFonts.Courier);
  }
  return pdfDoc.embedFont(StandardFonts.TimesRoman);
};

const hexToRgb = (hex: string) => {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return result
    ? rgb(parseInt(result[1], 16) / 255, parseInt(result[2], 16) / 255, parseInt(result[3], 16) / 255)
    : rgb(0, 0, 0);
};

export default function PdfEditor({ file, onReset }: Props) {
  // === Refs ===
  const pdfCanvasRef = useRef<HTMLCanvasElement>(null);
  const editCanvasRef = useRef<HTMLCanvasElement>(null);
  const drawCanvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);

  // === State ===
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [scale, setScale] = useState(1.5);
  const [textItems, setTextItems] = useState<TextItem[]>([]);
  const [textEdits, setTextEdits] = useState<TextEdit[]>([]);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [activeTool, setActiveTool] = useState<Tool>('select');
  const [editingText, setEditingText] = useState<TextItem | null>(null);
  const [editValue, setEditValue] = useState('');
  const [isPanning, setIsPanning] = useState(false);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const [panStart, setPanStart] = useState({ x: 0, y: 0 });
  const [isDrawing, setIsDrawing] = useState(false);
  const [currentStroke, setCurrentStroke] = useState<Stroke | null>(null);
  const [originalPdfBytes, setOriginalPdfBytes] = useState<Uint8Array | null>(null);
  const [loading, setLoading] = useState(false);
  const [highlightColor, setHighlightColor] = useState('#ffff00');
  const [drawColor, setDrawColor] = useState('#ff0000');
  const [drawWidth, setDrawWidth] = useState(2);

  const textSpansRef = useRef<Record<string, HTMLSpanElement>>({});

  // === Load PDF ===
  useEffect(() => {
    const loadPdf = async () => {
      try {
        setLoading(true);
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        setOriginalPdfBytes(bytes);

        const pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
        setPdfDoc(pdf);
        setTotalPages(pdf.numPages);
        setCurrentPage(1);
      } catch (err) {
        console.error('PDF load error:', err);
        alert('Failed to load PDF');
      } finally {
        setLoading(false);
      }
    };
    loadPdf();
  }, [file]);

  // === Render Page ===
  const renderPage = useCallback(async () => {
    if (!pdfDoc || !pdfCanvasRef.current) return;

    const page = await pdfDoc.getPage(currentPage);
    const viewport = page.getViewport({ scale });

    // Setup canvases
    const pdfCanvas = pdfCanvasRef.current;
    const editCanvas = editCanvasRef.current;
    const drawCanvas = drawCanvasRef.current;
    const textLayer = textLayerRef.current;

    if (!editCanvas || !drawCanvas || !textLayer) return;

    pdfCanvas.width = viewport.width;
    pdfCanvas.height = viewport.height;
    editCanvas.width = viewport.width;
    editCanvas.height = viewport.height;
    drawCanvas.width = viewport.width;
    drawCanvas.height = viewport.height;

    textLayer.style.width = `${viewport.width}px`;
    textLayer.style.height = `${viewport.height}px`;

    // Render PDF
    const ctx = pdfCanvas.getContext('2d');
    if (!ctx) return;

    await (page as any).render({
      canvas: pdfCanvas,
      canvasContext: ctx,
      viewport,
    }).promise;

    // Extract text items
    const textContent = await page.getTextContent();
    const items: TextItem[] = [];
    textSpansRef.current = {};
    textLayer.innerHTML = '';

    for (let i = 0; i < textContent.items.length; i++) {
      const item = textContent.items[i];
      if (!item.str || item.str.trim() === '') continue;

      const pdfX = (item as any).transform[4];
      const pdfY = (item as any).transform[5];
      const pdfFontSize = Math.sqrt(
        (item as any).transform[0] ** 2 + (item as any).transform[1] ** 2
      );

      const [viewportX, viewportY] = viewport.convertToViewportPoint(pdfX, pdfY);
      const viewportFontSize = pdfFontSize * viewport.scale;
      const width = (item.width || 0) * viewport.scale;

      const textItem: TextItem = {
        id: `${currentPage}-${i}`,
        str: item.str,
        pdfX,
        pdfY,
        pdfFontSize,
        viewportX,
        viewportY,
        viewportFontSize,
        width,
        height: (item.height || pdfFontSize) * viewport.scale,
        fontName: item.fontName || 'TimesNewRoman',
        color: '#000000',
        pageIndex: currentPage - 1,
      };
      items.push(textItem);

      // Create clickable span
      const span = document.createElement('span');
      span.style.left = `${viewportX}px`;
      span.style.top = `${viewportY - viewportFontSize}px`;
      span.style.fontSize = `${viewportFontSize}px`;
      span.style.fontFamily = `"${mapPdfFontToWeb(item.fontName)}", serif`;
      span.style.width = `${width}px`;
      span.textContent = item.str;
      span.addEventListener('click', () => handleTextClick(textItem));
      textLayer.appendChild(span);
      textSpansRef.current[textItem.id] = span;
    }

    setTextItems(items);
    redrawEdits();
    redrawStrokes();
  }, [pdfDoc, currentPage, scale, textEdits, strokes]);

  useEffect(() => {
    if (pdfDoc) renderPage();
  }, [pdfDoc, currentPage, scale, renderPage]);

  // === Update tool interactions ===
  useEffect(() => {
    Object.values(textSpansRef.current).forEach((span) => {
      span.style.pointerEvents = activeTool === 'select' ? 'auto' : 'none';
    });
  }, [activeTool]);

  // === Text Edit Handlers ===
  const handleTextClick = (item: TextItem) => {
    if (activeTool !== 'select') return;
    setEditingText(item);
    setEditValue(item.str);
  };

  const confirmEdit = () => {
    if (!editingText || editValue === editingText.str) {
      cancelEdit();
      return;
    }

    const edit: TextEdit = {
      itemId: editingText.id,
      pageIndex: editingText.pageIndex,
      originalText: editingText.str,
      newText: editValue,
      pdfX: editingText.pdfX,
      pdfY: editingText.pdfY,
      pdfFontSize: editingText.pdfFontSize,
      viewportX: editingText.viewportX,
      viewportY: editingText.viewportY,
      viewportFontSize: editingText.viewportFontSize,
      width: editingText.width,
      fontName: editingText.fontName,
      color: editingText.color,
    };

    setTextEdits((prev) => [...prev, edit]);

    // Hide original span
    const span = textSpansRef.current[editingText.id];
    if (span) span.style.display = 'none';

    setEditingText(null);
    setEditValue('');

    // Small delay then redraw
    setTimeout(() => redrawEdits(), 10);
  };

  const cancelEdit = () => {
    setEditingText(null);
    setEditValue('');
  };

  // === Redraw edits on edit canvas ===
  const redrawEdits = () => {
    const canvas = editCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const pageEdits = textEdits.filter((e) => e.pageIndex === currentPage - 1);
    for (const edit of pageEdits) {
      // White rectangle to cover old text
      ctx.fillStyle = 'white';
      ctx.fillRect(
        edit.viewportX - 2,
        edit.viewportY - edit.viewportFontSize - 2,
        edit.width + 10,
        edit.viewportFontSize + 4
      );

      // Draw new text
      ctx.fillStyle = edit.color;
      ctx.font = `${edit.viewportFontSize}px "${mapPdfFontToWeb(edit.fontName)}", serif`;
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(edit.newText, edit.viewportX, edit.viewportY);
    }
  };

  useEffect(() => {
    redrawEdits();
  }, [textEdits, currentPage]);

  // === Drawing Handlers ===
  const getCanvasPos = (e: React.MouseEvent) => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (canvas.width / rect.width),
      y: (e.clientY - rect.top) * (canvas.height / rect.height),
    };
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (activeTool === 'pan') {
      setIsPanning(true);
      setPanStart({ x: e.clientX - panOffset.x, y: e.clientY - panOffset.y });
      return;
    }

    if (activeTool === 'draw' || activeTool === 'highlight') {
      setIsDrawing(true);
      const pos = getCanvasPos(e);
      const newStroke: Stroke = {
        points: [pos],
        color: activeTool === 'draw' ? drawColor : highlightColor,
        width: activeTool === 'draw' ? drawWidth : 20,
        opacity: activeTool === 'draw' ? 1 : 0.3,
        pageIndex: currentPage - 1,
        type: activeTool,
      };
      setCurrentStroke(newStroke);
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (isPanning) {
      setPanOffset({
        x: e.clientX - panStart.x,
        y: e.clientY - panStart.y,
      });
      return;
    }

    if (isDrawing && currentStroke) {
      const pos = getCanvasPos(e);
      setCurrentStroke({
        ...currentStroke,
        points: [...currentStroke.points, pos],
      });
    }
  };

  const handleMouseUp = () => {
    if (isPanning) {
      setIsPanning(false);
      return;
    }
    if (isDrawing && currentStroke) {
      setStrokes((prev) => [...prev, currentStroke]);
      setCurrentStroke(null);
      setIsDrawing(false);
    }
  };

  const redrawStrokes = () => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const pageStrokes = strokes.filter((s) => s.pageIndex === currentPage - 1);
    for (const stroke of pageStrokes) {
      drawStroke(ctx, stroke);
    }
    if (currentStroke && currentStroke.pageIndex === currentPage - 1) {
      drawStroke(ctx, currentStroke);
    }
  };

  const drawStroke = (ctx: CanvasRenderingContext2D, stroke: Stroke) => {
    if (stroke.points.length < 2) return;
    ctx.globalAlpha = stroke.opacity;
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.beginPath();
    ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
    for (let i = 1; i < stroke.points.length; i++) {
      ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
    }
    if (stroke.type === 'highlight') {
      ctx.stroke();
    } else {
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  };

  useEffect(() => {
    redrawStrokes();
  }, [strokes, currentStroke, currentPage]);

  // === Zoom ===
  const zoomIn = () => setScale((s) => Math.min(s + 0.25, 4));
  const zoomOut = () => setScale((s) => Math.max(s - 0.25, 0.5));

  // === Page Navigation ===
  const nextPage = () => {
    if (currentPage < totalPages) setCurrentPage((p) => p + 1);
  };
  const prevPage = () => {
    if (currentPage > 1) setCurrentPage((p) => p - 1);
  };

  // === Save PDF ===
  const handleSave = async () => {
    if (!originalPdfBytes) return;
    try {
      setLoading(true);
      const pdfDocLib = await PDFDocument.load(originalPdfBytes);
      const pages = pdfDocLib.getPages();

      // Embed fonts once
      const fontCache: Record<string, any> = {};
      const getFont = async (fontName: string) => {
        if (!fontCache[fontName]) {
          fontCache[fontName] = await getStandardFont(fontName, pdfDocLib);
        }
        return fontCache[fontName];
      };

      // Apply text edits
      for (const edit of textEdits) {
        const page = pages[edit.pageIndex];
        if (!page) continue;

        const font = await getFont(edit.fontName);

        // Draw white rectangle over old text
        page.drawRectangle({
          x: edit.pdfX,
          y: edit.pdfY - edit.pdfFontSize * 0.2,
          width: edit.pdfFontSize * edit.originalText.length * 0.6 + 2,
          height: edit.pdfFontSize * 1.3,
          color: rgb(1, 1, 1),
        });

        // Draw new text
        page.drawText(edit.newText, {
          x: edit.pdfX,
          y: edit.pdfY,
          size: edit.pdfFontSize,
          font,
          color: hexToRgb(edit.color),
        });
      }

      // Apply strokes (draw & highlight)
      for (const stroke of strokes) {
        const page = pages[stroke.pageIndex];
        if (!page) continue;

        const { height } = page.getSize();
        // Convert viewport coordinates back to PDF coordinates
        const pdfXs = stroke.points.map((p) => p.x / scale);
        const pdfYs = stroke.points.map((p) => height - p.y / scale);

        for (let i = 1; i < stroke.points.length; i++) {
          page.drawLine({
            start: { x: pdfXs[i - 1], y: pdfYs[i - 1] },
            end: { x: pdfXs[i], y: pdfYs[i] },
            thickness: stroke.width / scale,
            color: hexToRgb(stroke.color),
            opacity: stroke.opacity,
          });
        }
      }

      const modifiedBytes = await pdfDocLib.save();
      const blob = new Blob([modifiedBytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `edited_${file.name}`;
      a.click();
      URL.revokeObjectURL(url);

      alert('✅ PDF saved successfully!');
    } catch (err) {
      console.error('Save error:', err);
      alert('Failed to save PDF: ' + (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  // === Cursor style based on tool ===
  const getCursor = () => {
    switch (activeTool) {
      case 'pan':
        return isPanning ? 'grabbing' : 'grab';
      case 'draw':
      case 'highlight':
        return 'crosshair';
      case 'select':
        return 'default';
      default:
        return 'default';
    }
  };

  return (
    <>
      {loading && (
        <div className="loading-overlay">
          <div className="spinner" />
          Processing...
        </div>
      )}

      {/* Toolbar */}
      <div className="toolbar">
        <div className="toolbar-group">
          <button
            className={`tool-btn ${activeTool === 'select' ? 'active' : ''}`}
            onClick={() => setActiveTool('select')}
            title="Select & Edit Text"
          >
            ↖ Select
          </button>
          <button
            className={`tool-btn ${activeTool === 'pan' ? 'active' : ''}`}
            onClick={() => setActiveTool('pan')}
            title="Pan / Move"
          >
            ✋ Pan
          </button>
        </div>

        <div className="toolbar-group">
          <button
            className={`tool-btn ${activeTool === 'draw' ? 'active' : ''}`}
            onClick={() => setActiveTool('draw')}
            title="Freehand Draw"
          >
            ✏️ Draw
          </button>
          <button
            className={`tool-btn ${activeTool === 'highlight' ? 'active' : ''}`}
            onClick={() => setActiveTool('highlight')}
            title="Highlight"
          >
            🖍 Highlight
          </button>
          {activeTool === 'draw' && (
            <input
              type="color"
              value={drawColor}
              onChange={(e) => setDrawColor(e.target.value)}
              style={{ width: 32, height: 32, cursor: 'pointer' }}
            />
          )}
          {activeTool === 'highlight' && (
            <>
              <input
                type="color"
                value={highlightColor}
                onChange={(e) => setHighlightColor(e.target.value)}
                style={{ width: 32, height: 32, cursor: 'pointer' }}
              />
            </>
          )}
        </div>

        <div className="toolbar-group">
          <button className="tool-btn" onClick={zoomOut}>➖</button>
          <span className="zoom-display">{Math.round(scale * 100)}%</span>
          <button className="tool-btn" onClick={zoomIn}>➕</button>
        </div>

        <div className="toolbar-group">
          <button className="tool-btn" onClick={prevPage} disabled={currentPage === 1}>
            ◀
          </button>
          <span className="page-info">
            {currentPage} / {totalPages}
          </span>
          <button
            className="tool-btn"
            onClick={nextPage}
            disabled={currentPage === totalPages}
          >
            ▶
          </button>
        </div>

        <div className="toolbar-group" style={{ marginLeft: 'auto' }}>
          <button className="tool-btn primary" onClick={handleSave}>
            💾 Save PDF
          </button>
          <button className="tool-btn" onClick={onReset}>
            🔄 New File
          </button>
        </div>
      </div>

      {/* Editor */}
      <div className="editor-container">
        <div
          ref={wrapperRef}
          className="pdf-wrapper"
          style={{
            transform: `translate(${panOffset.x}px, ${panOffset.y}px)`,
            cursor: getCursor(),
          }}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
        >
          <canvas ref={pdfCanvasRef} className="pdf-canvas" />
          <canvas ref={editCanvasRef} className="edit-canvas" />
          <div ref={textLayerRef} className="text-layer" />
          <canvas
            ref={drawCanvasRef}
            className="draw-canvas"
            style={{
              pointerEvents:
                activeTool === 'draw' || activeTool === 'highlight' || activeTool === 'pan'
                  ? 'auto'
                  : 'none',
            }}
          />

          {/* Text Edit Input */}
          {editingText && (
            <input
              className="text-edit-input"
              type="text"
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') confirmEdit();
                if (e.key === 'Escape') cancelEdit();
              }}
              onBlur={confirmEdit}
              autoFocus
              style={{
                left: editingText.viewportX - 2,
                top: editingText.viewportY - editingText.viewportFontSize - 2,
                fontSize: editingText.viewportFontSize,
                fontFamily: `"${mapPdfFontToWeb(editingText.fontName)}", serif`,
                color: editingText.color,
                width: Math.max(editingText.width + 30, 80),
                height: editingText.viewportFontSize + 8,
              }}
            />
          )}
        </div>
      </div>

      {/* Properties Panel */}
      <div className={`properties-panel ${editingText ? 'visible' : ''}`}>
        <h3>Text Properties</h3>
        <div className="prop-row">
          <label>Font</label>
          <input
            type="text"
            value={editingText ? mapPdfFontToWeb(editingText.fontName) : 'Times New Roman'}
            readOnly
          />
        </div>
        <div className="prop-row">
          <label>Style</label>
          <input type="text" value="Regular" readOnly />
        </div>
        <div className="prop-row">
          <label>Size (px)</label>
          <input
            type="number"
            value={editingText ? Math.round(editingText.viewportFontSize) : 12}
            readOnly
          />
        </div>
        <div className="prop-row">
          <label>Original Text</label>
          <input type="text" value={editingText?.str || ''} readOnly />
        </div>
        <div className="prop-row">
          <label>New Text</label>
          <input
            type="text"
            value={editValue}
            onChange={(e) => setEditValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') confirmEdit();
            }}
            placeholder="Edit here..."
          />
        </div>
      </div>
    </>
  );
}