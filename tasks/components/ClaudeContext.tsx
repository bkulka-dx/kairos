"use client";
// "What Claude knows" on a task, ticket, person or account: the item's Claude context (lib/entityContext.ts), the notes Claude saved
// about it and the changes it made, with why. Collapsed by default and only fetched when opened. × removes a wrong entry.
// DX terms, people, accounts, tasks, tickets, docs and links in it show hover cards (lib/mentions.ts, components/HoverCards.tsx).
import { useMemo, useState } from "react";
import { Brain, X } from "lucide-react";
import type { CtxEntry, CtxType } from "@/lib/entityContext";
import { useHoverCards } from "./HoverCards";
import { tagMentions } from "@/lib/mentions";
import { DX_GLOSSARY } from "@/lib/dxGlossary";
import { useAutoGloss } from "@/lib/useAutoGloss";
import type { State } from "@/lib/model";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export default function ClaudeContext({ type, id, S, autoGloss = false }: { type: CtxType; id: string; S: State; autoGloss?: boolean }) {
  const [entries, setEntries] = useState<CtxEntry[] | null>(null);
  const [err, setErr] = useState("");
  const hover = useHoverCards(S);
  const load = () => fetch(`/api/context?type=${type}&id=${encodeURIComponent(id)}`, { cache: "no-store" })
    .then((r) => r.json()).then((j) => { if (j.error) throw new Error(j.error); setEntries(j.entries); setErr(""); }).catch((e) => setErr(e.message));
  const forget = (e: CtxEntry) => fetch("/api/context", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "forget", type, id, entryIds: [e.id] }) })
    .then(() => setEntries((xs) => xs?.filter((x) => x.id !== e.id) ?? null));
  const notes = entries?.filter((e) => e.kind === "note") ?? [], hist = [...(entries?.filter((e) => e.kind === "op") ?? [])].reverse();
  return (
    <details className="section claude-ctx" onToggle={(e) => { if ((e.target as HTMLDetailsElement).open) load(); }}>
      <summary><Brain size={14} />What Claude knows</summary>
      {err ? <p className="muted">{err}</p>
        : !entries ? <p className="muted">Loading…</p>
        : !entries.length ? <p className="muted">Nothing yet. Claude saves what it learns about this here, and logs what it changes and why.</p>
        : <>
          {notes.length > 0 && <><h4>Notes</h4><ul {...hover.handlers}>{notes.map((e) => <CtxRow key={e.id} e={e} S={S} autoGloss={autoGloss} onForget={() => forget(e)} />)}</ul></>}
          {hist.length > 0 && <><h4>History</h4><ul {...hover.handlers}>{hist.map((e) => <CtxRow key={e.id} e={e} S={S} autoGloss={autoGloss} onForget={() => forget(e)} />)}</ul></>}
          {hover.card}
        </>}
    </details>
  );
}

function CtxRow({ e, S, autoGloss, onForget }: { e: CtxEntry; S: State; autoGloss: boolean; onForget: () => void }) {
  const combined = e.why ? `${e.text} ${e.why}` : e.text;
  const extra = useAutoGloss(combined, autoGloss);
  const textHtml = useMemo(() => tagMentions(esc(e.text), S, extra.length ? [...DX_GLOSSARY, ...extra] : DX_GLOSSARY), [e.text, S, extra]);
  const whyHtml = useMemo(() => (e.why ? tagMentions(esc(e.why), S, extra.length ? [...DX_GLOSSARY, ...extra] : DX_GLOSSARY) : ""), [e.why, S, extra]);
  return (
    <li className="cc-row">
      <span className="cc-text">
        {e.tool && <code>{e.tool}</code>} <span dangerouslySetInnerHTML={{ __html: textHtml }} />
        {e.why && <span className="cc-why"> — {e.kind === "op" ? "why: " : "source: "}<span dangerouslySetInnerHTML={{ __html: whyHtml }} /></span>}
      </span>
      <span className="cc-meta">{when(e.at)} · {e.by}</span>
      <button type="button" className="icon-btn" aria-label="Forget" data-tip="Forget" onClick={onForget}><X size={12} /></button>
    </li>
  );
}
