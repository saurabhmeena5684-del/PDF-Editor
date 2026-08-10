import { useCallback, useEffect, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import Tesseract from "tesseract.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url
).toString();

/* ================= TYPES ================= */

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
  pdfWidth: number;
  viewportX: number;
  viewportY: number;
  viewportFontSize: number;
  width: number;
  fontName: string;
  color: string;
  pageIndex: number;
  isOcr?: boolean;
}

interface OcrWord { text: string; x: number; yTop: number; w: number; h: number; }

interface TextEdit {
  itemId: string;
  pageIndex: number;
  originalText: string;
  newText: string;
  pdfX: number;
  pdfY: number;
  pdfFontSize: number;
  pdfWidth: number;
  fontName: string;
  color: string;
}

interface Stroke {
  points: { x: number; y: number }[];
  color: string;
  width: number;
  opacity: number;
  pageIndex: number;
}

interface Shape { x: number; y: number; w: number; h: number; color: string; pageIndex: number; }

interface DocState { edits: TextEdit[]; strokes: Stroke[]; shapes: Shape[]; }

type Tool = "select" | "pan" | "draw" | "highlight" | "shape";

/* ================= HELPERS ================= */

const mapPdfFontToWeb = (fontName: string): string => {
  const clean = fontName.replace(/^[A-Z]{6}\+/, "").toLowerCase();
  if (clean.includes("times")) return "Times New Roman";
  if (clean.includes("arial") || clean.includes("helvetic")) return "Arial";
  if (clean.includes("courier")) return "Courier New";
  if (clean.includes("georgia")) return "Georgia";
  if (clean.includes("calibri")) return "Calibri";
  if (clean.includes("verdana")) return "Verdana";
  if (clean.includes("tahoma")) return "Tahoma";
  if (clean.includes("cambria")) return "Cambria";
  if (clean.includes("garamond")) return "Garamond";
  if (clean.includes("palatino")) return "Palatino Linotype";
  return "Times New Roman";
};

const hexToRgb = (hex: string) => {
  const r = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return r
    ? rgb(parseInt(r[1], 16) / 255, parseInt(r[2], 16) / 255, parseInt(r[3], 16) / 255)
    : rgb(0, 0, 0);
};

const getDpr = () => Math.max(1, window.devicePixelRatio || 1);

const extractOcrWords = (data: any) => {
  const out: { text: string; x0: number; y0: number; x1: number; y1: number; conf: number }[] = [];
  const push = (w: any) => {
    if (w && w.bbox && typeof w.text === "string" && w.text.trim()) {
      out.push({
        text: w.text.trim(),
        x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1,
        conf: typeof w.confidence === "number" ? w.confidence : 90,
      });
    }
  };
  if (Array.isArray(data.blocks) && data.blocks.length) {
    data.blocks.forEach((b: any) =>
      (b.paragraphs || []).forEach((p: any) => (p.lines || []).forEach((l: any) => (l.words || []).forEach(push)))
    );
    if (out.length === 0) {
      data.blocks.forEach((b: any) => (b.lines || []).forEach((l: any) => (l.words || []).forEach(push)));
    }
  }
  if (out.length === 0 && Array.isArray(data.words) && data.words.length) data.words.forEach(push);
  if (out.length === 0 && typeof data.hocr === "string" && data.hocr.length) {
    try {
      const doc = new DOMParser().parseFromString(data.hocr, "text/html");
      doc.querySelectorAll(".ocr_word").forEach((el) => {
        const title = el.getAttribute("title") || "";
        const m = /bbox\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/.exec(title);
        const txt = (el.textContent || "").trim();
        if (m && txt) out.push({ text: txt, x0: +m[1], y0: +m[2], x1: +m[3], y1: +m[4], conf: 90 });
      });
    } catch (e) {
      console.warn("hOCR parse failed", e);
    }
  }
  return out;
};

/* ================= COMPONENT ================= */

