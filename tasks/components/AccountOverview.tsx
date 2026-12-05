"use client";
// The account overview (lib/accountOverview.ts): an editable brief of the most important things about the account, on the right of the
// account page when there's room. Claude Opus writes the first version; Haiku and Sonnet keep it current as the account changes.
// Ben can edit it; his edits save as he types and the models keep them.
import { useCallback, useEffect, useRef, useState } from "react";
import { History, Loader2, RefreshCw, ScrollText, Sparkles } from "lucide-react";
import RichEditor from "./RichEditor";
import { dialog } from "./Feedback";
import type { Overview, OverviewStatus } from "@/lib/accountOverview";

const MODEL_LABEL = { opus: "Opus", sonnet: "Sonnet", haiku: "Haiku", you: "you" } as const;
const ago = (iso?: string) => {
  if (!iso) return "";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

type Got = { overview: Omit<Overview, "basis">; status: OverviewStatus };

export default function AccountOverview({ accountId }: { accountId: string }) {
  const [got, setGot] = useState<Got | null>(null);
  const [err, setErr] = useState("");
  const [showLog, setShowLog] = useState(false);
  const saveT = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<string | null>(null);

  const load = useCallback(() => fetch(`/api/overview?account=${encodeURIComponent(accountId)}`, { cache: "no-store" })
    .then((r) => r.json()).then((j) => { if (j.error) throw new Error(j.error); setGot(j); setErr(""); return j as Got; })
    .catch((e) => { setErr(e.message); return null; }), [accountId]);

  useEffect(() => { void load(); }, [load]);
  // Poll while a model is writing (and now and then otherwise, so an update made elsewhere shows up).
  const running = !!got?.status.running;
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible" && !pending.current) void load(); }, running ? 3000 : 60_000);
    return () => clearInterval(t);
  }, [load, running]);

  const flush = useCallback(() => {
    if (saveT.current) { clearTimeout(saveT.current); saveT.current = null; }
    const html = pending.current;
    if (html == null) return;
    pending.current = null;
    void fetch("/api/overview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "save", account: accountId, html }), keepalive: true })
      .then((r) => r.json()).then((j) => { if (j.error) throw new Error(j.error); setGot((g) => (g ? { ...g, overview: j.overview } : g)); })
      .catch((e) => setErr(`Couldn't save: ${e.message}`));
  }, [accountId]);
  useEffect(() => flush, [flush]); // save on leaving the account

  const edit = (html: string) => {
    pending.current = html;
    if (saveT.current) clearTimeout(saveT.current);
    saveT.current = setTimeout(flush, 1200);
  };
  const run = (action: "refresh" | "rebuild") => {
    flush();
    setGot((g) => (g ? { ...g, status: { running: true, model: action === "rebuild" || !g.overview.html ? "opus" : undefined } } : g));
    void fetch("/api/overview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, account: accountId }) })
      .then((r) => r.json()).then((j) => { if (j.error) throw new Error(j.error); return load(); }).catch((e) => setErr(e.message));
  };

  const o = got?.overview, st = got?.status;
  const empty = !!got && !o?.html;
  const meta = o?.at ? `Updated ${ago(o.at)} by ${MODEL_LABEL[o.by ?? "you"]}` : "";

  return (
    <aside className="acct-overview section" aria-label="Account overview">
      <h3>
        <ScrollText size={15} />Account overview
        <span className="acct-ov-tools">
          {o?.history?.length ? <button type="button" className="icon-btn" aria-label="History" data-tip="History" onClick={() => setShowLog((v) => !v)}><History size={14} /></button> : null}
          {!empty && <button type="button" className="icon-btn" aria-label="Refresh" data-tip="Update from what changed (Haiku or Sonnet)" disabled={running} onClick={() => run("refresh")}><RefreshCw size={14} /></button>}
          {!empty && <button type="button" className="icon-btn" aria-label="Rebuild with Opus" data-tip="Rebuild from everything (Opus)" disabled={running}
            onClick={async () => { if (await dialog.confirm("Rebuild the overview with Opus?", { body: "It's rewritten from everything Tasks has on the account. Edits you made that aren't anywhere else are lost (the History list keeps a record of the change, not the text).", okLabel: "Rebuild" })) run("rebuild"); }}><Sparkles size={14} /></button>}
        </span>
      </h3>
      <p className="acct-ov-meta muted">
        {running ? <><Loader2 size={12} className="spin" /> {st?.model ? `${MODEL_LABEL[st.model]} is updating…` : "Updating…"}</>
          : st?.error ? <span className="danger">Last update failed: {st.error}</span>
          : st?.queuedAt ? <>{meta}{meta && " · "}update queued</>
          : meta}
      </p>
      {showLog && o?.history && (
        <ul className="acct-ov-log">{o.history.map((h, i) => <li key={i}><span className="muted">{ago(h.at)} · {MODEL_LABEL[h.by]}</span> {h.note}</li>)}</ul>
      )}
      {err && <p className="danger">{err}</p>}
      {!got ? <p className="muted">Loading…</p>
        : empty && !running ? (
          <div className="acct-ov-empty">
            <p className="muted">No overview yet. Claude Opus reads everything Tasks has on this account (tasks, tickets, notes, people, DX) and writes a one-screen brief. Haiku and Sonnet keep it current after that.</p>
            <button type="button" className="btn-primary" onClick={() => run("refresh")}><Sparkles size={14} />Generate with Opus</button>
          </div>
        ) : empty ? <p className="muted">Opus is reading the account…</p>
        : <RichEditor key={`${accountId}:${o?.writtenAt ?? ""}`} value={o?.html ?? ""} variant="compact" placeholder="The most important things about this account…" onChange={edit} />}
    </aside>
  );
}
