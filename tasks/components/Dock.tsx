"use client";
// The right side holds two panes: the inspection pane (a task, person or ticket) and benbot. With both open they share one
// pane as tabs. Drag a tab to a pane's left or right edge to split them side by side (the dragged one lands on that side);
// drag it onto the other pane's tabs or middle to merge them back. The strip's button does the same without dragging.
// The arrangement is remembered. Below 1180px there's no room for two panes, so they're always tabbed there.
// A pane can hold several tabs of its own (benbot: one per open chat). They sit together in the strip and drag as one pane;
// with more than one, the strip shows even when that pane is the only one open.
//
// The DOM shape doesn't change between modes, so switching never remounts a pane (benbot keeps its thread and scroll):
// with one pane open, the dock and its pane wrapper are `display: contents` and the pane sits in the app grid as before;
// split, each wrapper is its own grid column with a one-tab strip; tabbed, the dock is one column and the panes stack in it.
import { useCallback, useEffect, useState, type DragEvent, type ReactNode } from "react";
import { Columns2, PanelRight, Plus, X } from "lucide-react";

export type PaneId = "detail" | "bot";
type Arrangement = { split: boolean; order: [PaneId, PaneId] };
export type DockMode = "solo" | "split" | "tabbed";
export type DockState = ReturnType<typeof useDock>;

const KEY = "tasks-dock";
const MIME = "application/x-tasks-dock";
const MIN_W = 380, MAX_W = 860, DEF_W = 520;
const other = (id: PaneId): PaneId => (id === "detail" ? "bot" : "detail");

function useNarrow(q = "(max-width: 1180px)") {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const m = window.matchMedia(q);
    setNarrow(m.matches);
    const on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [q]);
  return narrow;
}

/** Dock layout state. Lives in App so opening an item or benbot can bring its tab to the front. */
export function useDock() {
  const [arr, setArr] = useState<Arrangement>({ split: false, order: ["detail", "bot"] });
  const [width, setWidth] = useState(DEF_W);
  const [tab, setTab] = useState<PaneId>("detail");
  const narrow = useNarrow();
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
      if (typeof v.split === "boolean") setArr({ split: v.split, order: v.order?.[0] === "bot" ? ["bot", "detail"] : ["detail", "bot"] });
      if (v.width >= MIN_W && v.width <= MAX_W) setWidth(v.width);
    } catch {}
  }, []);
  const persist = (a: Arrangement, w: number) => { try { localStorage.setItem(KEY, JSON.stringify({ ...a, width: w })); } catch {} };
  const arrange = useCallback((a: Arrangement) => { setArr(a); setWidth((w) => { persist(a, w); return w; }); }, []);
  const resize = useCallback((w: number, save = false) => {
    const n = Math.max(MIN_W, Math.min(MAX_W, w));
    setWidth(n);
    if (save) setArr((a) => { persist(a, n); return a; });
  }, []);
  return {
    split: arr.split && !narrow, canSplit: !narrow, order: arr.order, width, tab, narrow,
    /** Bring a pane's tab to the front (no-op when split or alone, where both are visible anyway). */
    show: setTab, arrange, resize,
    /** `both`: both panes are open; `tabs`: how many tabs they have between them. */
    modeFor: (both: boolean, tabs = both ? 2 : 1): DockMode => (both && arr.split && !narrow ? "split" : both || tabs > 1 ? "tabbed" : "solo"),
  };
}

/** One of a pane's own tabs. `busy` shows a spinner, `dot` a new-reply dot. */
export type DockSubTab = { key: string; label: string; active: boolean; select: () => void; close: () => void; busy?: boolean; dot?: boolean; tip?: string };
export type DockPane = {
  id: PaneId; open: boolean; label: string; icon: ReactNode; close: () => void; node: ReactNode;
  /** The pane's own tabs (shown in place of its single tab), and a "+" that adds one. */
  tabs?: DockSubTab[]; add?: { label: string; run: () => void };
};
/** Tabs a pane puts in the strip. */
const tabCount = (p: DockPane) => (p.tabs?.length || 1);
type Zone = "left" | "right" | "center";

