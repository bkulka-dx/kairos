// Background jobs at a glance (server only): what's running (and since when), and when each runs next.
// The CE import, Gmail and Google Calendar syncs have no timer of their own: they run inside the daily sync.
import { dailyStatus } from "./daily";
import { gmailStatus } from "./gmail";
import { notesStatus } from "./notes";
import { docsStatus } from "./docSync";
import { syncStatus } from "./gcal";
import { importStatus } from "./tickets";
import { startedAt } from "./jobClock";
import { transcriptStatus } from "./transcript";
import { addDays } from "./model";

export type Job = {
  id: string; name: string; running: boolean;
  startedAt?: number; progress?: string;
  /** When it runs next (epoch ms), and how that's decided. */
  nextAt?: number; schedule?: string;
  lastAt?: string; lastOk?: boolean; lastSummary?: string;
};

type G = { __dailyRunning?: unknown; __dailyStatusOnly?: boolean; __syncRunning?: "all" | "slack" | "google" | "notes"; __linkBusy?: boolean; __linkQueue?: Set<string> };
const g = globalThis as unknown as G;

/** Next time the daily sync fires: today at `time` if it hasn't run yet, else tomorrow. Its timer checks every minute. */
function nextDaily(time: string, lastRun?: string) {
  const [h, m] = time.split(":").map(Number);
  const at = new Date(); at.setHours(h, m, 0, 0);
  const ranToday = lastRun === addDays(0);
  if (ranToday) at.setDate(at.getDate() + 1);
  else if (Date.now() > at.getTime()) return Date.now() + 60_000; // due: the next minute's check picks it up
  return at.getTime();
}

const SYNC_NAMES = { all: "Full sync", slack: "Slack sync", google: "Google sync", notes: "Notes sync" } as const;

