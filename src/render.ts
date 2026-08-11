import type { Annotation, Box, TextEdit } from "./types";
import { arrowHead, bboxOf, handlesOf, mapPdfFontToWeb } from "./utils";

export function drawAnnotation(ctx: CanvasRenderingContext2D, o: Annotation, s: number) {
  ctx.save();
  ctx.strokeStyle = o.color;
  ctx.fillStyle = o.color;
  switch (o.type) {
    case "draw":
    case "highlight": {
      if (o.points.length < 2) break;
      if (o.type === "highlight") {
        ctx.globalAlpha = 0.4;
        ctx.globalCompositeOperation = "multiply";
      }
      ctx.lineWidth = o.width * s;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(o.points[0].x * s, o.points[0].y * s);
      for (let i = 1; i < o.points.length; i++) ctx.lineTo(o.points[i].x * s, o.points[i].y * s);
      ctx.stroke();
      break;
    }
    case "rect":
      ctx.lineWidth = o.width * s;
      ctx.strokeRect(o.x * s, o.y * s, o.w * s, o.h * s);
      break;
    case "ellipse":
      ctx.lineWidth = o.width * s;
      ctx.beginPath();
      ctx.ellipse((o.x + o.w / 2) * s, (o.y + o.h / 2) * s, Math.max(1, (o.w / 2) * s), Math.max(1, (o.h / 2) * s), 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    case "line":
      ctx.lineWidth = o.width * s;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(o.x1 * s, o.y1 * s);
      ctx.lineTo(o.x2 * s, o.y2 * s);
      ctx.stroke();
      break;
    case "arrow": {
      ctx.lineWidth = o.width * s;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(o.x1 * s, o.y1 * s);
      ctx.lineTo(o.x2 * s, o.y2 * s);
      const [h1, h2] = arrowHead(o.x1 * s, o.y1 * s, o.x2 * s, o.y2 * s, Math.max(8, o.width * s * 3));
      ctx.moveTo(h1.x, h1.y); ctx.lineTo(o.x2 * s, o.y2 * s); ctx.lineTo(h2.x, h2.y);
      ctx.stroke();
      break;
    }
    case "text":
      ctx.font = `${o.fontSize * s}px "${mapPdfFontToWeb(o.fontName)}", serif`;
      ctx.textBaseline = "alphabetic";
      ctx.fillText(o.text, o.x * s, o.y * s);
      break;
  }
  ctx.restore();
}

/* screen = page × zoom — render-time only */
export function drawEdit(ctx: CanvasRenderingContext2D, e: TextEdit, s: number) {
  ctx.save();
  const vx = e.pageX * s, vy = e.pageY * s, fs = e.fontSize * s, ow = e.pageWidth * s;
  ctx.font = `${fs}px "${mapPdfFontToWeb(e.fontName)}", serif`;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(vx - 1.5, vy - fs - 2, ow + 4, fs + 5);
  ctx.fillStyle = e.color;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(e.newText, vx, vy);
  ctx.restore();
}

export function drawSelection(ctx: CanvasRenderingContext2D, o: Annotation, s: number) {
  const b = bboxOf(o);
  ctx.save();
  ctx.strokeStyle = "#2f81f7";
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.strokeRect(b.x * s - 3, b.y * s - 3, b.w * s + 6, b.h * s + 6);
  ctx.setLineDash([]);
  for (const h of handlesOf(o)) {
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#2f81f7";
    ctx.fillRect(h.x * s - 4, h.y * s - 4, 8, 8);
    ctx.strokeRect(h.x * s - 4, h.y * s - 4, 8, 8);
  }
  ctx.restore();
}

export function drawHoverBox(ctx: CanvasRenderingContext2D, b: Box, s: number) {
  ctx.save();
  ctx.strokeStyle = "rgba(47,129,247,0.8)";
  ctx.fillStyle = "rgba(47,129,247,0.08)";
  ctx.lineWidth = 1;
  ctx.fillRect(b.x * s - 2, b.y * s - 2, b.w * s + 4, b.h * s + 4);
  ctx.strokeRect(b.x * s - 2, b.y * s - 2, b.w * s + 4, b.h * s + 4);
  ctx.restore();
}