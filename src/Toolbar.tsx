import type { ToolId } from "./types";

const PATHS: Record<string, string> = {
  select: "M4 3l8 18 2-8 8-2z",
  pan: "M12 2v20M2 12h20M12 2l-3 3M12 2l3 3M12 22l-3-3M12 22l3-3M2 12l3-3M2 12l3 3M22 12l-3-3M22 12l-3 3",
  text: "M5 7V4h14v3M12 4v16M9 20h6",
  draw: "M3 21l3-1L19 7l-2-2L4 18l-1 3zM14 6l2 2",
  highlight: "M9 15l-4 4v2h2l4-4M9 15l7-7 4 4-7 7M16 8l2-2 4 4-2 2",
  rect: "M4 6h16v12H4z",
  ellipse: "M12 4a8 8 0 1 0 0 16 8 8 0 1 0 0-16",
  line: "M4 20L20 4",
  arrow: "M4 20L20 4M20 4h-7M20 4v7",
  eraser: "M4 20h16M7 16l-3-3L14 3l6 6-9 9H8z",
  undo: "M8 5L3 10l5 5M3 10h11a6 6 0 0 1 6 6v1",
  redo: "M16 5l5 5-5 5M21 10H10a6 6 0 0 0-6 6v1",
  save: "M5 3h11l3 3v15H5zM8 3v5h7V3M8 14h8v7H8z",
  new: "M4 4h16v16H4zM12 8v8M8 12h8",
  bug: "M9 2h6M10 2v3h4V2M7 7h10v6a5 5 0 0 1-10 0zM12 18v4M7 9H3M21 9h-4M7 13H4M20 13h-3",
};

export function Ic({ name, size = 15 }: { name: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name] || ""} />
    </svg>
  );
}

interface Props {
  tool: ToolId;
  onTool: (t: ToolId) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  scale: number;
  onZoom: (d: number) => void;
  page: number;
  pages: number;
  onPage: (d: number) => void;
  color: string;
  onColor: (c: string) => void;
  strokePx: number;
  onStrokePx: (n: number) => void;
  textFont: string;
  onTextFont: (f: string) => void;
  textSize: number;
  onTextSize: (n: number) => void;
  ocrCount: number;
  debug: boolean;
  onDebug: () => void;
  onSave: () => void;
  onNew: () => void;
}

const TOOLS: { id: ToolId; icon: string; label: string; key: string }[] = [
  { id: "select", icon: "select", label: "Select / Edit Text", key: "V" },
  { id: "pan", icon: "pan", label: "Pan", key: "H" },
  { id: "text", icon: "text", label: "Add Text", key: "T" },
  { id: "draw", icon: "draw", label: "Draw", key: "D" },
  { id: "highlight", icon: "highlight", label: "Highlighter", key: "L" },
  { id: "rect", icon: "rect", label: "Rectangle", key: "R" },
  { id: "ellipse", icon: "ellipse", label: "Ellipse", key: "O" },
  { id: "line", icon: "line", label: "Line", key: "N" },
  { id: "arrow", icon: "arrow", label: "Arrow", key: "A" },
  { id: "eraser", icon: "eraser", label: "Eraser (click object)", key: "E" },
];

export default function Toolbar(p: Props) {
  return (
    <div className="toolbar" data-ui>
      <div className="tb-group">
        {TOOLS.slice(0, 2).map((t) => (
          <button key={t.id} title={`${t.label} (${t.key})`} className={`tb-btn ${p.tool === t.id ? "on" : ""}`} onClick={() => p.onTool(t.id)}>
            <Ic name={t.icon} /><span>{t.label.split(" ")[0]}</span>
          </button>
        ))}
      </div>

      <div className="tb-group">
        <button className="tb-btn" title="Undo (Ctrl+Z)" disabled={!p.canUndo} onClick={p.onUndo}><Ic name="undo" /></button>
        <button className="tb-btn" title="Redo (Ctrl+Y)" disabled={!p.canRedo} onClick={p.onRedo}><Ic name="redo" /></button>
      </div>

      <div className="tb-group">
        {TOOLS.slice(2).map((t) => (
          <button key={t.id} title={`${t.label} (${t.key})`} className={`tb-btn ${p.tool === t.id ? "on" : ""}`} onClick={() => p.onTool(t.id)}>
            <Ic name={t.icon} />
          </button>
        ))}
      </div>

      <div className="tb-group">
        <input type="color" title="Color" value={p.color} onChange={(e) => p.onColor(e.target.value)} />
        <input type="range" min={1} max={10} value={p.strokePx} title="Stroke width"
          onChange={(e) => p.onStrokePx(+e.target.value)} />
        {p.tool === "text" && (
          <>
            <select value={p.textFont} title="Font" onChange={(e) => p.onTextFont(e.target.value)}>
              <option>Times New Roman</option>
              <option>Arial</option>
              <option>Courier New</option>
            </select>
            <input type="number" min={6} max={48} value={p.textSize} title="Font size (pt)"
              onChange={(e) => p.onTextSize(+e.target.value || 10)} />
          </>
        )}
      </div>

      <div className="tb-group">
        <button className="tb-btn" onClick={() => p.onZoom(-0.25)}>−</button>
        <span className="tb-zoom">{Math.round(p.scale * 100)}%</span>
        <button className="tb-btn" onClick={() => p.onZoom(0.25)}>+</button>
      </div>

      <div className="tb-group">
        <button className="tb-btn" disabled={p.page <= 1} onClick={() => p.onPage(-1)}>◀</button>
        <span className="tb-zoom">{p.page} / {p.pages}</span>
        <button className="tb-btn" disabled={p.page >= p.pages} onClick={() => p.onPage(1)}>▶</button>
      </div>

      <div className="tb-group tb-right">
        <button className={`tb-btn ${p.debug ? "on" : ""}`} title="Debug: show text bboxes + ids" onClick={p.onDebug}>
          <Ic name="bug" />
        </button>
        <span className="tb-ocr" title="OCR-detected editable words">🔍 {p.ocrCount}</span>
        <button className="tb-btn save" onClick={p.onSave}><Ic name="save" /><span>Save PDF</span></button>
        <button className="tb-btn" onClick={p.onNew}><Ic name="new" /></button>
      </div>
    </div>
  );
}