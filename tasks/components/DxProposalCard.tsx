"use client";
// Approval card for a staged DX change (show_dx_proposal in benbot, and the account DX panel's Changes list).
// Approve runs it in the customer's DX instance via POST /api/dx { action: "apply" } — the only way a DX write happens.
import { useEffect, useState } from "react";
import { Check, GitPullRequestArrow, TriangleAlert, X } from "lucide-react";
import type { RendererProps } from "benbot/react";

export type DxProposalView = {
  id: string; account: string; command: string; arg?: string; reason: string; destructive: boolean;
  createdAt: number; diff: string; status: "pending" | "applied" | "rejected" | "failed" | "stale"; error?: string; decidedAt?: number;
};
type In = { proposal_id: string };
type Out = { status: DxProposalView["status"]; error?: string };

const LABEL: Record<DxProposalView["status"], string> = { pending: "Waiting for approval", applied: "Applied in DX", rejected: "Rejected", failed: "Failed", stale: "Out of date" };

async function call(action: "apply" | "reject", id: string, confirmDestructive = false) {
  const r = await fetch("/api/dx", {
    method: "POST", headers: { "content-type": "application/json", "x-dx-approve": "1" },
    body: JSON.stringify({ action, id, confirmDestructive }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j.proposal as DxProposalView;
}

export function DxProposal({ id, onDecided }: { id: string; onDecided?: (p: DxProposalView) => void }) {
  const [p, setP] = useState<DxProposalView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let live = true;
    fetch(`/api/dx?proposal=${encodeURIComponent(id)}`).then(async (r) => {
      const j = await r.json();
      if (!live) return;
      if (r.ok) setP(j); else setErr(j.error ?? "Couldn't load this change.");
    }).catch((e) => live && setErr(String(e)));
    return () => { live = false; };
  }, [id]);

  const act = async (action: "apply" | "reject") => {
    if (!p) return;
    setBusy(true); setErr(null);
    try { const next = await call(action, p.id, sure); setP(next); onDecided?.(next); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  if (!p) return <div className="bb-card dx-prop">{err ? <div className="dx-prop-err">{err}</div> : <div className="bb-meta">Loading DX change…</div>}</div>;
  const pending = p.status === "pending";
  return (
    <div className={`bb-card dx-prop is-${p.status}`}>
      <div className="bb-card-title"><GitPullRequestArrow size={14} /><span>DX change · {p.account}</span><span className="bb-card-extra">{LABEL[p.status]}</span></div>
      <div className="dx-prop-cmd"><code>dx {p.command}{p.arg ? ` ${p.arg}` : ""}</code>{p.destructive && <span className="dx-prop-danger"><TriangleAlert size={12} />deletes or replaces data</span>}</div>
      <p className="dx-prop-reason">{p.reason}</p>
      <button type="button" className="bb-btn dx-prop-toggle" onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"} details</button>
      {open && <pre className="dx-prop-diff">{p.diff}</pre>}
      {p.error && <div className="dx-prop-err">{p.error}</div>}
      {err && <div className="dx-prop-err">{err}</div>}
      {pending && (
        <>
          {p.destructive && <label className="dx-prop-sure"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> I understand this deletes or replaces data in {p.account}’s DX</label>}
          <div className="bb-actions">
            <button type="button" className="bb-btn" disabled={busy} onClick={() => act("reject")}><X size={14} />Reject</button>
            <button type="button" className="bb-btn primary" disabled={busy || (p.destructive && !sure)} onClick={() => act("apply")}><Check size={14} />{busy ? "Applying…" : "Approve & apply"}</button>
          </div>
        </>
      )}
    </div>
  );
}

/** benbot renderer for show_dx_proposal. Interactive: the decision goes back to the model as the next message. */
export function DxProposalCard({ data, response, respond }: RendererProps<In, Out>) {
  return <DxProposal id={data.proposal_id} onDecided={(p) => {
    if (!response && respond) respond({ status: p.status, error: p.error }, p.status === "applied" ? "I approved the DX change; it was applied." : p.status === "rejected" ? "I rejected the DX change." : `The DX change ended as ${p.status}${p.error ? `: ${p.error}` : ""}.`);
  }} />;
}
