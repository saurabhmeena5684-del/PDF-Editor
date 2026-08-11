import { useCallback, useEffect, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import Toolbar from "./Toolbar";
import { useHistory } from "./hooks";
import { getOcrWorker, killOcrWorker, processOcr, runOcrPasses } from "./ocr";
import { drawAnnotation, drawEdit, drawHoverBox, drawSelection } from "./render";
import { exportPdf } from "./save";
import { bboxOf, clamp, getDpr, hitHandle, hitObject, mapPdfFontToWeb, moveObject, resizeObject, uid } from "./utils";
import type { Annotation, Box, DocState, EditSession, Pt, StrokeObj, TextItem, ToolId } from "./types";

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url
).toString();

const NATIVE_MIN_ITEMS = 40;

type Action =
  | { kind: "stroke"; obj: StrokeObj }
  | { kind: "shape"; obj: Annotation; anchor: Pt }
  | { kind: "move"; id: string; start: Pt; orig: Annotation; cur?: Annotation }
  | { kind: "resize"; id: string; handle: string; orig: Annotation; cur?: Annotation }
  | { kind: "pan"; sx: number; sy: number; ox: number; oy: number };

interface Props { file: File; onReset: () => void; }

export default function PdfEditor({ file, onReset }: Props) {
  const baseRef = useRef<HTMLCanvasElement>(null);
  const annRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const renderTaskRef = useRef<any>(null);
  const loadTaskRef = useRef<any>(null);
  const actionRef = useRef<Action | null>(null);
  const textItemsRef = useRef<TextItem[]>([]);
  const ocrCacheRef = useRef<Record<number, TextItem[]>>({});
  const rafRef = useRef(0);
  const v1Ref = useRef<any>(null);
  const seqRef = useRef(0); /* zoom-race guard */

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(0);
  const [scale, setScale] = useState(1.5);
  const [tool, setTool] = useState<ToolId>("select");
  const [color, setColor] = useState("#e02020");
  const [strokePx, setStrokePx] = useState(2);
  const [textFont, setTextFont] = useState("Times New Roman");
  const [textSize, setTextSize] = useState(10);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoverBox, setHoverBox] = useState<Box | null>(null);
  const [editing, setEditing] = useState<EditSession | null>(null);
  const [inputVal, setInputVal] = useState("");
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState("");
  const [ocrCount, setOcrCount] = useState(0);
  const [debug, setDebug] = useState(false);

  const history = useHistory<DocState>({ edits: [], objects: [] });
  const doc = history.value;

  const docRef = useRef(doc);
  const scaleRef = useRef(scale);
  const pageRef = useRef(page);
  const toolRef = useRef(tool);
  const selRef = useRef(selectedId);
  const hoverRef = useRef(hoverBox);
  const editRef = useRef(editing);
  const inputValRef = useRef(inputVal);
  const colorRef = useRef(color);
  const textSizeRef = useRef(textSize);
  const fontNameRef = useRef(textFont);
  const debugRef = useRef(debug);

  useEffect(() => { docRef.current = doc; requestRedraw(); }, [doc]);
  useEffect(() => { scaleRef.current = scale; }, [scale]);
  useEffect(() => { pageRef.current = page; setSelectedId(null); setEditing(null); setHoverBox(null); }, [page]);
  useEffect(() => { toolRef.current = tool; setHoverBox(null); actionRef.current = null; requestRedraw(); }, [tool]);
  useEffect(() => { selRef.current = selectedId; requestRedraw(); }, [selectedId]);
  useEffect(() => { hoverRef.current = hoverBox; requestRedraw(); }, [hoverBox]);
  useEffect(() => { editRef.current = editing; }, [editing]);
  useEffect(() => { inputValRef.current = inputVal; }, [inputVal]);
  useEffect(() => { colorRef.current = color; }, [color]);
  useEffect(() => { textSizeRef.current = textSize; }, [textSize]);
  useEffect(() => { fontNameRef.current = textFont; }, [textFont]);
  useEffect(() => { debugRef.current = debug; requestRedraw(); }, [debug]);
  useEffect(() => {
    if (selectedId && !doc.objects.some((o) => o.id === selectedId)) setSelectedId(null);
  }, [doc, selectedId]);

  /* ---------- load / cleanup ---------- */
  useEffect(() => {
    let dead = false;
    (async () => {
      setLoading(true); setStatus("Loading PDF...");
      try {
        const buf = await file.arrayBuffer();
        const task = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
        const pdf = await task.promise;
        if (dead) { task.destroy(); return; }
        loadTaskRef.current = task;
        setPdfDoc(pdf); setPages(pdf.numPages); setPage(1);
      } catch (e) {
        console.error(e); alert("Failed to load PDF");
      } finally {
        if (!dead) { setLoading(false); setStatus(""); }
      }
    })();
    return () => { dead = true; };
  }, [file]);

  useEffect(() => () => {
    if (loadTaskRef.current) {
      loadTaskRef.current.destroy().catch(() => undefined);
      loadTaskRef.current = null;
    }
    killOcrWorker();
  }, []);

  const U = useCallback((p: Pt): Pt => {
    const v1 = v1Ref.current;
    if (!v1) return p;
    const r = v1.convertToPdfPoint(p.x, p.y);
    return { x: r[0], y: r[1] };
  }, []);

  const attachUser = useCallback((o: Annotation): Annotation => {
    switch (o.type) {
      case "draw":
      case "highlight":
        return { ...o, u: o.points.map(U) };
      case "rect":
      case "ellipse": {
        const bl = U({ x: o.x, y: o.y + o.h });
        const tr = U({ x: o.x + o.w, y: o.y });
        return { ...o, u: { x: bl.x, y: bl.y, w: Math.abs(tr.x - bl.x), h: Math.abs(bl.y - tr.y) } };
      }
      case "line":
      case "arrow": {
        const a = U({ x: o.x1, y: o.y1 });
        const b = U({ x: o.x2, y: o.y2 });
        return { ...o, u: { x1: a.x, y1: a.y, x2: b.x, y2: b.y } };
      }
      case "text":
        return { ...o, u: U({ x: o.x, y: o.y }) };
    }
  }, [U]);

  /* ---------- redraw pipeline ---------- */
  const redrawAnnotations = useCallback(() => {
    const cv = annRef.current; if (!cv) return;
    const ctx = cv.getContext("2d"); if (!ctx) return;
    const dpr = getDpr(), s = scaleRef.current, pi = pageRef.current - 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const e of docRef.current.edits) if (e.pageIndex === pi) drawEdit(ctx, e, s);
    for (const o of docRef.current.objects) if (o.pageIndex === pi) drawAnnotation(ctx, o, s);
  }, []);

  const redrawOverlay = useCallback(() => {
    const cv = overlayRef.current; if (!cv) return;
    const ctx = cv.getContext("2d"); if (!ctx) return;
    const dpr = getDpr(), s = scaleRef.current, pi = pageRef.current - 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    /* ===== DEBUG VALIDATOR: ID + TEXT + PDF coords + SCREEN coords ===== */
    if (debugRef.current) {
      ctx.save();
      ctx.lineWidth = 1;
      ctx.font = "8px monospace";
      for (const t of textItemsRef.current) {
        if (t.pageIndex !== pi) continue;
        const w = t.pageWidth > 0 ? t.pageWidth : t.str.length * t.fontSize * 0.5;
        const sx = t.pageX * s, sy = (t.pageY - t.fontSize) * s;
        const col = t.isOcr ? "rgba(0,190,90,0.95)" : "rgba(255,140,0,0.95)";
        ctx.strokeStyle = col;
        ctx.fillStyle = col;
        ctx.strokeRect(sx, sy, w * s, t.pageHeight * s);
        ctx.fillText(`${t.id} "${t.str.slice(0, 12)}"`, sx, sy - 9);
        ctx.fillText(`pdf(${t.pageX.toFixed(1)},${t.pageY.toFixed(1)}) scr(${sx.toFixed(1)},${sy.toFixed(1)})`, sx, sy + t.pageHeight * s + 8);
      }
      ctx.restore();
    }

    const a = actionRef.current;
    if (a?.kind === "stroke" || a?.kind === "shape") drawAnnotation(ctx, a.obj, s);
    if (a && (a.kind === "move" || a.kind === "resize") && a.cur) {
      drawAnnotation(ctx, a.cur, s);
      drawSelection(ctx, a.cur, s);
    } else if (selRef.current) {
      const o = docRef.current.objects.find((x) => x.id === selRef.current);
      if (o && o.pageIndex === pi) drawSelection(ctx, o, s);
    }
    if (!a && hoverRef.current && toolRef.current === "select") drawHoverBox(ctx, hoverRef.current, s);
  }, []);

  const requestRedraw = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => { redrawAnnotations(); redrawOverlay(); });
  }, [redrawAnnotations, redrawOverlay]);

  useEffect(() => { requestRedraw(); }, [scale, page, requestRedraw]);

  /* ---------- page render — SEQ-GUARDED (zoom race fix) ---------- */
  useEffect(() => {
    if (!pdfDoc) return;
    const my = ++seqRef.current;
    const alive = () => seqRef.current === my;
    let dead = false;

    (async () => {
      const base = baseRef.current, ann = annRef.current, ov = overlayRef.current;
      if (!base || !ann || !ov) return;
      setLoading(true); setStatus("Rendering...");
      try {
        if (renderTaskRef.current) { renderTaskRef.current.cancel(); renderTaskRef.current = null; }
        const pg = await pdfDoc.getPage(page);
        if (dead || !alive()) return;

        const dpr = getDpr();
        const css = pg.getViewport({ scale });
        const dev = pg.getViewport({ scale: scale * dpr });
        const v1 = pg.getViewport({ scale: 1 });
        v1Ref.current = v1;

        /* sizes + viewport applied atomically for ALL layers */
        [base, ann, ov].forEach((c) => {
          c.width = Math.floor(dev.width); c.height = Math.floor(dev.height);
          c.style.width = `${css.width}px`; c.style.height = `${css.height}px`;
        });

        const ctx = base.getContext("2d")!;
        const task = (pg as any).render({ canvas: base, canvasContext: ctx, viewport: dev });
        renderTaskRef.current = task;
        try { await task.promise; } catch (e: any) { if (e?.name === "RenderingCancelledException") return; }
        renderTaskRef.current = null;
        if (dead || !alive()) return;

        /* native text (primary) */
        setStatus("Extracting native text...");
        const tc = await pg.getTextContent();
        if (dead || !alive()) return;
        const natives: TextItem[] = [];
        (tc.items as any[]).forEach((it, i) => {
          if (!it || typeof it.str !== "string" || !it.str.trim() || !it.transform) return;
          const tr = it.transform;
          const tx = pdfjsLib.Util.transform(v1.transform, tr);
          const fs = Math.hypot(tr[0], tr[1]) || 10;
          natives.push({
            id: `nat-${page}-${i}`,
            str: it.str,
            pageX: tx[4], pageY: tx[5],
            pageWidth: it.width || 0, pageHeight: fs * 1.35,
            fontSize: fs,
            fontName: it.fontName || "TimesNewRoman",
            isOcr: false,
            pageIndex: page - 1,
            ux: tr[4], uy: tr[5],
          });
        });

        /* OCR fallback (triple-pass) only when native poor */
        let ocr = ocrCacheRef.current[page];
        if (!ocr) {
          if (natives.length >= NATIVE_MIN_ITEMS) {
            ocr = [];
            ocrCacheRef.current[page] = ocr;
          } else {
            try {
              const OS = 4;
              const ovv = pg.getViewport({ scale: OS });
              const off = document.createElement("canvas");
              off.width = Math.floor(ovv.width); off.height = Math.floor(ovv.height);
              await (pg as any).render({ canvas: off, canvasContext: off.getContext("2d")!, viewport: ovv }).promise;
              if (dead || !alive()) return;
              const worker = await getOcrWorker();
              const words = await runOcrPasses(worker, off, (m) => { if (alive()) setStatus(m); });
              if (dead || !alive()) return;
              ocr = processOcr(words, OS, page - 1, natives).map((t) => {
                const u = U({ x: t.pageX, y: t.pageY });
                return { ...t, ux: u.x, uy: u.y };
              });
              ocrCacheRef.current[page] = ocr;
            } catch (e) {
              console.error("OCR failed", e);
              ocr = [];
            }
          }
        }
        if (dead || !alive()) return;
        setOcrCount(ocr.length);
        textItemsRef.current = [...natives, ...ocr];
        requestRedraw();
      } catch (e) {
        console.error(e);
      } finally {
        if (alive()) { setLoading(false); setStatus(""); }
      }
    })();
    return () => { dead = true; };
  }, [pdfDoc, page, scale, requestRedraw, U]);

  /* ---------- coordinates ---------- */
  const toPdf = (e: { clientX: number; clientY: number }): Pt => {
    const r = baseRef.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / scaleRef.current, y: (e.clientY - r.top) / scaleRef.current };
  };
  const tol = () => 4 / scaleRef.current;

  const findTextItem = (pt: Pt): TextItem | null => {
    const items = textItemsRef.current;
    for (let i = items.length - 1; i >= 0; i--) {
      const t = items[i];
      const w = t.pageWidth > 0 ? t.pageWidth : t.str.length * t.fontSize * 0.5;
      if (pt.x >= t.pageX - 1 && pt.x <= t.pageX + w + 1 &&
        pt.y >= t.pageY - t.fontSize && pt.y <= t.pageY - t.fontSize + t.pageHeight) return t;
    }
    return null;
  };

  /* ---------- editing ---------- */
  const openReplace = (item: TextItem) => {
    const existing = docRef.current.edits.find((e) => e.itemId === item.id);
    setEditing({ mode: "replace", item });
    setInputVal(existing ? existing.newText : item.str);
  };

  const finalizeEditing = useCallback(() => {
    const ed = editRef.current;
    if (!ed) return;
    const val = inputValRef.current;
    setEditing(null);
    if (ed.mode === "replace") {
      const it = ed.item;
      if (!val.trim() || val === it.str) return;
      const edit = {
        id: uid(), itemId: it.id, pageIndex: it.pageIndex,
        originalText: it.str, newText: val,
        pageX: it.pageX, pageY: it.pageY,
        pageWidth: it.pageWidth, pageHeight: it.pageHeight,
        fontSize: it.fontSize, fontName: it.fontName, color: "#000000",
        ux: it.ux ?? it.pageX, uy: it.uy ?? it.pageY,
      };
      const prev = docRef.current.edits;
      const exists = prev.some((e) => e.itemId === it.id);
      history.set({
        ...docRef.current,
        edits: exists ? prev.map((e) => (e.itemId === it.id ? { ...edit, id: e.id } : e)) : [...prev, edit],
      });
    } else if (ed.mode === "add") {
      if (!val.trim()) return;
      const x = ed.x, y = ed.y + textSizeRef.current * 0.8;
      history.set({
        ...docRef.current,
        objects: [...docRef.current.objects, attachUser({
          id: uid(), pageIndex: pageRef.current - 1, color: colorRef.current,
          type: "text", x, y,
          text: val, fontSize: textSizeRef.current, fontName: fontNameRef.current,
        })],
      });
    } else {
      if (!val.trim()) return;
      history.set({
        ...docRef.current,
        objects: docRef.current.objects.map((o) => (o.id === ed.id && o.type === "text" ? { ...o, text: val } : o)),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attachUser]);

  /* ---------- pointer engine ---------- */
  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest("[data-ui]")) return;
    if (editRef.current) { finalizeEditing(); return; }
    wrapRef.current?.setPointerCapture(e.pointerId);
    const pt = toPdf(e);
    const t = toolRef.current;
    const pi = pageRef.current - 1;
    const wPdf = strokePx / scaleRef.current;

    if (t === "pan") { actionRef.current = { kind: "pan", sx: e.clientX, sy: e.clientY, ox: pan.x, oy: pan.y }; return; }
    if (t === "draw" || t === "highlight") {
      actionRef.current = {
        kind: "stroke",
        obj: { id: uid(), pageIndex: pi, color, type: t, points: [pt], width: t === "draw" ? wPdf : 14 / scaleRef.current },
      };
      requestRedraw(); return;
    }
    if (t === "rect" || t === "ellipse") {
      actionRef.current = { kind: "shape", anchor: pt, obj: { id: uid(), pageIndex: pi, color, type: t, x: pt.x, y: pt.y, w: 0, h: 0, width: wPdf } };
      requestRedraw(); return;
    }
    if (t === "line" || t === "arrow") {
      actionRef.current = { kind: "shape", anchor: pt, obj: { id: uid(), pageIndex: pi, color, type: t, x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y, width: wPdf } };
      requestRedraw(); return;
    }
    if (t === "eraser") {
      const hit = hitObject(docRef.current.objects.filter((o) => o.pageIndex === pi), pt, tol());
      if (hit) history.set({ ...docRef.current, objects: docRef.current.objects.filter((o) => o.id !== hit.id) });
      return;
    }
    if (t === "text") { setEditing({ mode: "add", x: pt.x, y: pt.y }); setInputVal(""); return; }

    const objs = docRef.current.objects.filter((o) => o.pageIndex === pi);
    const sel = selRef.current ? objs.find((o) => o.id === selRef.current) : undefined;
    if (sel) {
      const h = hitHandle(sel, pt, tol());
      if (h) { actionRef.current = { kind: "resize", id: sel.id, handle: h, orig: sel }; return; }
    }
    const hit = hitObject(objs, pt, tol());
    if (hit) { setSelectedId(hit.id); actionRef.current = { kind: "move", id: hit.id, start: pt, orig: hit }; return; }
    const ti = findTextItem(pt);
    if (ti) { openReplace(ti); return; }
    setSelectedId(null);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const a = actionRef.current;
    if (!a) {
      if (toolRef.current === "select") {
        const pt = toPdf(e);
        const pi = pageRef.current - 1;
        const o = hitObject(docRef.current.objects.filter((x) => x.pageIndex === pi), pt, tol());
        const b = o ? bboxOf(o) : (() => {
          const t = findTextItem(pt);
          return t ? { x: t.pageX, y: t.pageY - t.fontSize, w: t.pageWidth || t.str.length * t.fontSize * 0.5, h: t.pageHeight } : null;
        })();
        setHoverBox(b);
      }
      return;
    }
    if (a.kind === "pan") { setPan({ x: a.ox + e.clientX - a.sx, y: a.oy + e.clientY - a.sy }); return; }
    const pt = toPdf(e);
    if (a.kind === "stroke") {
      const last = a.obj.points[a.obj.points.length - 1];
      if (Math.hypot(pt.x - last.x, pt.y - last.y) > 0.5 / scaleRef.current) {
        a.obj = { ...a.obj, points: [...a.obj.points, pt] };
        requestRedraw();
      }
      return;
    }
    if (a.kind === "shape") {
      if (a.obj.type === "rect" || a.obj.type === "ellipse") {
        a.obj = { ...a.obj, x: Math.min(a.anchor.x, pt.x), y: Math.min(a.anchor.y, pt.y), w: Math.abs(pt.x - a.anchor.x), h: Math.abs(pt.y - a.anchor.y) };
      } else if (a.obj.type === "line" || a.obj.type === "arrow") {
        a.obj = { ...a.obj, x2: pt.x, y2: pt.y };
      }
      requestRedraw(); return;
    }
    if (a.kind === "move") { a.cur = moveObject(a.orig, pt.x - a.start.x, pt.y - a.start.y); requestRedraw(); return; }
    if (a.kind === "resize") { a.cur = resizeObject(a.orig, a.handle, pt); requestRedraw(); return; }
  };

  const onPointerUp = () => {
    const a = actionRef.current;
    actionRef.current = null;
    if (!a) return;
    if (a.kind === "stroke" && a.obj.points.length > 1) {
      history.set({ ...docRef.current, objects: [...docRef.current.objects, attachUser(a.obj)] });
      setSelectedId(a.obj.id);
    } else if (a.kind === "shape") {
      const o = a.obj;
      const ok = o.type === "rect" || o.type === "ellipse"
        ? o.w > 2 && o.h > 2
        : Math.hypot((o as any).x2 - (o as any).x1, (o as any).y2 - (o as any).y1) > 2;
      if (ok) {
        const fin = attachUser(o);
        history.set({ ...docRef.current, objects: [...docRef.current.objects, fin] });
        setSelectedId(o.id);
      }
    } else if ((a.kind === "move" || a.kind === "resize") && a.cur) {
      const cur = attachUser(a.cur);
      history.set({ ...docRef.current, objects: docRef.current.objects.map((o) => (o.id === a.id ? cur : o)) });
    }
    requestRedraw();
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if (toolRef.current !== "select") return;
    if ((e.target as HTMLElement).closest("[data-ui]")) return;
    const pt = toPdf(e);
    const hit = hitObject(docRef.current.objects.filter((o) => o.pageIndex === pageRef.current - 1), pt, tol());
    if (hit && hit.type === "text") { setEditing({ mode: "obj", id: hit.id }); setInputVal(hit.text); }
  };

  /* ---------- keyboard ---------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (e.key === "Escape") {
        if (editRef.current) setEditing(null);
        else { setSelectedId(null); setHoverBox(null); }
        return;
      }
      if (inInput) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) { e.preventDefault(); history.undo(); return; }
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))) { e.preventDefault(); history.redo(); return; }
      if ((e.key === "Delete" || e.key === "Backspace") && selRef.current) {
        history.set({ ...docRef.current, objects: docRef.current.objects.filter((o) => o.id !== selRef.current) });
        return;
      }
      const map: Record<string, ToolId> = { v: "select", h: "pan", t: "text", d: "draw", l: "highlight", r: "rect", o: "ellipse", n: "line", a: "arrow", e: "eraser" };
      const t = map[e.key.toLowerCase()];
      if (t && !e.ctrlKey && !e.metaKey) setTool(t);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history]);

  /* ---------- save ---------- */
  const save = async () => {
    setLoading(true); setStatus("Saving...");
    try {
      const buf = await file.arrayBuffer();
      const blob = await exportPdf(buf, docRef.current);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `edited_${file.name}`; a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      console.error(e); alert("Save failed: " + e.message);
    } finally { setLoading(false); setStatus(""); }
  };

  /* ---------- inline input geometry (screen = page × zoom) ---------- */
  const inputStyle = (): React.CSSProperties => {
    const s = scale;
    if (editing?.mode === "replace") {
      const it = editing.item;
      return {
        left: it.pageX * s - 2, top: (it.pageY - it.fontSize) * s - 3,
        fontSize: it.fontSize * s, fontFamily: `"${mapPdfFontToWeb(it.fontName)}", serif`,
        width: Math.max(it.pageWidth * s + 40, 90),
      };
    }
    if (editing?.mode === "add") {
      return { left: editing.x * s, top: editing.y * s, fontSize: textSize * s, fontFamily: `"${textFont}", serif`, width: 160 };
    }
    const o = doc.objects.find((x) => x.id === (editing as any)?.id);
    if (o && o.type === "text") {
      return {
        left: o.x * s - 2, top: (o.y - o.fontSize) * s - 3,
        fontSize: o.fontSize * s, fontFamily: `"${mapPdfFontToWeb(o.fontName)}", serif`, width: 160,
      };
    }
    return { left: 0, top: 0 };
  };

  const cursor = tool === "pan" ? "grab" : tool === "select" ? "default" : "crosshair";

  return (
    <div className="editor-root">
      <Toolbar
        tool={tool} onTool={setTool}
        canUndo={history.canUndo} canRedo={history.canRedo}
        onUndo={history.undo} onRedo={history.redo}
        scale={scale} onZoom={(d) => setScale((s) => clamp(s + d, 0.5, 4))}
        page={page} pages={pages} onPage={(d) => setPage((p) => clamp(p + d, 1, pages))}
        color={color} onColor={setColor}
        strokePx={strokePx} onStrokePx={setStrokePx}
        textFont={textFont} onTextFont={setTextFont}
        textSize={textSize} onTextSize={setTextSize}
        ocrCount={ocrCount}
        debug={debug} onDebug={() => setDebug((d) => !d)}
        onSave={save} onNew={onReset}
      />

      {loading && <div className="overlay-load" data-ui><div className="spin" />{status || "Processing..."}</div>}

      <div className="canvas-area">
        <div
          ref={wrapRef}
          className="pdf-wrap"
          style={{ transform: `translate(${pan.x}px, ${pan.y}px)`, cursor, touchAction: "none" }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onDoubleClick={onDoubleClick}
        >
          <canvas ref={baseRef} className="layer" />
          <canvas ref={annRef} className="layer abs" />
          <canvas ref={overlayRef} className="layer abs" />

          {editing && (
            <div data-ui className="inline-edit" style={inputStyle()} onPointerDown={(e) => e.stopPropagation()}>
              <input
                autoFocus
                value={inputVal}
                onChange={(e) => setInputVal(e.target.value)}
                onFocus={(e) => e.target.select()}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") finalizeEditing();
                  if (e.key === "Escape") setEditing(null);
                }}
              />
            </div>
          )}
        </div>
      </div>

      <div className="statusbar" data-ui>
        <span>{tool.toUpperCase()}{debug ? " • DEBUG" : ""}</span>
        <span className="hint">
          {tool === "select" ? "Click text to edit • drag objects to move • double-click text object to re-edit • Del deletes"
            : tool === "text" ? "Click anywhere to place text • Enter commits, Esc cancels"
            : tool === "eraser" ? "Click an annotation to delete it"
            : "Drag to draw • Esc cancels"}
        </span>
        <span>Ctrl+Z undo • Ctrl+Y redo</span>
      </div>
    </div>
  );
}