"use client";
// Sync combo button in the page header: "Sync all" runs /daily-sync (Slack, Google, then Confluence notes); the menu runs one part.
// Runs happen in the background on the server (POST /api/daily { action: "start" }); we poll GET /api/daily for progress.
// The task list refreshes on its own: the store polls the server for new state.
import { useEffect, useRef, useState } from "react";
import { CalendarDays, ChevronDown, MessageSquare, NotebookPen, RefreshCw } from "lucide-react";

type Kind = "all" | "slack" | "google" | "notes";
type Outcome = { kind: Kind; at: string; ok: boolean; summary: string };
type Status = { sync?: { running?: Kind; last?: Outcome } };

const NAMES: Record<Kind, string> = { all: "Sync all", slack: "Slack sync", google: "Google sync", notes: "Notes sync" };
const BUSY: Record<Kind, string> = { all: "Syncing all…", slack: "Syncing Slack…", google: "Syncing Google…", notes: "Syncing notes…" };

export default function SyncButton() {
  const [running, setRunning] = useState<Kind | undefined>();
  const [last, setLast] = useState<Outcome | undefined>();
  const [err, setErr] = useState("");
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const refresh = () => fetch("/api/daily", { cache: "no-store" }).then((r) => r.json() as Promise<Status>)
    .then((s) => { setRunning(s.sync?.running); setLast(s.sync?.last); }).catch(() => {});

  // Poll quickly while a sync runs, slowly otherwise (picks up the 06:00 run too).
  useEffect(() => {
    refresh();
    const iv = setInterval(refresh, running ? 2500 : 30000);
    return () => clearInterval(iv);
  }, [running]);

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [open]);

  const start = async (kind: Kind) => {
    setOpen(false); setErr("");
    try {
      const r = await fetch("/api/daily", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "start", kind }) });
      window.dispatchEvent(new Event("tasks:jobs")); // the nav's job indicator polls now
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.error || `Couldn't start the sync (HTTP ${r.status}).`); return; }
      setRunning(j.started ? kind : j.running);
      if (!j.started) setErr(`${NAMES[j.running as Kind] ?? "A sync"} is already running.`);
    } catch { setErr("Couldn't reach the server."); }
  };

  const tip = err || (running ? BUSY[running]
    : last ? `${NAMES[last.kind]} ${last.ok ? "finished" : "failed"} ${new Date(last.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}: ${last.summary}`
    : "Sync Slack (CE requests, people), Google (meetings, email) and Confluence notes");
  const failed = !!err || (!running && last && !last.ok);

  return (
    <div className={`sync-combo menu ${failed ? "is-failed" : ""}`} ref={ref}>
      <button type="button" className="tbtn sync-main" disabled={!!running} onClick={() => start("all")} data-tip={tip} aria-label={running ? BUSY[running] : "Sync all"}>
        <RefreshCw size={14} className={running ? "spin" : ""} /><span>{running ? BUSY[running] : "Sync all"}</span>
      </button>
      <button type="button" className="tbtn sync-caret" disabled={!!running} aria-haspopup="menu" aria-expanded={open} aria-label="More sync options" onClick={() => setOpen(!open)}>
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="menu-panel align-right" role="menu">
          <button type="button" role="menuitem" className="menu-opt" onClick={() => start("google")}>
            <span className="menu-opt-label"><CalendarDays size={14} />Google sync</span>
          </button>
          <button type="button" role="menuitem" className="menu-opt" onClick={() => start("slack")}>
            <span className="menu-opt-label"><MessageSquare size={14} />Slack sync</span>
          </button>
          <button type="button" role="menuitem" className="menu-opt" onClick={() => start("notes")}>
            <span className="menu-opt-label"><NotebookPen size={14} />Notes sync</span>
          </button>
        </div>
      )}
    </div>
  );
}