export async function jobs(): Promise<Job[]> {
  const [d, ce, gm, gc, nt] = await Promise.all([dailyStatus(), importStatus(), gmailStatus(), syncStatus(), notesStatus()]);
  const daily = d as Awaited<ReturnType<typeof dailyStatus>> & { lastRun?: string; last?: { at: string; report?: string }; lastError?: string; lastErrorAt?: string };
  const dailyNext = daily.enabled ? nextDaily(daily.time, daily.lastRun) : undefined;
  const withDaily = daily.enabled ? `With the daily sync at ${daily.time}` : "Daily sync is off";
  const out: Job[] = [];

  const manual = g.__syncRunning;
  const dailyRunning = !!g.__dailyRunning && !g.__dailyStatusOnly;
  const lastSync = daily.sync?.last;
  out.push({
    id: "daily", name: manual ? SYNC_NAMES[manual] : "Daily sync", running: dailyRunning || !!manual,
    startedAt: manual ? startedAt("sync") : startedAt("daily"),
    nextAt: dailyNext, schedule: daily.enabled ? `Every day at ${daily.time}` : "Off",
    ...(lastSync && (!daily.last || lastSync.at > daily.last.at)
      ? { lastAt: lastSync.at, lastOk: lastSync.ok, lastSummary: `${SYNC_NAMES[lastSync.kind]}: ${lastSync.summary}` }
      : daily.lastErrorAt && (!daily.last || daily.lastErrorAt > daily.last.at)
        ? { lastAt: daily.lastErrorAt, lastOk: false, lastSummary: daily.lastError }
        : daily.last ? { lastAt: daily.last.at, lastOk: true } : {}),
  });

  const c = ce as typeof ce & { progress?: string; last?: { at: string; found: number; created: number; closed: number }; lastError?: string; lastErrorAt?: string };
  out.push({
    id: "ce", name: "CE ticket import", running: !!c.running, startedAt: startedAt("ce"), progress: c.progress,
    nextAt: c.enabled ? dailyNext : undefined, schedule: c.enabled ? withDaily : "Off",
    ...(c.lastErrorAt && (!c.last || c.lastErrorAt > c.last.at) ? { lastAt: c.lastErrorAt, lastOk: false, lastSummary: c.lastError }
      : c.last ? { lastAt: c.last.at, lastOk: true, lastSummary: `${c.last.found} found · ${c.last.created} new · ${c.last.closed} closed` } : {}),
  });

  const m = gm as typeof gm & { last?: { at: string; threadsSeen: number; suggested: number }; lastError?: string; lastErrorAt?: string };
  out.push({
    id: "gmail", name: "Gmail", running: !!m.running, startedAt: startedAt("gmail"),
    nextAt: m.enabled ? dailyNext : undefined, schedule: m.enabled ? withDaily : "Off",
    ...(m.lastErrorAt && (!m.last || m.lastErrorAt > m.last.at) ? { lastAt: m.lastErrorAt, lastOk: false, lastSummary: m.lastError }
      : m.last ? { lastAt: m.last.at, lastOk: true, lastSummary: `${m.last.threadsSeen} threads · ${m.last.suggested} suggested` } : {}),
  });

  const cal = gc as typeof gc & { last?: { at: string; meetings: number; created: number; updated: number }; lastError?: string; lastErrorAt?: string };
  out.push({
    id: "gcal", name: "Google Calendar", running: !!cal.running, startedAt: startedAt("gcal"),
    nextAt: dailyNext, schedule: withDaily,
    ...(cal.lastErrorAt && (!cal.last || cal.lastErrorAt > cal.last.at) ? { lastAt: cal.lastErrorAt, lastOk: false, lastSummary: cal.lastError }
      : cal.last ? { lastAt: cal.last.at, lastOk: true, lastSummary: `${cal.last.meetings} meetings · ${cal.last.created} new · ${cal.last.updated} changed` } : {}),
  });

  const n = nt as typeof nt & { last?: { at: string; pages: number; read: number; suggested: number }; lastError?: string; lastErrorAt?: string };
  out.push({
    id: "notes", name: "Confluence notes", running: !!n.running, startedAt: startedAt("notes"),
    nextAt: n.enabled ? dailyNext : undefined, schedule: n.enabled ? withDaily : "Off",
    ...(n.lastErrorAt && (!n.last || n.lastErrorAt > n.last.at) ? { lastAt: n.lastErrorAt, lastOk: false, lastSummary: n.lastError }
      : n.last ? { lastAt: n.last.at, lastOk: true, lastSummary: `${n.last.pages} pages · ${n.last.read} read · ${n.last.suggested} suggested` } : {}),
  });

  const ds = await docsStatus();
  if (ds.notes) {
    const lasts = Object.values(ds.last).filter(Boolean) as { at: string; error?: string; result?: { wrote: number; created: number; conflicts: number; errors: number } }[];
    const latest = lasts.sort((a, b) => b.at.localeCompare(a.at))[0];
    out.push({
      id: "docs", name: "Synced docs", running: !!ds.running, startedAt: startedAt("docs"),
      nextAt: ds.enabled ? dailyNext : undefined, schedule: ds.enabled ? withDaily : "Off",
      ...(latest && { lastAt: latest.at, lastOk: !latest.error && !latest.result?.errors,
        lastSummary: latest.error ?? `${(latest.result?.wrote ?? 0) + (latest.result?.created ?? 0)} copies updated · ${latest.result?.conflicts ?? 0} conflicts · ${latest.result?.errors ?? 0} errors` }),
    });
  }

  const tr = transcriptStatus();
  if (tr.running || tr.last) {
    out.push({ id: "transcript", name: "Transcript analysis", running: tr.running > 0, startedAt: startedAt("transcript"),
      ...(tr.running > 1 && { progress: `${tr.running} transcripts` }), schedule: "When you add a transcription",
      ...(tr.last && { lastAt: tr.last.at, lastOk: !tr.last.error, lastSummary: tr.last.error ?? `${tr.last.meeting}: ${tr.last.suggested} suggested` }) });
  }

  const queued = g.__linkQueue?.size ?? 0;
  if (g.__linkBusy || queued) {
    out.push({ id: "links", name: "Link titles", running: !!g.__linkBusy, startedAt: startedAt("links"), progress: queued ? `${queued} more queued` : undefined,
      ...(!g.__linkBusy && { nextAt: Date.now() + 1500, schedule: "Batched every couple of seconds" }) });
  }
  return out;
}
