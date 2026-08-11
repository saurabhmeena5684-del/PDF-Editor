import Tesseract from "tesseract.js";
import { clamp } from "./utils";
import type { TextItem } from "./types";

let workerPromise: Promise<any> | null = null;
export const getOcrWorker = () => {
  if (!workerPromise) workerPromise = Tesseract.createWorker("eng");
  return workerPromise;
};
export const killOcrWorker = () => {
  if (workerPromise) {
    workerPromise.then((w) => w.terminate()).catch(() => undefined);
    workerPromise = null;
  }
};

export interface RawWord { text: string; x0: number; y0: number; x1: number; y1: number; conf: number; }

function extractWords(data: any): RawWord[] {
  const out: RawWord[] = [];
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
    if (out.length === 0) data.blocks.forEach((b: any) => (b.lines || []).forEach((l: any) => (l.words || []).forEach(push)));
  }
  if (out.length === 0 && Array.isArray(data.words) && data.words.length) data.words.forEach(push);
  if (out.length === 0 && typeof data.hocr === "string" && data.hocr.length) {
    try {
      const doc = new DOMParser().parseFromString(data.hocr, "text/html");
      doc.querySelectorAll(".ocr_word").forEach((el) => {
        const m = /bbox\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/.exec(el.getAttribute("title") || "");
        const txt = (el.textContent || "").trim();
        if (m && txt) out.push({ text: txt, x0: +m[1], y0: +m[2], x1: +m[3], y1: +m[4], conf: 90 });
      });
    } catch { /* ignore */ }
  }
  return out;
}

function mergeWords(base: RawWord[], extra: RawWord[]): RawWord[] {
  const out = [...base];
  for (const w of extra) {
    const dup = out.find((o) => {
      const ix = Math.min(o.x1, w.x1) - Math.max(o.x0, w.x0);
      const iy = Math.min(o.y1, w.y1) - Math.max(o.y0, w.y0);
      if (ix <= 0 || iy <= 0) return false;
      const inter = ix * iy;
      const area = Math.min((o.x1 - o.x0) * (o.y1 - o.y0), (w.x1 - w.x0) * (w.y1 - w.y0));
      return area > 0 && inter / area > 0.5;
    });
    if (!dup) out.push(w);
    else if (w.conf > dup.conf) Object.assign(dup, w);
  }
  return out;
}

/* PSM 6 = uniform block (table rows), 11 = sparse, 12 = sparse+OSD */
const PSM_PASSES = ["6", "11", "12"];

export async function runOcrPasses(
  worker: any,
  image: HTMLCanvasElement,
  onProgress?: (msg: string) => void
): Promise<RawWord[]> {
  let merged: RawWord[] = [];
  for (let i = 0; i < PSM_PASSES.length; i++) {
    try {
      onProgress?.(`OCR pass ${i + 1}/${PSM_PASSES.length} (PSM ${PSM_PASSES[i]})...`);
      await worker.setParameters({ tessedit_pageseg_mode: PSM_PASSES[i] } as any);
      const r = await worker.recognize(image, {}, { text: true, blocks: true, hocr: true });
      merged = mergeWords(merged, extractWords(r.data));
    } catch (e) {
      console.warn(`OCR pass ${PSM_PASSES[i]} failed`, e);
    }
  }
  return merged;
}

let mCtx: CanvasRenderingContext2D | null = null;
export function calibrate(hPdf: number): { fs: number; ascent: number } {
  if (!mCtx) mCtx = document.createElement("canvas").getContext("2d");
  const ctx = mCtx!;
  ctx.font = `10px "Times New Roman", serif`;
  const m = ctx.measureText("0123456789.");
  const h10 = (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent) || 7;
  const fs = clamp((10 * hPdf) / h10, 5, 24);
  const ascent = (m.actualBoundingBoxAscent / 10) * fs;
  return { fs, ascent };
}

export function processOcr(
  words: RawWord[],
  ocrScale: number,
  pageIndex: number,
  natives: TextItem[]
): TextItem[] {
  return words
    .filter((w) => w.conf >= 25 && w.text.length > 0)
    .map((w) => ({
      raw: w,
      x: w.x0 / ocrScale,
      yTop: w.y0 / ocrScale,
      w: (w.x1 - w.x0) / ocrScale,
      h: (w.y1 - w.y0) / ocrScale,
    }))
    .filter((w) => w.h >= 2 && w.h <= 30 && w.w >= 0.5 && w.w <= 300)
    .filter((w) => !natives.some((n) => {
      const nx0 = n.pageX - 1, nx1 = n.pageX + n.pageWidth + 1;
      const ny0 = n.pageY - n.fontSize, ny1 = n.pageY + n.fontSize * 0.35;
      return !(w.x + w.w < nx0 || w.x > nx1 || w.yTop + w.h < ny0 || w.yTop > ny1);
    }))
    .map((w, idx) => {
      const { fs, ascent } = calibrate(w.h);
      return {
        id: `ocr-${pageIndex}-${idx}`,
        str: w.raw.text,
        pageX: w.x,
        pageY: w.yTop + ascent,
        pageWidth: w.w,
        pageHeight: fs * 1.35,
        fontSize: fs,
        fontName: "TimesNewRoman",
        isOcr: true,
        pageIndex,
      };
    });
}