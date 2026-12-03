// App-wide log: one JSONL file per day in data/logs/ (client console + errors via /api/log, server console + errors via
// instrumentation.ts). Read it with `npm run logs` or GET /api/log. Files older than KEEP_DAYS are deleted.
import { promises as fs } from "node:fs";
import path from "node:path";

export type LogLevel = "debug" | "log" | "info" | "warn" | "error";
export const LEVELS: LogLevel[] = ["debug", "log", "info", "warn", "error"];
export type LogEntry = {
  at: string;           // ISO time
  level: LogLevel;
  src: "client" | "server";
  msg: string;
  stack?: string;
  url?: string;         // client: the page (path + hash); server: the request path, when known
  page?: string;        // client: one id per page load, to tell tabs and reloads apart
  ctx?: Record<string, unknown>;
  n?: number;           // the same message repeated n times in a row
};

const DIR = path.join(path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json")), "logs");
const KEEP_DAYS = 14;
const MAX_MSG = 4000, MAX_STACK = 6000;

// Local date, so a day's file matches the user's day.
const day = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const fileFor = (d: string) => path.join(/*turbopackIgnore: true*/ DIR, `${d}.jsonl`);

const cut = (s: unknown, n: number) => { const t = typeof s === "string" ? s : s == null ? "" : String(s); return t.length > n ? `${t.slice(0, n)}…[+${t.length - n}]` : t; };

/** Clamp an entry from an untrusted source (the browser) to the known shape and sizes. */
export function clean(e: Partial<LogEntry>, src: LogEntry["src"]): LogEntry {
  const level = LEVELS.includes(e.level as LogLevel) ? (e.level as LogLevel) : "log";
  const at = typeof e.at === "string" && !Number.isNaN(Date.parse(e.at)) ? e.at : new Date().toISOString();
  const out: LogEntry = { at, level, src, msg: cut(e.msg, MAX_MSG) };
  if (e.stack) out.stack = cut(e.stack, MAX_STACK);
  if (e.url) out.url = cut(e.url, 300);
  if (e.page) out.page = cut(e.page, 40);
  if (typeof e.n === "number" && e.n > 1) out.n = Math.min(e.n, 1e6);
  if (e.ctx && typeof e.ctx === "object") { const c = JSON.stringify(e.ctx); if (c.length <= 2000) out.ctx = e.ctx; }
  return out;
}

// One queue per process (Next bundles this module per route and re-evaluates it on hot reload).
const G = globalThis as unknown as { __logChain?: Promise<unknown>; __logPruned?: string };
G.__logChain ??= Promise.resolve();

async function prune(today: string) {
  if (G.__logPruned === today) return;
  G.__logPruned = today;
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
  for (const f of await fs.readdir(/*turbopackIgnore: true*/ DIR).catch(() => [] as string[])) {
    const m = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(f);
    if (m && Date.parse(`${m[1]}T00:00:00`) < cutoff) await fs.unlink(path.join(/*turbopackIgnore: true*/ DIR, f)).catch(() => {});
  }
}

/** Append entries to today's file. Never throws: logging must not break the thing being logged. */
export function writeLog(entries: LogEntry[]): Promise<void> {
  if (!entries.length) return Promise.resolve();
  const run = async () => {
    const today = day();
    await fs.mkdir(/*turbopackIgnore: true*/ DIR, { recursive: true });
    await fs.appendFile(fileFor(today), entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
    await prune(today);
  };
  const p = G.__logChain!.then(run, run).catch(() => {});
  G.__logChain = p;
  return p;
}

export type LogQuery = { level?: LogLevel; src?: LogEntry["src"]; since?: string; q?: string; limit?: number; days?: number };

/** The newest entries matching the query (oldest first), from today's file and up to `days - 1` days before. */
export async function readLog({ level, src, since, q, limit = 200, days = 2 }: LogQuery = {}): Promise<LogEntry[]> {
  const min = level ? LEVELS.indexOf(level) : 0;
  const t0 = since ? Date.parse(since) : NaN;
  const needle = q?.toLowerCase();
  const out: LogEntry[] = [];
  for (let i = 0; i < Math.min(Math.max(days, 1), KEEP_DAYS) && out.length < limit; i++) {
    const text = await fs.readFile(fileFor(day(new Date(Date.now() - i * 86_400_000))), "utf8").catch(() => "");
    const lines = text.split("\n");
    for (let j = lines.length - 1; j >= 0 && out.length < limit; j--) {
      if (!lines[j]) continue;
      let e: LogEntry;
      try { e = JSON.parse(lines[j]); } catch { continue; }
      if (LEVELS.indexOf(e.level) < min || (src && e.src !== src)) continue;
      if (!Number.isNaN(t0) && Date.parse(e.at) < t0) { i = KEEP_DAYS; break; } // files are in time order: done
      if (needle && !`${e.msg}\n${e.stack ?? ""}\n${e.url ?? ""}`.toLowerCase().includes(needle)) continue;
      out.push(e);
    }
  }
  return out.reverse();
}

export const logDir = DIR;