export default function PdfEditor({ file, onReset }: Props) {
  const pdfCanvasRef = useRef<HTMLCanvasElement>(null);
  const editCanvasRef = useRef<HTMLCanvasElement>(null);
  const drawCanvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);

  const renderTaskRef = useRef<any>(null);
  const ocrWorkerRef = useRef<any>(null);
  const ocrCacheRef = useRef<Record<number, OcrWord[]>>({});
  const textSpansRef = useRef<Record<string, HTMLSpanElement>>({});
  const textItemsRef = useRef<TextItem[]>([]);
  const docRef = useRef<DocState>({ edits: [], strokes: [], shapes: [] });
  const activeToolRef = useRef<Tool>("select");

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [scale, setScale] = useState(1.5);
  const [activeTool, setActiveTool] = useState<Tool>("select");
  const [editingText, setEditingText] = useState<TextItem | null>(null);
  const [editValue, setEditValue] = useState("");
  const [hoverItem, setHoverItem] = useState<TextItem | null>(null);

  /* ===== UNDO / REDO ===== */
  const [doc, setDoc] = useState<DocState>({ edits: [], strokes: [], shapes: [] });
  const [hist, setHist] = useState<DocState[]>([{ edits: [], strokes: [], shapes: [] }]);
  const [hi, setHi] = useState(0);

  const [currentStroke, setCurrentStroke] = useState<Stroke | null>(null);
  const [currentShape, setCurrentShape] = useState<Shape | null>(null);
  const [shapeStart, setShapeStart] = useState<{ x: number; y: number } | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const [panStart, setPanStart] = useState({ x: 0, y: 0 });
  const [isDrawing, setIsDrawing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [ocrCount, setOcrCount] = useState(0);
  const [ocrError, setOcrError] = useState("");
  const [drawColor, setDrawColor] = useState("#ff0000");
  const [highlightColor, setHighlightColor] = useState("#ffff00");
  const [shapeColor, setShapeColor] = useState("#0000ff");

  useEffect(() => { docRef.current = doc; }, [doc]);
  useEffect(() => {
    activeToolRef.current = activeTool;
    if (activeTool !== "select") setHoverItem(null);
  }, [activeTool]);

  const commit = (next: DocState) => {
    setDoc(next);
    setHist((h) => [...h.slice(0, hi + 1), next]);
    setHi(hi + 1);
  };
  const undo = useCallback(() => {
    if (hi <= 0) return;
    const ni = hi - 1;
    setHi(ni);
    setDoc(hist[ni]);
  }, [hi, hist]);
  const redo = useCallback(() => {
    if (hi >= hist.length - 1) return;
    const ni = hi + 1;
    setHi(ni);
    setDoc(hist[ni]);
  }, [hi, hist]);

  /* ===== KEYBOARD SHORTCUTS (Undo/Redo + ESC) ===== */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;

      /* ESC — input band karo / selection clear karo */
      if (e.key === "Escape") {
        if (editingText) {
          setEditingText(null);
          setEditValue("");
        } else if (tag !== "INPUT") {
          setHoverItem(null);
        }
        return;
      }

      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); }
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))) { e.preventDefault(); redo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, editingText]);

  /* ===== span visibility sync ===== */
  useEffect(() => {
    const editedIds = new Set(doc.edits.map((e) => e.itemId));
    Object.entries(textSpansRef.current).forEach(([id, span]) => {
      span.style.display = editedIds.has(id) ? "none" : "";
    });
  }, [doc]);

  /* ============ LOAD PDF ============ */
  useEffect(() => {
    let cancelled = false;
    const loadPdf = async () => {
      try {
        setLoading(true);
        setStatusMsg("Loading PDF...");
        const buffer = await file.arrayBuffer();
        const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buffer) }).promise;
        if (cancelled) return;
        setPdfDoc(pdf);
        setTotalPages(pdf.numPages);
        setCurrentPage(1);
      } catch (err) {
        console.error("PDF load error:", err);
        alert("Failed to load PDF");
      } finally {
        if (!cancelled) { setLoading(false); setStatusMsg(""); }
      }
    };
    loadPdf();
    return () => { cancelled = true; };
  }, [file]);

  const getOcrWorker = async () => {
    if (!ocrWorkerRef.current) ocrWorkerRef.current = await Tesseract.createWorker("eng");
    return ocrWorkerRef.current;
  };
  useEffect(() => () => { if (ocrWorkerRef.current) ocrWorkerRef.current.terminate(); }, []);

  /* ============ REDRAW EDITS ============ */
  const redrawEdits = useCallback(() => {
    const canvas = editCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = getDpr();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    for (const edit of docRef.current.edits) {
      if (edit.pageIndex !== currentPage - 1) continue;
      const vx = edit.pdfX * scale;
      const vy = edit.pdfY * scale;
      const fs = edit.pdfFontSize * scale;
      const ow = edit.pdfWidth * scale;

      const family = `"${mapPdfFontToWeb(edit.fontName)}", serif`;
      ctx.font = `${fs}px ${family}`;

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(vx - 2, vy - fs - 3, ow + 4, fs + 7);

      ctx.fillStyle = edit.color;
      ctx.textBaseline = "alphabetic";
      ctx.fillText(edit.newText, vx, vy);
    }
  }, [currentPage, scale]);

  /* ============ REDRAW STROKES + SHAPES ============ */
  const redrawStrokes = useCallback(() => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = getDpr();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const pageIdx = currentPage - 1;
    const drawStroke = (s: Stroke) => {
      if (s.points.length < 2) return;
      ctx.globalAlpha = s.opacity;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(s.points[0].x, s.points[0].y);
      for (let i = 1; i < s.points.length; i++) ctx.lineTo(s.points[i].x, s.points[i].y);
      ctx.stroke();
      ctx.globalAlpha = 1;
    };
    docRef.current.strokes.forEach((s) => { if (s.pageIndex === pageIdx) drawStroke(s); });
    if (currentStroke && currentStroke.pageIndex === pageIdx) drawStroke(currentStroke);

    const drawShape = (sh: Shape) => {
      ctx.strokeStyle = sh.color;
      ctx.lineWidth = 2;
      ctx.strokeRect(sh.x, sh.y, sh.w, sh.h);
    };
    docRef.current.shapes.forEach((sh) => { if (sh.pageIndex === pageIdx) drawShape(sh); });
    if (currentShape && currentShape.pageIndex === pageIdx) drawShape(currentShape);
  }, [currentPage, currentStroke, currentShape]);

  /* ============ RENDER PAGE ============ */
  const renderPage = useCallback(async () => {
    if (!pdfDoc) return;
    const pdfCanvas = pdfCanvasRef.current;
    const editCanvas = editCanvasRef.current;
    const drawCanvas = drawCanvasRef.current;
    const textLayer = textLayerRef.current;
    if (!pdfCanvas || !editCanvas || !drawCanvas || !textLayer) return;

    setLoading(true);
    try {
      setStatusMsg("Rendering page...");
      const page = await pdfDoc.getPage(currentPage);
      const dpr = getDpr();
      const cssViewport = page.getViewport({ scale });
      const devViewport = page.getViewport({ scale: scale * dpr });

      [pdfCanvas, editCanvas, drawCanvas].forEach((c) => {
        c.width = Math.floor(devViewport.width);
        c.height = Math.floor(devViewport.height);
        c.style.width = `${cssViewport.width}px`;
        c.style.height = `${cssViewport.height}px`;
      });
      textLayer.style.width = `${cssViewport.width}px`;
      textLayer.style.height = `${cssViewport.height}px`;

      if (renderTaskRef.current) { renderTaskRef.current.cancel(); renderTaskRef.current = null; }

      const ctx = pdfCanvas.getContext("2d");
      if (ctx) {
        const task = (page as any).render({ canvas: pdfCanvas, canvasContext: ctx, viewport: devViewport });
        renderTaskRef.current = task;
        try { await task.promise; } catch (err: any) { if (err?.name === "RenderingCancelledException") return; }
        renderTaskRef.current = null;
      }

      setStatusMsg("Extracting text layer...");
      const textContent = await page.getTextContent();
      const rawItems: any[] = textContent.items as any[];
      const items: TextItem[] = [];
      const spans: Record<string, HTMLSpanElement> = {};
      textLayer.innerHTML = "";

      rawItems.forEach((item, i) => {
        if (!item || typeof item.str !== "string" || item.str.trim() === "") return;
        const tr = item.transform;
        if (!tr) return;
        const pdfX = tr[4];
        const pdfY = tr[5];
        const pdfFontSize = Math.hypot(tr[0], tr[1]) || 10;
        const [vx, vy] = cssViewport.convertToViewportPoint(pdfX, pdfY);
        const vfs = pdfFontSize * scale;
        const vw = (item.width || 0) * scale;

        items.push({
          id: `${currentPage}-${i}`, str: item.str,
          pdfX, pdfY, pdfFontSize, pdfWidth: item.width || 0,
          viewportX: vx, viewportY: vy, viewportFontSize: vfs, width: vw,
          fontName: item.fontName || "TimesNewRoman", color: "#000000",
          pageIndex: currentPage - 1, isOcr: false,
        });

        const span = document.createElement("span");
        span.style.left = `${vx}px`;
        span.style.top = `${vy - vfs}px`;
        span.style.fontSize = `${vfs}px`;
        span.style.fontFamily = `"${mapPdfFontToWeb(item.fontName)}", serif`;
        span.style.pointerEvents = "none";
        span.textContent = item.str;
        textLayer.appendChild(span);
        spans[`${currentPage}-${i}`] = span;
      });

      /* ---------- OCR ---------- */
      let ocrWords = ocrCacheRef.current[currentPage];
      if (!ocrWords) {
        setStatusMsg("Scanning page with OCR...");
        try {
          const ocrScale = 3;
          const ocrViewport = page.getViewport({ scale: ocrScale });
          const off = document.createElement("canvas");
          off.width = Math.floor(ocrViewport.width);
          off.height = Math.floor(ocrViewport.height);
          const octx = off.getContext("2d");
          if (octx) {
            await (page as any).render({ canvas: off, canvasContext: octx, viewport: ocrViewport }).promise;
            const worker = await getOcrWorker();
            const { data } = await worker.recognize(off, {}, { text: true, blocks: true, hocr: true, tsv: false });
            const raw = extractOcrWords(data);
            ocrWords = raw
              .filter((w) => w.conf >= 30)
              .map((w) => ({
                text: w.text,
                x: w.x0 / ocrScale,
                yTop: w.y0 / ocrScale,
                w: (w.x1 - w.x0) / ocrScale,
                h: (w.y1 - w.y0) / ocrScale,
              }))
              .filter((w) => !items.some((n) => {
                const nx0 = n.pdfX - 1, nx1 = n.pdfX + (n.pdfWidth || 0) + 1;
                const ny0 = n.pdfY - n.pdfFontSize, ny1 = n.pdfY + n.pdfFontSize * 0.3;
                return !(w.x + w.w < nx0 || w.x > nx1 || w.yTop + w.h < ny0 || w.yTop > ny1);
              }));
            ocrCacheRef.current[currentPage] = ocrWords;
            setOcrError("");
          }
        } catch (ocrErr: any) {
          console.error("OCR failed:", ocrErr);
          setOcrError("OCR error: " + (ocrErr?.message || ocrErr));
          ocrWords = [];
        }
      }

      const calCtx = editCanvas.getContext("2d");
      (ocrWords || []).forEach((w, idx) => {
        const hCss = Math.max(4, w.h * scale);
        let fsCss = hCss * 1.4;
        let ascentCss = hCss * 0.8;
        if (calCtx) {
          calCtx.font = `10px "Times New Roman", serif`;
          const m = calCtx.measureText("0123456789.");
          const h10 = (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent) || 7;
          fsCss = (10 * hCss) / h10;
          ascentCss = (m.actualBoundingBoxAscent / h10) * hCss;
        }
        const vx = w.x * scale;
        const vyBaseline = w.yTop * scale + ascentCss;
        items.push({
          id: `${currentPage}-ocr-${idx}`, str: w.text,
          pdfX: w.x, pdfY: vyBaseline / scale, pdfFontSize: fsCss / scale, pdfWidth: w.w,
          viewportX: vx, viewportY: vyBaseline, viewportFontSize: fsCss, width: w.w * scale,
          fontName: "TimesNewRoman", color: "#000000",
          pageIndex: currentPage - 1, isOcr: true,
        });
      });

      setOcrCount((ocrWords || []).length);
      textSpansRef.current = spans;
      textItemsRef.current = items;

      const editedIds = new Set(docRef.current.edits.map((e) => e.itemId));
      Object.entries(spans).forEach(([id, span]) => {
        if (editedIds.has(id)) span.style.display = "none";
      });

      redrawEdits();
      redrawStrokes();
      setStatusMsg("");
    } catch (err) {
      console.error("renderPage error:", err);
      setStatusMsg("");
    } finally {
      setLoading(false);
    }
  }, [pdfDoc, currentPage, scale, redrawEdits, redrawStrokes]);

  useEffect(() => { if (pdfDoc) renderPage(); }, [pdfDoc, currentPage, scale, renderPage]);
  useEffect(() => { redrawEdits(); redrawStrokes(); }, [doc, redrawEdits, redrawStrokes]);
  useEffect(() => { redrawStrokes(); }, [currentStroke, currentShape, redrawStrokes]);
  useEffect(() => { setEditingText(null); setHoverItem(null); }, [currentPage]);

  /* ============ HIT-TEST ============ */
  const findItemAt = (x: number, y: number): TextItem | null => {
    const items = textItemsRef.current;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      const w = it.width > 0 ? it.width : it.str.length * it.viewportFontSize * 0.5;
      const top = it.viewportY - it.viewportFontSize;
      const h = it.viewportFontSize * 1.35;
      if (x >= it.viewportX - 2 && x <= it.viewportX + w + 2 && y >= top - 2 && y <= top + h + 2) return it;
    }
    return null;
  };

  const getPos = (e: React.MouseEvent) => {
    const canvas = pdfCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  /* ============ EDIT (FIX: dubara click par edited value) ============ */
  const confirmEdit = () => {
    if (!editingText) return;
    if (editValue.trim() !== "" && editValue !== editingText.str) {
      const edit: TextEdit = {
        itemId: editingText.id,
        pageIndex: editingText.pageIndex,
        originalText: editingText.str,
        newText: editValue,
        pdfX: editingText.pdfX,
        pdfY: editingText.pdfY,
        pdfFontSize: editingText.pdfFontSize,
        pdfWidth: editingText.pdfWidth,
        fontName: editingText.fontName,
        color: editingText.color,
      };
      const prevEdits = docRef.current.edits;
      const exists = prevEdits.some((ed) => ed.itemId === editingText.id);
      const edits = exists
        ? prevEdits.map((ed) => (ed.itemId === editingText.id ? edit : ed))  /* REPLACE */
        : [...prevEdits, edit];                                              /* ADD */
      commit({ ...docRef.current, edits });
    }
    setEditingText(null);
    setEditValue("");
  };
  const cancelEdit = () => { setEditingText(null); setEditValue(""); };

  /* ============ MOUSE ============ */
  const handleMouseDown = (e: React.MouseEvent) => {
    const tool = activeToolRef.current;
    if (tool === "pan") { setIsPanning(true); setPanStart({ x: e.clientX - panOffset.x, y: e.clientY - panStart.y }); return; }
    if (tool === "draw" || tool === "highlight") {
      setIsDrawing(true);
      const pos = getPos(e);
      setCurrentStroke({
        points: [pos],
        color: tool === "draw" ? drawColor : highlightColor,
        width: tool === "draw" ? 2 : 18,
        opacity: tool === "draw" ? 1 : 0.3,
        pageIndex: currentPage - 1,
      });
      return;
    }
    if (tool === "shape") {
      const pos = getPos(e);
      setShapeStart(pos);
      setCurrentShape({ x: pos.x, y: pos.y, w: 0, h: 0, color: shapeColor, pageIndex: currentPage - 1 });
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const tool = activeToolRef.current;
    if (tool === "pan" && isPanning) { setPanOffset({ x: e.clientX - panStart.x, y: e.clientY - panStart.y }); return; }
    const pos = getPos(e);
    if (tool === "select") {
      const found = findItemAt(pos.x, pos.y);
      setHoverItem((prev) => (prev?.id === found?.id ? prev : found));
      return;
    }
    if (isDrawing && currentStroke) setCurrentStroke({ ...currentStroke, points: [...currentStroke.points, pos] });
    if (shapeStart && currentShape) {
      setCurrentShape({
        ...currentShape,
        x: Math.min(shapeStart.x, pos.x), y: Math.min(shapeStart.y, pos.y),
        w: Math.abs(pos.x - shapeStart.x), h: Math.abs(pos.y - shapeStart.y),
      });
    }
  };

  const handleMouseUp = () => {
    if (isPanning) setIsPanning(false);
    if (isDrawing && currentStroke) {
      if (currentStroke.points.length > 1) commit({ ...docRef.current, strokes: [...docRef.current.strokes, currentStroke] });
      setCurrentStroke(null);
      setIsDrawing(false);
    }
    if (shapeStart && currentShape) {
      if (currentShape.w > 5 && currentShape.h > 5) commit({ ...docRef.current, shapes: [...docRef.current.shapes, currentShape] });
      setCurrentShape(null);
      setShapeStart(null);
    }
  };

  /* FIX: edited text pe click karne par edited value khulti hai */
  const handleClick = (e: React.MouseEvent) => {
    if (activeToolRef.current !== "select") return;
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    const pos = getPos(e);
    const item = findItemAt(pos.x, pos.y);
    if (item) {
      const existing = docRef.current.edits.find((ed) => ed.itemId === item.id);
      setEditingText(item);
      setEditValue(existing ? existing.newText : item.str);
    }
  };

  /* ============ SAVE ============ */
  const handleSave = async () => {
    setLoading(true);
    setStatusMsg("Saving PDF...");
    try {
      const buffer = await file.arrayBuffer();
      const pdfDocLib = await PDFDocument.load(buffer);
      const pages = pdfDocLib.getPages();

      const fontCache: Record<string, any> = {};
      const getFont = async (fontName: string) => {
        if (!fontCache[fontName]) {
          const clean = fontName.toLowerCase();
          if (clean.includes("arial") || clean.includes("helvetic")) fontCache[fontName] = await pdfDocLib.embedFont(StandardFonts.Helvetica);
          else if (clean.includes("courier")) fontCache[fontName] = await pdfDocLib.embedFont(StandardFonts.Courier);
          else fontCache[fontName] = await pdfDocLib.embedFont(StandardFonts.TimesRoman);
        }
        return fontCache[fontName];
      };

      for (const edit of doc.edits) {
        const page = pages[edit.pageIndex];
        if (!page) continue;
        const font = await getFont(edit.fontName);
        page.drawRectangle({
          x: edit.pdfX - 1,
          y: edit.pdfY - edit.pdfFontSize * 0.3,
          width: edit.pdfWidth + 2,
          height: edit.pdfFontSize * 1.5,
          color: rgb(1, 1, 1),
        });
        page.drawText(edit.newText, {
          x: edit.pdfX,
          y: edit.pdfY,
          size: edit.pdfFontSize,
          font,
          color: hexToRgb(edit.color),
        });
      }

      for (const s of doc.strokes) {
        const page = pages[s.pageIndex];
        if (!page) continue;
        const { height } = page.getSize();
        for (let i = 1; i < s.points.length; i++) {
          page.drawLine({
            start: { x: s.points[i - 1].x / scale, y: height - s.points[i - 1].y / scale },
            end: { x: s.points[i].x / scale, y: height - s.points[i].y / scale },
            thickness: s.width / scale,
            color: hexToRgb(s.color),
            opacity: s.opacity,
          });
        }
      }

      for (const sh of doc.shapes) {
        const page = pages[sh.pageIndex];
        if (!page) continue;
        const { height } = page.getSize();
        page.drawRectangle({
          x: sh.x / scale,
          y: height - (sh.y + sh.h) / scale,
          width: sh.w / scale,
          height: sh.h / scale,
          borderColor: hexToRgb(sh.color),
          borderWidth: 2 / scale,
        });
      }

      const modifiedBytes = await pdfDocLib.save();
      const blob = new Blob([modifiedBytes as any], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `edited_${file.name}`;
      a.click();
      URL.revokeObjectURL(url);
      alert("✅ PDF saved successfully!");
    } catch (err) {
      console.error("Save error:", err);
      alert("Save failed: " + (err as Error).message);
    } finally {
      setLoading(false);
      setStatusMsg("");
    }
  };

  /* ============ UI ============ */
  const getCursor = () => {
    switch (activeTool) {
      case "pan": return isPanning ? "grabbing" : "grab";
      case "draw": case "highlight": case "shape": return "crosshair";
      default: return "text";
    }
  };

  return (
    <>
      {loading && (
        <div className="loading-overlay"><div className="spinner" /> {statusMsg || "Processing..."}</div>
      )}

      <div className="toolbar">
        <div className="toolbar-group">
          <button className={`tool-btn ${activeTool === "select" ? "active" : ""}`} onClick={() => setActiveTool("select")} title="Text select & edit">↖ Select</button>
          <button className={`tool-btn ${activeTool === "pan" ? "active" : ""}`} onClick={() => setActiveTool("pan")} title="Move page">✋ Pan</button>
        </div>

        <div className="toolbar-group">
          <button className="tool-btn" onClick={undo} disabled={hi === 0} title="Undo (Ctrl+Z)">↩️ Undo</button>
          <button className="tool-btn" onClick={redo} disabled={hi >= hist.length - 1} title="Redo (Ctrl+Y)">↪️ Redo</button>
        </div>

        <div className="toolbar-group">
          <button className={`tool-btn ${activeTool === "draw" ? "active" : ""}`} onClick={() => setActiveTool("draw")}>✏️ Draw</button>
          {activeTool === "draw" && <input type="color" value={drawColor} onChange={(e) => setDrawColor(e.target.value)} />}
          <button className={`tool-btn ${activeTool === "highlight" ? "active" : ""}`} onClick={() => setActiveTool("highlight")}>🖍 Highlight</button>
          {activeTool === "highlight" && <input type="color" value={highlightColor} onChange={(e) => setHighlightColor(e.target.value)} />}
          <button className={`tool-btn ${activeTool === "shape" ? "active" : ""}`} onClick={() => setActiveTool("shape")}>▭ Shape</button>
          {activeTool === "shape" && <input type="color" value={shapeColor} onChange={(e) => setShapeColor(e.target.value)} />}
        </div>

        <div className="toolbar-group">
          <button className="tool-btn" onClick={() => setScale((s) => Math.max(0.5, s - 0.25))}>➖</button>
          <span className="zoom-display">{Math.round(scale * 100)}%</span>
          <button className="tool-btn" onClick={() => setScale((s) => Math.min(4, s + 0.25))}>➕</button>
        </div>

        <div className="toolbar-group">
          <button className="tool-btn" onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}>◀</button>
          <span className="page-info">{currentPage} / {totalPages}</span>
          <button className="tool-btn" onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}>▶</button>
        </div>

        <div className="toolbar-group" style={{ marginLeft: "auto" }}>
          <span className="page-info">🔍 OCR: {ocrCount}</span>
          {ocrError && <span className="page-info" style={{ color: "#ff6b6b" }}>{ocrError}</span>}
          <button className="tool-btn primary" onClick={handleSave}>💾 Save PDF</button>
          <button className="tool-btn" onClick={onReset}>🔄 New</button>
        </div>
      </div>

      {editingText && (
        <div style={{ textAlign: "center", color: "#7fb3ff", fontSize: 13, marginBottom: 8 }}>
          ✏️ Editing: "{editingText.str}" | Font: {mapPdfFontToWeb(editingText.fontName)} | Size: ~{Math.round(editingText.pdfFontSize)} |{" "}
          {editingText.isOcr ? "OCR detected" : "Text layer"} — Enter = update, Esc = cancel
        </div>
      )}

      <div className="editor-container">
        <div
          className="pdf-wrapper"
          style={{ transform: `translate(${panOffset.x}px, ${panOffset.y}px)`, cursor: getCursor() }}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          onClick={handleClick}
        >
          <canvas ref={pdfCanvasRef} className="pdf-canvas" />
          <canvas ref={editCanvasRef} className="edit-canvas" />
          <div ref={textLayerRef} className="text-layer" />
          <canvas
            ref={drawCanvasRef}
            className="draw-canvas"
            style={{ pointerEvents: activeTool === "draw" || activeTool === "highlight" || activeTool === "shape" || activeTool === "pan" ? "auto" : "none" }}
          />

          {hoverItem && activeTool === "select" && !editingText && (
            <div
              className="hover-box"
              style={{
                left: hoverItem.viewportX - 2,
                top: hoverItem.viewportY - hoverItem.viewportFontSize - 2,
                width: (hoverItem.width > 0 ? hoverItem.width : hoverItem.str.length * hoverItem.viewportFontSize * 0.5) + 6,
                height: hoverItem.viewportFontSize * 1.35 + 4,
              }}
            />
          )}

          {editingText && (
            <input
              className="text-edit-input"
              type="text"
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") confirmEdit();
                if (e.key === "Escape") cancelEdit();
              }}
              autoFocus
              style={{
                left: editingText.viewportX - 2,
                top: editingText.viewportY - editingText.viewportFontSize - 2,
                fontSize: editingText.viewportFontSize,
                fontFamily: `"${mapPdfFontToWeb(editingText.fontName)}", serif`,
                color: editingText.color,
                width: Math.max(editingText.width + 40, 90),
                height: editingText.viewportFontSize + 10,
              }}
            />
          )}
        </div>
      </div>
    </>
  );
}