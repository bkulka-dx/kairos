// Server half of the app log (see lib/logStore.ts): mirrors console.* to data/logs/, plus uncaught exceptions, unhandled
// rejections and Next's onRequestError. Console output is unchanged; this only copies it. Installed by instrumentation.ts.
import { formatArgs, errInfo } from "./logFormat";
import { writeLog, type LogEntry, type LogLevel } from "./logStore";

const G = globalThis as unknown as { __serverLog?: boolean };
const METHODS: LogLevel[] = ["debug", "log", "info", "warn", "error"];
// Next's own per-request access lines ("GET /api/state 200 in 12ms") and compile chatter: noise in a log file.
const NOISE = /^\s*(?:(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) \/\S* \d{3} in |[○✓⨯]? ?Compil(?:ing|ed)\b|\[?Fast Refresh\]?)/;
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*m/g;

let buf: LogEntry[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
const flush = () => { timer = undefined; const b = buf; buf = []; return writeLog(b); };

export function serverLog(level: LogLevel, msg: string, extra: Partial<LogEntry> = {}) {
  const last = buf[buf.length - 1];
  if (last && last.level === level && last.msg === msg && !extra.stack) { last.n = (last.n ?? 1) + 1; return; }
  buf.push({ at: new Date().toISOString(), level, src: "server", msg, ...extra });
  if (level === "error" || buf.length >= 50) { clearTimeout(timer); void flush(); }
  else timer ??= setTimeout(flush, 300);
}

export function installServerLog() {
  if (G.__serverLog) return; // once per process (instrumentation can be re-evaluated in dev)
  G.__serverLog = true;
  for (const m of METHODS) {
    const orig = console[m].bind(console);
    console[m] = (...args: unknown[]) => {
      orig(...args);
      try {
        const { msg, stack } = formatArgs(args);
        const text = msg.replace(ANSI, "");
        if (!text || NOISE.test(text)) return;
        serverLog(m, text, stack ? { stack: stack.replace(ANSI, "") } : {});
      } catch { /* never let logging break a console call */ }
    };
  }
  // Monitor only: doesn't change whether the process crashes. Next installs its own rejection handler.
  process.on("uncaughtExceptionMonitor", (e, origin) => { const i = errInfo(e); serverLog("error", `[uncaught ${origin}] ${i?.msg ?? String(e)}`, { stack: i?.stack }); void flush(); });
  process.on("unhandledRejection", (e) => { const i = errInfo(e); serverLog("error", `[unhandled rejection] ${i?.msg ?? String(e)}`, { stack: i?.stack }); });
  process.on("warning", (w) => serverLog("warn", `[process] ${w.name}: ${w.message}`));
  process.on("beforeExit", () => { void flush(); });
  serverLog("info", `[server] started · pid ${process.pid} · ${process.env.NODE_ENV}`);
}

/** Next's onRequestError: errors thrown by route handlers, server components and actions. */
export async function logRequestError(err: unknown, req: { path: string; method: string }, ctx: { routePath: string; routeType: string; renderSource?: string }) {
  const i = errInfo(err);
  const digest = err && typeof err === "object" && "digest" in err ? String((err as { digest: unknown }).digest) : undefined;
  serverLog("error", `[request] ${req.method} ${req.path} → ${i?.msg ?? String(err)}`, {
    stack: i?.stack, url: req.path, ctx: { route: ctx.routePath, type: ctx.routeType, ...(ctx.renderSource && { render: ctx.renderSource }), ...(digest && { digest }) },
  });
  await flush();
}
