export interface Pt { x: number; y: number; }
export interface Box { x: number; y: number; w: number; h: number; }

/* ===== UNIFIED COORDINATE SYSTEM =====
   pageX/pageY/pageWidth/pageHeight = PDF page units (scale-1 viewport, top-origin)
   screen = page × zoom  (render-time ONLY, never stored)
   ux/uy = PDF user space (bottom-origin) for pdf-lib save */
export interface TextItem {
  id: string;
  str: string;
  pageX: number;
  pageY: number;      /* baseline, top-origin */
  pageWidth: number;
  pageHeight: number; /* full box height */
  fontSize: number;
  fontName: string;
  isOcr: boolean;
  pageIndex: number;
  ux?: number;
  uy?: number;
}

export interface TextEdit {
  id: string;
  itemId: string;
  pageIndex: number;
  originalText: string;
  newText: string;
  pageX: number;
  pageY: number;
  pageWidth: number;
  pageHeight: number;
  fontSize: number;
  fontName: string;
  color: string;
  ux: number;
  uy: number;
}

interface ObjBase { id: string; pageIndex: number; color: string; }
export interface StrokeObj extends ObjBase { type: "draw" | "highlight"; points: Pt[]; width: number; u?: Pt[]; }
export interface BoxObj extends ObjBase { type: "rect" | "ellipse"; x: number; y: number; w: number; h: number; width: number; u?: { x: number; y: number; w: number; h: number }; }
export interface LineObj extends ObjBase { type: "line" | "arrow"; x1: number; y1: number; x2: number; y2: number; width: number; u?: { x1: number; y1: number; x2: number; y2: number }; }
export interface TextObj extends ObjBase { type: "text"; x: number; y: number; text: string; fontSize: number; fontName: string; u?: Pt; }
export type Annotation = StrokeObj | BoxObj | LineObj | TextObj;

export interface DocState { edits: TextEdit[]; objects: Annotation[]; }

export type ToolId =
  | "select" | "pan" | "text" | "draw" | "highlight"
  | "rect" | "ellipse" | "line" | "arrow" | "eraser";

export type EditSession =
  | { mode: "replace"; item: TextItem }
  | { mode: "add"; x: number; y: number }
  | { mode: "obj"; id: string };