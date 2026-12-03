"use client";
import { useEffect, useState } from "react";
import { CircleCheck, CircleDashed, Download, Send } from "lucide-react";

type Imp = { enabled: boolean; time: string; skipWeekends: boolean; running: boolean; lastRun?: string; lastError?: string; lastErrorAt?: string;
  progress?: string; last?: { at: string; found: number; open?: number; mine?: number; created: number; updated: number; closed: number; reopened: number; note?: string } };
type Status = { digest: boolean; digestTime: string; skipWeekends: boolean; lastDigest?: string; lastError?: string };

/** Slack integration status and actions (daily digest, CE ticket sync), for the Settings page. Slack is read through the claude.ai connector. */
export default function SlackPanel() {
  const [st, setSt] = useState<Status | null>(null);
  const [imp, setImp] = useState<Imp | null>(null);
  const [msg, setMsg] = useState("");
  const [impMsg, setImpMsg] = useState("");
  const refresh = () => {
    fetch("/api/slack").then((r) => r.json()).then(setSt).catch(() => setMsg("Couldn't reach the server."));
    fetch("/api/tickets").then((r) => r.json()).then(setImp).catch(() => {});
  };
  const runImport = async () => {
    setImpMsg("Syncing — Claude is reading #ce-postsales-recap and #customerengineering (a minute or two; longer the first time)…");
    try {
      const r = await fetch("/api/tickets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "import" }) });
      window.dispatchEvent(new Event("tasks:jobs")); // the nav's job indicator polls now
      const j = await r.json().catch(() => ({}));
      setImpMsg(j.ok ? `Synced ✓ ${j.result.open ?? j.result.found} open (${j.result.mine ?? 0} mine) · ${j.result.created} new · ${j.result.closed} closed` : j.error || `Sync failed (HTTP ${r.status}).`);
    } catch { setImpMsg("Couldn't reach the server."); }
    refresh();
  };
  const impSub = (i: Imp) => {
    if (!i.enabled) return "Daily sync off (DAILY_SYNC=off in .env.local)";
    const when = `Daily sync at ${i.time}`;
    if (i.running) return `${when} · ${i.progress ?? "running now…"}`;
    if (i.lastError && (!i.last || (i.lastErrorAt ?? "") > i.last.at)) return `${when} · last run failed: ${i.lastError}`;
    return i.last ? `${when} · ${i.last.open ?? i.last.found} open (${i.last.mine ?? 0} mine), ${i.last.created} new on ${new Date(i.last.at).toLocaleDateString()}` : `${when} · not run yet`;
  };
  const send = async () => {
    setMsg("Sending…");
    try {
      const r = await fetch("/api/slack", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "digest" }) });
      const j = await r.json().catch(() => ({}));
      setMsg(j.ok ? "Digest sent ✓" : j.error || `Couldn't send the digest (HTTP ${r.status}).`);
    } catch { setMsg("Couldn't reach the server."); }
    refresh();
  };
  const Row = ({ on, title, sub }: { on: boolean; title: string; sub: string }) => (
    <div className="slack-row">{on ? <CircleCheck size={15} className="ok" /> : <CircleDashed size={15} className="muted" />}<div><strong>{title}</strong><span>{sub}</span></div></div>
  );
  useEffect(refresh, []);
  return (
    <div className="slack-panel">
        {!st ? <p className="slack-note">Loading…</p> : <>
          <Row on={st.digest} title="Daily digest"
            sub={st.digest ? `Posts at ${st.digestTime}${st.skipWeekends ? " on weekdays" : " daily"}${st.lastDigest ? ` · last sent ${st.lastDigest}` : ""}` : "Set SLACK_WEBHOOK_URL in .env.local"} />
          {st.digest && <button type="button" className="btn-primary slack-send" onClick={send}><Send size={13} />Send digest now</button>}
          {(msg || st.lastError) && <p className="slack-note">{msg || st.lastError}</p>}
          {imp && <>
            <Row on={imp.enabled} title="CE tickets (#customerengineering + #ce-postsales-recap)" sub={impSub(imp)} />
            <button type="button" className="btn-primary slack-send" disabled={imp.running || impMsg.startsWith("Syncing")} onClick={runImport}><Download size={13} />Sync now</button>
            {impMsg && <p className="slack-note">{impMsg}</p>}
          </>}
        </>}
    </div>
  );
}
