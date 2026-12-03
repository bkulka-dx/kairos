"use client";
// The right pane shows one thing at a time: a task, a person or a ticket. The selection is one string so every existing
// "close the pane" path (Esc, the X, deleting) closes all three: a task id, "person:<id>" or "ticket:<id>".
// Switching from one inspected item to another keeps a trail, so the pane has back / forward (⌘[ / ⌘], mouse buttons).
// Closing the pane ends the trail.
import { createContext, useCallback, useContext, useRef, useState } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";

export type Inspect = {
  task: (id: string) => void; person: (id: string) => void; ticket: (id: string) => void; close: () => void; selected: string | null;
  back: () => void; forward: () => void; canBack: boolean; canForward: boolean;
};
const Ctx = createContext<Inspect>({
  task: () => {}, person: () => {}, ticket: () => {}, close: () => {}, selected: null,
  back: () => {}, forward: () => {}, canBack: false, canForward: false,
});
export const InspectProvider = Ctx.Provider;
export const useInspect = () => useContext(Ctx);

export const personSel = (id: string) => "person:" + id;
export const ticketSel = (id: string) => "ticket:" + id;
export const selOf = (sel: string | null) => ({
  personId: sel?.startsWith("person:") ? sel.slice(7) : null,
  ticketId: sel?.startsWith("ticket:") ? sel.slice(7) : null,
});

type Trail = { back: string[]; cur: string | null; fwd: string[] };
const MAX = 50;

/**
 * The selection plus its back / forward trail. `exists` says whether a selection still points at something,
 * so stepping back or forward skips items deleted since (and the buttons only enable when there's somewhere to go).
 */
export function useInspectTrail(exists: (sel: string) => boolean) {
  const [t, setT] = useState<Trail>({ back: [], cur: null, fwd: [] });
  const live = useRef(exists);
  live.current = exists;
  const go = useCallback((next: string | null) => setT((n) => {
    if (next === n.cur) return n;
    if (next === null) return { back: [], cur: null, fwd: [] };
    return { back: n.cur ? [...n.back, n.cur].slice(-MAX) : n.back, cur: next, fwd: [] };
  }), []);
  const step = useCallback((dir: "back" | "fwd") => setT((n) => {
    const from = [...n[dir]];
    const to = dir === "back" ? n.fwd : n.back;
    const passed: string[] = []; // skipped (deleted) entries are dropped
    while (from.length) {
      const s = dir === "back" ? from.pop()! : from.shift()!;
      if (!live.current(s)) { passed.push(s); continue; }
      const other = n.cur ? (dir === "back" ? [n.cur, ...to] : [...to, n.cur]) : to;
      return dir === "back" ? { back: from, cur: s, fwd: other } : { back: other.slice(-MAX), cur: s, fwd: from };
    }
    return passed.length ? { ...n, [dir]: [] } : n;
  }), []);
  return {
    sel: t.cur, go,
    back: useCallback(() => step("back"), [step]), forward: useCallback(() => step("fwd"), [step]),
    canBack: t.back.some(exists), canForward: t.fwd.some(exists),
  };
}

/** Back / forward buttons for a pane header. */
export function InspectNav() {
  const { back, forward, canBack, canForward } = useInspect();
  if (!canBack && !canForward) return null;
  return (
    <div className="inspect-nav">
      <button type="button" className="icon-btn" aria-label="Back" data-tip="Back (⌘[)" disabled={!canBack} onClick={back}><ArrowLeft size={16} /></button>
      <button type="button" className="icon-btn" aria-label="Forward" data-tip="Forward (⌘])" disabled={!canForward} onClick={forward}><ArrowRight size={16} /></button>
    </div>
  );
}
