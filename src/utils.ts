import type { Annotation, Box, Pt } from "./types";

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const getDpr = () => Math.max(1, window.devicePixelRatio || 1);
export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export const mapPdfFontToWeb = (fontName: string): string => {
  const c = fontName.replace(/^[A-Z]{6}\+/, "").toLowerCase();
  if (c.includes("times")) return "Times New Roman";
  if (c.includes("arial") || c.includes("helvetic")) return "Arial";
  if (c.includes("courier")) return "Courier New";
  if (c.includes("georgia")) return "Georgia";
  if (c.includes("calibri")) return "Calibri";
  if (c.includes("verdana")) return "Verdana";
  if (c.includes("tahoma")) return "Tahoma";
  if (c.includes("cambria")) return "Cambria";
  if (c.includes("garamond")) return "Garamond";
  if (c.includes("palatino")) return "Palatino Linotype";
  return "Times New Roman";
};

export const hexToUnit = (hex: string) => {
  const r = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return r
    ? { r: parseInt(r[1], 16) / 255, g: parseInt(r[2], 16) / 255, b: parseInt(r[3], 16) / 255 }
    : { r: 0, g: 0, b: 0 };
};

export function distToSeg(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function bboxOf(o: Annotation): Box {
  switch (o.type) {
    case "draw":
    case "highlight": {
      const xs = o.points.map((p) => p.x), ys = o.points.map((p) => p.y);
      const pad = o.width / 2;
      const x = Math.min(...xs) - pad, y = Math.min(...ys) - pad;
      return { x, y, w: Math.max(...xs) - x + pad, h: Math.max(...ys) - y + pad };
    }
    case "rect":
    case "ellipse":
      return { x: o.x, y: o.y, w: o.w, h: o.h };
    case "line":
    case "arrow": {
      const x = Math.min(o.x1, o.x2), y = Math.min(o.y1, o.y2);
      return { x, y, w: Math.abs(o.x2 - o.x1), h: Math.abs(o.y2 - o.y1) };
    }
    case "text":
      return { x: o.x, y: o.y - o.fontSize, w: o.text.length * o.fontSize * 0.55, h: o.fontSize * 1.3 };
  }
}

export function hitObject(objects: Annotation[], pt: Pt, tol: number): Annotation | null {
  for (let i = objects.length - 1; i >= 0; i--) {
    const o = objects[i];
    switch (o.type) {
      case "draw":
      case "highlight": {
        const th = tol + o.width / 2;
        for (let j = 1; j < o.points.length; j++) {
          if (distToSeg(pt, o.points[j - 1], o.points[j]) < th) return o;
        }
        break;
      }
      case "rect":
      case "ellipse": {
        const b = bboxOf(o);
        if (pt.x > b.x - tol && pt.x < b.x + b.w + tol && pt.y > b.y - tol && pt.y < b.y + b.h + tol) return o;
        break;
      }
      case "line":
      case "arrow":
        if (distToSeg(pt, { x: o.x1, y: o.y1 }, { x: o.x2, y: o.y2 }) < tol + o.width / 2) return o;
        break;
      case "text": {
        const b = bboxOf(o);
        if (pt.x > b.x - tol && pt.x < b.x + b.w + tol && pt.y > b.y - tol && pt.y < b.y + b.h + tol) return o;
        break;
      }
    }
  }
  return null;
}

export function handlesOf(o: Annotation): { id: string; x: number; y: number }[] {
  if (o.type === "rect" || o.type === "ellipse") {
    const { x, y, w, h } = o;
    return [
      { id: "nw", x, y }, { id: "ne", x: x + w, y },
      { id: "sw", x, y: y + h }, { id: "se", x: x + w, y: y + h },
    ];
  }
  if (o.type === "line" || o.type === "arrow") {
    return [
      { id: "p1", x: o.x1, y: o.y1 },
      { id: "p2", x: o.x2, y: o.y2 },
    ];
  }
  return [];
}

export function hitHandle(o: Annotation, pt: Pt, tol: number): string | null {
  for (const h of handlesOf(o)) {
    if (Math.hypot(pt.x - h.x, pt.y - h.y) < tol * 1.6) return h.id;
  }
  return null;
}

export function moveObject(o: Annotation, dx: number, dy: number): Annotation {
  switch (o.type) {
    case "draw":
    case "highlight":
      return { ...o, points: o.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
    case "rect":
    case "ellipse":
      return { ...o, x: o.x + dx, y: o.y + dy };
    case "line":
    case "arrow":
      return { ...o, x1: o.x1 + dx, y1: o.y1 + dy, x2: o.x2 + dx, y2: o.y2 + dy };
    case "text":
      return { ...o, x: o.x + dx, y: o.y + dy };
  }
}

export function resizeObject(o: Annotation, handle: string, pt: Pt): Annotation {
  if (o.type === "rect" || o.type === "ellipse") {
    const x2 = o.x + o.w, y2 = o.y + o.h;
    let nx1 = o.x, ny1 = o.y, nx2 = x2, ny2 = y2;
    if (handle.includes("w")) nx1 = pt.x;
    if (handle.includes("e")) nx2 = pt.x;
    if (handle.includes("n")) ny1 = pt.y;
    if (handle.includes("s")) ny2 = pt.y;
    return { ...o, x: Math.min(nx1, nx2), y: Math.min(ny1, ny2), w: Math.abs(nx2 - nx1), h: Math.abs(ny2 - ny1) };
  }
  if (o.type === "line" || o.type === "arrow") {
    return handle === "p1" ? { ...o, x1: pt.x, y1: pt.y } : { ...o, x2: pt.x, y2: pt.y };
  }
  return o;
}

export function arrowHead(x1: number, y1: number, x2: number, y2: number, size: number): [Pt, Pt] {
  const ang = Math.atan2(y2 - y1, x2 - x1);
  const a1 = ang + Math.PI * 0.85, a2 = ang - Math.PI * 0.85;
  return [
    { x: x2 + size * Math.cos(a1), y: y2 + size * Math.sin(a1) },
    { x: x2 + size * Math.cos(a2), y: y2 + size * Math.sin(a2) },
  ];
}