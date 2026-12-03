"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { merge, migrate, type State } from "./model";
import { withRollup } from "./capacity";

/**
 * Client copy of the server state.
 * - `base` is the last state known to match the server (with its `rev`).
 * - Local edits save (debounced) with base.rev; on 409 we 3-way merge and retry.
 * - Polls every 2.5s so edits made elsewhere (e.g. Claude via MCP) appear live.
 * - Local edits made through `upd` are recorded for undo/redo. Undo is a 3-way merge
 *   (base = state after the edit, local = state before it, remote = now), so it only reverts
 *   that edit and keeps anything that changed since (remote edits, later local edits to other items).
 */
export type HistoryEntry = { label: string; before: State; after: State; at: number };
const MAX_HISTORY = 100;
const COALESCE_MS = 1500; // rapid edits with the same label (typing a title) become one undo step
/** Same data, ignoring `rev` — saving only bumps rev and keeps the list arrays. */
const same = (a: State, b: State) => a.tasks === b.tasks && a.projects === b.projects && a.accounts === b.accounts && a.people === b.people && a.tickets === b.tickets && a.suggestions === b.suggestions && a.rules === b.rules && a.notes === b.notes;
export function useStore() {
  const [S, setS] = useState<State | null>(null);
  const [status, setStatus] = useState("");
  const base = useRef<State | null>(null);
  const latest = useRef<State | null>(null);
  const saving = useRef(false);
  latest.current = S;
  const past = useRef<HistoryEntry[]>([]);
  const future = useRef<HistoryEntry[]>([]);
  const [hist, setHist] = useState({ undo: "", redo: "" }); // labels of the next undo/redo step ("" = none)
  const syncHist = () => setHist({ undo: past.current.at(-1)?.label ?? "", redo: future.current.at(-1)?.label ?? "" });

  /** Set state and keep `latest` in step, so several calls in one tick chain correctly. */
  const put = (s: State) => { latest.current = s; setS(s); };
  const adopt = (s: State) => { base.current = s; put(s); };

  const pull = useCallback(async () => {
    const remote = migrate(await (await fetch("/api/state", { cache: "no-store" })).json());
    const b = base.current, cur = latest.current;
    if (!b || !cur) return adopt(remote);
    if ((remote.rev ?? 0) === (b.rev ?? 0) || saving.current) return;
    if (cur === b) return adopt(remote);
    base.current = remote; // unsaved local edits: keep them on top of the new remote
    put(merge(b, cur, remote));
  }, []);

  useEffect(() => {
    pull().then(() => setStatus("")).catch(() => setStatus("Could not load tasks"));
    const tick = () => { if (document.visibilityState === "visible") pull().catch(() => {}); };
    const iv = setInterval(tick, 2500);
    window.addEventListener("focus", tick);
    return () => { clearInterval(iv); window.removeEventListener("focus", tick); };
  }, [pull]);

  useEffect(() => {
    if (!S || S === base.current) return;
    const save = async (s: State) => {
      saving.current = true;
      try {
        const put = (x: State) => fetch("/api/state", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(x) });
        let sent: State = { ...s, rev: base.current?.rev ?? 0 };
        let r = await put(sent);
        if (r.status === 409) {
          const remote = migrate(await r.json());
          sent = { ...merge(base.current!, s, remote), rev: remote.rev ?? 0 };
          r = await put(sent);
        }
        if (!r.ok) throw new Error();
        // The server can fill in fields on save (undated tasks get a due date); it then sends back what it stored.
        const res = (await r.json()) as { rev: number; state?: State };
        const synced: State = res.state ? migrate(res.state) : { ...sent, rev: res.rev };
        base.current = synced;
        // If the user kept editing while we saved, replay those edits on top of what was saved.
        put(latest.current === s ? synced : merge(s, latest.current!, synced));
        setStatus("");
      } catch {
        setStatus("Not saved — is the server running?");
      } finally {
        saving.current = false;
      }
    };
    const t = setTimeout(() => save(S), 300);
    const flush = () => navigator.sendBeacon("/api/state", new Blob([JSON.stringify({ ...S, rev: base.current?.rev ?? 0 })], { type: "application/json" }));
    window.addEventListener("pagehide", flush);
    return () => { clearTimeout(t); window.removeEventListener("pagehide", flush); };
  }, [S]);

  /** Apply a local edit. `label` names it in the undo toast/tooltip; pass `false` to skip history (e.g. background AI patches). */
  const upd = useCallback((fn: (s: State) => State, label: string | false = "Edit") => {
    const cur = latest.current;
    if (!cur) return;
    const next = withRollup(fn(cur)); // subtask sizes roll up to their task straight away (the server does it too)
    if (next === cur) return;
    if (label !== false) {
      const top = past.current.at(-1), now = Date.now();
      if (top && top.label === label && now - top.at < COALESCE_MS && same(top.after, cur)) { top.after = next; top.at = now; }
      else past.current = [...past.current, { label, before: cur, after: next, at: now }].slice(-MAX_HISTORY);
      future.current = [];
      syncHist();
    }
    put(next);
  }, []);

  const step = useCallback((from: typeof past, to: typeof past, dir: "undo" | "redo") => {
    const e = from.current.at(-1), cur = latest.current;
    if (!e || !cur) return null;
    from.current = from.current.slice(0, -1);
    const [b, l] = dir === "undo" ? [e.after, e.before] : [e.before, e.after];
    // Fast path: nothing changed since — jump straight to the snapshot (but keep the live rev).
    const next = same(cur, b) ? { ...l, rev: cur.rev } : merge(b, l, cur);
    to.current = [...to.current, { ...e, at: 0 }];
    syncHist();
    put(next);
    return e.label;
  }, []);
  const undo = useCallback(() => step(past, future, "undo"), [step]);
  const redo = useCallback(() => step(future, past, "redo"), [step]);

  const history = useMemo(() => ({ undo, redo, canUndo: !!hist.undo, canRedo: !!hist.redo, undoLabel: hist.undo, redoLabel: hist.redo }), [undo, redo, hist]);
  return { S, upd, replace: (s: State, label = "Import data") => upd(() => s, label), status, history };
}
