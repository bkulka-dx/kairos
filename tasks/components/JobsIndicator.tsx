"use client";
// Background jobs in the nav: a running job shows a live elapsed timer; otherwise, when the next one runs.
// Click for every job: running (elapsed + progress), scheduled (when), and how the last run went.
import { useEffect, useRef, useState } from "react";
import { CircleAlert, CircleCheck, Clock3, LoaderCircle } from "lucide-react";
import type { Job } from "@/lib/jobs";

const elapsed = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
};
const clock = (d: Date) => d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
/** "in 4 min", "today 6:00 PM", "tomorrow 6:00 AM", "Fri 6:00 AM". */
function when(at: number, now: number) {
  const mins = Math.round((at - now) / 60_000);
  if (mins <= 1) return "any moment";
  if (mins < 60) return `in ${mins} min`;
  const d = new Date(at), today = new Date(now);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(today)) / 86_400_000);
  return `${diff === 0 ? "today" : diff === 1 ? "tomorrow" : d.toLocaleDateString(undefined, { weekday: "short" })} ${clock(d)}`;
}
function ago(iso: string, now: number) {
  const mins = Math.round((now - Date.parse(iso)) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  return h < 24 ? `${h} h ago` : new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export default function JobsIndicator({ collapsed = false }: { collapsed?: boolean }) {
  const [list, setList] = useState<Job[]>([]);
  const [skew, setSkew] = useState(0); // server clock − browser clock
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; bottom: number }>({ left: 0, bottom: 0 });
  const root = useRef<HTMLDivElement>(null);
  const running = list.filter((j) => j.running);

  // Poll quickly while something runs, slowly otherwise.
  useEffect(() => {
    let alive = true, t: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const r = await fetch("/api/jobs", { cache: "no-store" });
        const d = (await r.json()) as { now: number; jobs: Job[] };
        if (!alive) return;
        setList(d.jobs); setSkew(d.now - Date.now());
        t = setTimeout(load, d.jobs.some((j) => j.running) ? 3000 : 30_000);
      } catch { if (alive) t = setTimeout(load, 30_000); }
    };
    load();
    const wake = () => { clearTimeout(t); load(); };
    window.addEventListener("tasks:jobs", wake); // fired when the app starts a sync
    window.addEventListener("focus", wake);
    return () => { alive = false; clearTimeout(t); window.removeEventListener("tasks:jobs", wake); window.removeEventListener("focus", wake); };
  }, []);
  // Tick every second while running (elapsed), every 30 s otherwise ("in 4 min").
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), running.length ? 1000 : 30_000);
    return () => clearInterval(iv);
  }, [running.length]);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", off); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", off); document.removeEventListener("keydown", esc); };
  }, [open]);

  if (!list.length) return null;
  const t = now + skew;
  const next = list.filter((j) => !j.running && j.nextAt).sort((a, b) => a.nextAt! - b.nextAt!)[0];
  const first = running[0];
  const failed = !running.length && list.some((j) => j.lastOk === false);
  const summary = first
    ? `${first.name}${running.length > 1 ? ` +${running.length - 1}` : ""}${first.startedAt ? ` · ${elapsed(t - first.startedAt)}` : ""}`
    : next ? `Next sync ${when(next.nextAt!, t)}` : "No syncs scheduled";

  return (
    <div className={`jobs ${open ? "is-open" : ""}`} ref={root}>
      <button type="button" className={`jobs-pill ${running.length ? "is-running" : ""} ${failed ? "is-failed" : ""}`} onClick={(e) => {
          // Fixed to the viewport: the nav scrolls (and is narrow as a rail), so an absolute popover would be clipped.
          const r = e.currentTarget.getBoundingClientRect();
          setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - 328)), bottom: window.innerHeight - r.top + 6 });
          setOpen(!open);
        }}
        aria-expanded={open} aria-label={`Background jobs: ${summary}`} data-tip={collapsed || !open ? summary : undefined}>
        {running.length ? <LoaderCircle size={14} className="spin" /> : failed ? <CircleAlert size={14} /> : <Clock3 size={14} />}
        <span className="jobs-text">{summary}</span>
      </button>
      {open && (
        <div className="jobs-pop" role="dialog" aria-label="Background jobs" style={pos}>
          <div className="jobs-head">Background jobs</div>
          {list.map((j) => (
            <div key={j.id} className={`job ${j.running ? "is-running" : ""}`}>
              <span className="job-ic">{j.running ? <LoaderCircle size={14} className="spin" /> : j.lastOk === false ? <CircleAlert size={14} className="bad" /> : j.lastAt ? <CircleCheck size={14} className="good" /> : <Clock3 size={14} />}</span>
              <div className="job-main">
                <div className="job-top">
                  <span className="job-name">{j.name}</span>
                  <span className="job-when">
                    {j.running ? (j.startedAt ? `Running · ${elapsed(t - j.startedAt)}` : "Running")
                      : j.nextAt ? `Runs ${when(j.nextAt, t)}` : j.schedule ?? ""}
                  </span>
                </div>
                {j.running && j.progress && <div className="job-sub">{j.progress}</div>}
                {!j.running && j.schedule && j.nextAt && <div className="job-sub">{j.schedule}</div>}
                {j.lastAt && <div className={`job-sub ${j.lastOk === false ? "bad" : ""}`}>Last run {ago(j.lastAt, t)}{j.lastSummary ? ` · ${j.lastSummary}` : ""}</div>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
