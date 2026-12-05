"use client";
// Ghost forms for benbot's questions on note pages (lib/noteQuestions.ts): fill one in and submit, and the model benbot picked when it
// asked applies the answer to the page. Shown on the Notes page and on Today. Answers in the page's comment thread work too.
import { useState } from "react";
import { ArrowUpRight, Check, ChevronDown, CircleHelp, Loader2, MessageSquareQuote, X } from "lucide-react";
import { ANSWER_MODEL_LABELS, type NoteQuestion, type QuestionField } from "notes";
import { toast } from "./Feedback";
import type { State } from "@/lib/model";

const MODEL_TIP = "benbot picked this when it asked, smallest model first (Haiku, then Sonnet, then Opus). If it can't apply your answer, the next one up tries; past Opus it becomes a task for you.";

async function post(body: Record<string, unknown>) {
  const r = await fetch("/api/notes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((x) => x.json()).catch(() => null);
  if (!r?.ok) throw new Error(r?.error || "Couldn't reach the server.");
}

function Field({ f, v, set }: { f: QuestionField; v: string; set: (v: string) => void }) {
  const label = `${f.label}${f.required ? "" : " (optional)"}`;
  if (f.kind === "longtext") return <textarea aria-label={label} placeholder={label} rows={3} value={v} onChange={(e) => set(e.target.value)} />;
  if (f.kind === "date") return <input type="date" aria-label={label} value={v} onChange={(e) => set(e.target.value)} />;
  if (f.kind === "yesno" || f.kind === "choice") {
    const opts = f.kind === "yesno" ? ["Yes", "No"] : f.options ?? [];
    return <div className="nq-choices" role="radiogroup" aria-label={label}>
      {opts.map((o) => <button key={o} type="button" role="radio" aria-checked={v === o} className={`ghost-btn other ${v === o ? "is-on" : ""}`} onClick={() => set(v === o ? "" : o)}>{o}</button>)}
    </div>;
  }
  return <input aria-label={label} placeholder={label} value={v} onChange={(e) => set(e.target.value)} />;
}

function Card({ q }: { q: NoteQuestion }) {
  const [vals, setVals] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const ready = q.fields.every((f) => !f.required || vals[f.key]?.trim()) && q.fields.some((f) => vals[f.key]?.trim());
  const submit = async () => {
    setBusy(true);
    try { await post({ action: "answer", id: q.id, values: vals }); toast(`Answer sent. ${ANSWER_MODEL_LABELS[q.plan] === "A task for you" ? "It'll become a task for you." : `${ANSWER_MODEL_LABELS[q.plan]} is applying it to the page.`}`); }
    catch (e) { toast((e as Error).message, { tone: "bad" }); setBusy(false); }
  };
  const dismiss = async () => { try { await post({ action: "dismiss", id: q.id }); } catch (e) { toast((e as Error).message, { tone: "bad" }); } };
  return (
    <div className="nq-card">
      <div className="nq-head">
        <CircleHelp size={16} className="nq-icon" />
        <div className="nq-q">
          <div className="row-title">{q.question}</div>
          <div className="row-meta">
            <a className="meta" href={q.commentUrl ?? q.pageUrl} target="_blank" rel="noreferrer">{q.pageTitle}<ArrowUpRight size={11} /></a>
            {q.why && <span className="meta">{q.why}</span>}
            <span className="meta ghost-tag" title={`${MODEL_TIP}${q.planWhy ? `\n\nWhy: ${q.planWhy}` : ""}`}>{q.plan === "task" ? "Becomes a task" : `${ANSWER_MODEL_LABELS[q.plan]} applies it`}</span>
            {q.status === "pending" && <span className="meta">posting on the page…</span>}
          </div>
          {q.anchor && <blockquote className="nq-anchor"><MessageSquareQuote size={12} />{q.anchor}</blockquote>}
        </div>
        <button type="button" className="ghost-btn decline" aria-label="Dismiss" title="Dismiss (the comment stays on the page until you resolve it there)" onClick={dismiss}><X size={13} /></button>
      </div>
      <div className="nq-form">
        {q.fields.map((f) => (
          <label key={f.key} className="nq-field">{q.fields.length > 1 && <span>{f.label}</span>}<Field f={f} v={vals[f.key] ?? ""} set={(v) => setVals((x) => ({ ...x, [f.key]: v }))} /></label>
        ))}
        <div className="nq-actions">
          <button type="button" className="ghost-btn accept" disabled={!ready || busy} onClick={submit}>{busy ? <Loader2 size={13} className="spin" /> : <Check size={13} />}Submit</button>
          {q.error && <span className="sn-err">{q.error}</span>}
        </div>
      </div>
    </div>
  );
}

/** Waiting questions as ghost forms, plus answers being applied and the latest results. `compact`: just the waiting ones (Today). */
export default function NoteQuestions({ S, compact = false }: { S: State; compact?: boolean }) {
  const [shut, setShut] = useState(false);
  const qs = S.questions ?? [];
  const waiting = qs.filter((q) => q.status === "open" || q.status === "pending").sort((a, b) => b.created - a.created);
  const working = qs.filter((q) => q.status === "answered");
  const recent = compact ? [] : qs.filter((q) => (q.status === "applied" || q.status === "task" || q.status === "failed") && (q.result?.at ?? q.answeredAt ?? 0) > Date.now() - 3 * 86400_000)
    .sort((a, b) => (b.result?.at ?? 0) - (a.result?.at ?? 0)).slice(0, 5);
  if (!waiting.length && !working.length && !recent.length) return null;
  return (
    <section className="ghosts nq">
      <button type="button" className="ghosts-head" aria-expanded={!shut} onClick={() => setShut((x) => !x)}>
        <ChevronDown size={14} className={shut ? "is-shut" : ""} />benbot has questions about your notes
        <span className="ghosts-count">{waiting.length} waiting{working.length ? ` · ${working.length} applying` : ""}</span>
      </button>
      {!shut && <>
        {waiting.map((q) => <Card key={q.id} q={q} />)}
        {working.map((q) => (
          <div key={q.id} className="nq-done"><Loader2 size={13} className="spin" /><span><b>{q.pageTitle}:</b> {ANSWER_MODEL_LABELS[q.plan]} is applying your answer to “{q.question}”</span></div>
        ))}
        {recent.map((q) => (
          <div key={q.id} className={`nq-done ${q.status === "failed" ? "is-failed" : ""}`}>
            {q.status === "failed" ? <X size={13} /> : <Check size={13} />}
            <span><b>{q.pageTitle}:</b> {q.status === "failed" ? q.error : q.result?.summary}
              {q.result && <span className="muted"> · {q.status === "task" ? "made a task for you" : ANSWER_MODEL_LABELS[q.result.model]}{q.result.tried.length > 1 ? ` (tried ${q.result.tried.map((m) => ANSWER_MODEL_LABELS[m]).join(" → ")})` : ""}</span>}
            </span>
            <a href={q.commentUrl ?? q.pageUrl} target="_blank" rel="noreferrer" aria-label="Open the page"><ArrowUpRight size={12} /></a>
          </div>
        ))}
      </>}
    </section>
  );
}
