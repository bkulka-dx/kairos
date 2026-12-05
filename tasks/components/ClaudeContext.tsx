"use client";
// "What Claude knows" on a task, ticket, person or account: the item's Claude context (lib/entityContext.ts), the notes Claude saved
// about it and the changes it made, with why. Collapsed by default and only fetched when opened. × removes a wrong entry.
import { useState } from "react";
import { Brain, X } from "lucide-react";
import type { CtxEntry, CtxType } from "@/lib/entityContext";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default function ClaudeContext({ type, id }: { type: CtxType; id: string }) {
  const [entries, setEntries] = useState<CtxEntry[] | null>(null);
  const [err, setErr] = useState("");
  const load = () => fetch(`/api/context?type=${type}&id=${encodeURIComponent(id)}`, { cache: "no-store" })
    .then((r) => r.json()).then((j) => { if (j.error) throw new Error(j.error); setEntries(j.entries); setErr(""); }).catch((e) => setErr(e.message));
  const forget = (e: CtxEntry) => fetch("/api/context", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "forget", type, id, entryIds: [e.id] }) })
    .then(() => setEntries((xs) => xs?.filter((x) => x.id !== e.id) ?? null));
  const notes = entries?.filter((e) => e.kind === "note") ?? [], hist = [...(entries?.filter((e) => e.kind === "op") ?? [])].reverse();
  const row = (e: CtxEntry) => (
    <li key={e.id} className="cc-row">
      <span className="cc-text">{e.tool && <code>{e.tool}</code>} {e.text}{e.why && <span className="cc-why"> — {e.kind === "op" ? "why: " : "source: "}{e.why}</span>}</span>
      <span className="cc-meta">{when(e.at)} · {e.by}</span>
      <button type="button" className="icon-btn" aria-label="Forget" data-tip="Forget" onClick={() => forget(e)}><X size={12} /></button>
    </li>
  );
  return (
    <details className="section claude-ctx" onToggle={(e) => { if ((e.target as HTMLDetailsElement).open) load(); }}>
      <summary><Brain size={14} />What Claude knows</summary>
      {err ? <p className="muted">{err}</p>
        : !entries ? <p className="muted">Loading…</p>
        : !entries.length ? <p className="muted">Nothing yet. Claude saves what it learns about this here, and logs what it changes and why.</p>
        : <>
          {notes.length > 0 && <><h4>Notes</h4><ul>{notes.map(row)}</ul></>}
          {hist.length > 0 && <><h4>History</h4><ul>{hist.map(row)}</ul></>}
        </>}
    </details>
  );
}
