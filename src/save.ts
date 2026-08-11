import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import type { DocState, Pt } from "./types";
import { arrowHead, hexToUnit } from "./utils";

export async function exportPdf(bytes: ArrayBuffer, doc: DocState): Promise<Blob> {
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = pdf.getPages();

  const fontCache: Record<string, any> = {};
  const getFont = async (fontName: string) => {
    if (!fontCache[fontName]) {
      const c = fontName.toLowerCase();
      fontCache[fontName] = c.includes("arial") || c.includes("helvetic")
        ? await pdf.embedFont(StandardFonts.Helvetica)
        : c.includes("courier")
          ? await pdf.embedFont(StandardFonts.Courier)
          : await pdf.embedFont(StandardFonts.TimesRoman);
    }
    return fontCache[fontName];
  };
  const C = (hex: string) => { const u = hexToUnit(hex); return rgb(u.r, u.g, u.b); };

  for (const e of doc.edits) {
    const page = pages[e.pageIndex];
    if (!page) continue;
    const font = await getFont(e.fontName);
    page.drawRectangle({
      x: e.ux - 1,
      y: e.uy - e.fontSize * 0.3,
      width: e.pageWidth + 2,
      height: e.fontSize * 1.5,
      color: rgb(1, 1, 1),
    });
    page.drawText(e.newText, { x: e.ux, y: e.uy, size: e.fontSize, font, color: C(e.color) });
  }

  for (const o of doc.objects) {
    const page = pages[o.pageIndex];
    if (!page) continue;
    const H = page.getHeight();
    const F = (p: Pt): Pt => ({ x: p.x, y: H - p.y });

    switch (o.type) {
      case "draw":
      case "highlight": {
        const pts = o.u && o.u.length === o.points.length ? o.u : o.points.map(F);
        for (let i = 1; i < pts.length; i++) {
          page.drawLine({
            start: pts[i - 1], end: pts[i],
            thickness: o.width, color: C(o.color),
            opacity: o.type === "highlight" ? 0.4 : 1,
          });
        }
        break;
      }
      case "rect": {
        const r = o.u ?? { x: o.x, y: H - (o.y + o.h), w: o.w, h: o.h };
        page.drawRectangle({ x: r.x, y: r.y, width: r.w, height: r.h, borderColor: C(o.color), borderWidth: o.width });
        break;
      }
      case "ellipse": {
        const r = o.u ?? { x: o.x, y: H - (o.y + o.h), w: o.w, h: o.h };
        page.drawEllipse({ x: r.x + r.w / 2, y: r.y + r.h / 2, xScale: r.w / 2, yScale: r.h / 2, borderColor: C(o.color), borderWidth: o.width });
        break;
      }
      case "line":
      case "arrow": {
        const l = o.u ?? { x1: o.x1, y1: H - o.y1, x2: o.x2, y2: H - o.y2 };
        page.drawLine({ start: { x: l.x1, y: l.y1 }, end: { x: l.x2, y: l.y2 }, thickness: o.width, color: C(o.color) });
        if (o.type === "arrow") {
          const [h1, h2] = arrowHead(l.x1, l.y1, l.x2, l.y2, Math.max(8, o.width * 3));
          page.drawLine({ start: h1, end: { x: l.x2, y: l.y2 }, thickness: o.width, color: C(o.color) });
          page.drawLine({ start: h2, end: { x: l.x2, y: l.y2 }, thickness: o.width, color: C(o.color) });
        }
        break;
      }
      case "text": {
        const p = o.u ?? F({ x: o.x, y: o.y });
        const font = await getFont(o.fontName);
        page.drawText(o.text, { x: p.x, y: p.y, size: o.fontSize, font, color: C(o.color) });
        break;
      }
    }
  }

  const out = await pdf.save();
  return new Blob([out as unknown as BlobPart], { type: "application/pdf" });
}