export function Dock({ dock, panes }: { dock: DockState; panes: DockPane[] }) {
  const open = panes.filter((p) => p.open);
  const mode = dock.modeFor(open.length === 2, open.reduce((n, p) => n + tabCount(p), 0));
  const active: PaneId | undefined = open.length === 2 ? dock.tab : open[0]?.id;
  const [drag, setDrag] = useState<PaneId | null>(null);
  const [over, setOver] = useState<{ pane: PaneId | "strip"; zone: Zone } | null>(null);

  const ours = (e: DragEvent) => e.dataTransfer.types.includes(MIME);
  const endDrag = () => { setDrag(null); setOver(null); };

  /** Put `id` beside its partner on `side`, or merge them into tabs with `id` in front. */
  const place = (id: PaneId, zone: Zone) => {
    if (zone === "center") { dock.arrange({ split: false, order: dock.order }); dock.show(id); return; }
    if (!dock.canSplit) return;
    dock.arrange({ split: true, order: zone === "left" ? [id, other(id)] : [other(id), id] });
  };

  const zoneAt = (e: DragEvent<HTMLElement>): Zone => {
    const r = e.currentTarget.getBoundingClientRect();
    const f = (e.clientX - r.left) / r.width;
    return f < 0.34 ? "left" : f > 0.66 ? "right" : "center";
  };

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX, w0 = dock.width;
    let w = w0;
    const move = (ev: PointerEvent) => { w = w0 + (x0 - ev.clientX); dock.resize(w); };
    const up = () => {
      document.removeEventListener("pointermove", move); document.removeEventListener("pointerup", up);
      document.body.style.cursor = ""; document.body.style.userSelect = "";
      dock.resize(w, true);
    };
    document.body.style.cursor = "col-resize"; document.body.style.userSelect = "none";
    document.addEventListener("pointermove", move); document.addEventListener("pointerup", up);
  };

  const strip = (tabs: DockPane[], owner: PaneId | null) => (
    <div className={`dock-tabs ${over?.pane === "strip" && owner && drag && drag !== owner ? "is-target" : ""}`} role="tablist" aria-label="Side panes"
      onDragOver={(e) => {
        // Dropping on the other pane's strip merges into tabs.
        if (!ours(e) || !owner || drag === owner) return;
        e.preventDefault(); e.dataTransfer.dropEffect = "move";
        setOver({ pane: "strip", zone: "center" });
      }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver((o) => (o?.pane === "strip" ? null : o)); }}
      onDrop={(e) => { if (!ours(e) || !owner || !drag) return; e.preventDefault(); place(drag, "center"); endDrag(); }}>
      {tabs.flatMap((t) => {
        const paneOn = t.id === active || mode === "split";
        const canDrag = open.length === 2;
        const one = (key: string, label: string, on: boolean, select: () => void, close: () => void, extra?: { busy?: boolean; dot?: boolean; tip?: string }) => (
          <div key={key} role="tab" tabIndex={0} aria-selected={on} draggable={canDrag}
            className={`dock-tab ${on ? "is-on" : ""} ${drag === t.id ? "is-dragging" : ""}`}
            data-tip={extra?.tip ?? (!canDrag ? label : mode === "tabbed" ? "Drag to a side to split" : "Drag onto the other pane to combine")}
            onClick={select} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(); } }}
            onDragStart={(e) => {
              e.dataTransfer.setData(MIME, t.id); e.dataTransfer.effectAllowed = "move";
              // Let the drag image render before the overlays appear over it.
              requestAnimationFrame(() => setDrag(t.id));
            }}
            onDragEnd={endDrag}>
            <span className="dock-tab-icon">{extra?.busy ? <span className="dock-tab-spin" aria-label="Answering" /> : t.icon}</span>
            <span className="dock-tab-label">{label}</span>
            {extra?.dot && <span className="dock-tab-dot" aria-label="New reply" />}
            <button type="button" className="dock-tab-x" aria-label={`Close ${label}`} onClick={(e) => { e.stopPropagation(); close(); }}><X size={13} /></button>
          </div>
        );
        const own = t.tabs?.length ? t.tabs : null;
        const items = own
          ? own.map((x) => one(t.id + ":" + x.key, x.label, paneOn && x.active, () => { dock.show(t.id); x.select(); }, x.close, x))
          : [one(t.id, t.label, paneOn, () => dock.show(t.id), t.close)];
        if (t.add) items.push(
          <button key={t.id + ":add"} type="button" className="icon-btn dock-add" aria-label={t.add.label} data-tip={t.add.label}
            onClick={() => { dock.show(t.id); t.add!.run(); }}><Plus size={14} /></button>,
        );
        return items;
      })}
      <span className="dock-tabs-grow" />
      {mode === "tabbed" && dock.canSplit && open.length === 2 && (
        <button type="button" className="icon-btn dock-mode" aria-label="Split side by side" data-tip="Split side by side"
          onClick={() => dock.arrange({ split: true, order: dock.order })}><Columns2 size={15} /></button>
      )}
      {mode === "split" && owner === dock.order[1] && (
        <button type="button" className="icon-btn dock-mode" aria-label="Combine into tabs" data-tip="Combine into tabs"
          onClick={() => { dock.arrange({ split: false, order: dock.order }); dock.show(owner); }}><PanelRight size={15} /></button>
      )}
    </div>
  );

  return (
    <div className={`dock is-${mode} ${drag ? "is-dragging" : ""}`} style={mode === "tabbed" ? { width: dock.width } : undefined}>
      {mode === "tabbed" && <div className="dock-resize" role="separator" aria-orientation="vertical" aria-label="Resize" onPointerDown={startResize} onDoubleClick={() => dock.resize(DEF_W, true)} />}
      {mode === "tabbed" && strip(open, null)}
      {panes.map((p) => {
        if (!p.open) return null;
        const behind = mode === "tabbed" && p.id !== active;
        // Overlays: tabbed, over the visible pane (any edge splits); split, over the pane you're not dragging.
        const target = drag && !behind && (mode === "tabbed" || drag !== p.id) && mode !== "solo" && open.length === 2;
        return (
          <div key={p.id} className={`dock-pane ${behind ? "is-behind" : ""}`} data-pane={p.id}
            style={mode === "split" ? { order: dock.order.indexOf(p.id) + 1 } : undefined} inert={behind || undefined}>
            {mode === "split" && strip([p], p.id)}
            {p.node}
            {target && (
              <div className="dock-drop" data-zone={over?.pane === p.id ? over.zone : undefined}
                onDragOver={(e) => {
                  if (!ours(e)) return;
                  let zone = zoneAt(e);
                  if (!dock.canSplit && zone !== "center") zone = "center";
                  if (mode === "tabbed" && zone === "center") { setOver(null); return; } // already tabbed: nothing to do
                  e.preventDefault(); e.dataTransfer.dropEffect = "move";
                  setOver((o) => (o?.pane === p.id && o.zone === zone ? o : { pane: p.id, zone }));
                }}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver((o) => (o?.pane === p.id ? null : o)); }}
                onDrop={(e) => {
                  if (!ours(e) || !drag || over?.pane !== p.id) return;
                  e.preventDefault(); place(drag, over.zone); endDrag();
                }}>
                {over?.pane === p.id && <span className="dock-drop-hint">{over.zone === "center" ? "Combine into tabs" : `Split ${over.zone}`}</span>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
