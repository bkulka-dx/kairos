// Client half of the app log (see lib/logStore.ts). Runs before hydration. Copies every console.* call, uncaught errors,
// unhandled rejections, failed script/style loads and failed or erroring fetches to /api/log → data/logs/. The console
// itself is unchanged. Read the log with `npm run logs` or GET /api/log.
import { errInfo, formatArgs } from "@/lib/logFormat";
import type { LogEntry, LogLevel } from "@/lib/logStore";

type Entry = Omit<LogEntry, "src">;
const page = Math.random().toString(36).slice(2, 10);
const ENDPOINT = "/api/log";
const MAX_BUF = 1000, PER_MIN = 600, MAX_BATCH_BYTES = 48_000; // keepalive bodies are capped at 64KB
// Dev-server chatter that says nothing about the app.
const NOISE = /^\[(?:HMR|Fast Refresh)\]|^Download the React DevTools/;

const origFetch = window.fetch.bind(window);
let buf: Entry[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let busy = false;        // inside our own code: don't log what logging does
let minute = 0, inMinute = 0, dropped = 0;
const DEDUPE_MS = 10_000;
const recent = new Map<string, { t: number; e: Entry }>();

const where = () => location.pathname + location.hash;

function push(level: LogLevel, msg: string, extra: Partial<Entry> = {}) {
  if (!msg || NOISE.test(msg)) return;
  const now = Date.now();
  if (Math.floor(now / 60_000) !== minute) {
    minute = Math.floor(now / 60_000); inMinute = 0;
    if (dropped) { buf.push({ at: new Date(now).toISOString(), level: "warn", msg: `[log] dropped ${dropped} entries (over ${PER_MIN}/min)`, page }); dropped = 0; }
  }
  if (++inMinute > PER_MIN) { dropped++; return; }
  // Repeats within DEDUPE_MS count on the first entry instead of adding lines (compile errors and render loops repeat a
  // lot, sometimes alternating with near-twins: [app-ssr] / [app-client], so compare with the bracketed tags removed).
  const key = `${level}|${msg.replace(/\[[\w-]+\]/g, "")}`;
  const seen = recent.get(key);
  // Only while it's still unsent (an entry already written isn't rewritten); then a new line starts the next count.
  if (seen && now - seen.t < DEDUPE_MS && buf.includes(seen.e)) { seen.e.n = (seen.e.n ?? 1) + 1; return; }
  const e: Entry = { at: new Date(now).toISOString(), level, msg, url: where(), page, ...extra };
  recent.set(key, { t: now, e });
  if (recent.size > 200) for (const [k, v] of recent) if (now - v.t >= DEDUPE_MS) recent.delete(k);
  buf.push(e);
  if (buf.length > MAX_BUF) buf.splice(0, buf.length - MAX_BUF);
  schedule(level === "error" ? 1000 : 2000);
}

function schedule(ms: number) {
  if (timer && ms >= 2000) return;
  clearTimeout(timer);
  timer = setTimeout(() => void flush(), ms);
}

/** Take a batch that fits a keepalive request. */
function take(): Entry[] {
  let size = 0, n = 0;
  while (n < buf.length && n < 200) { size += JSON.stringify(buf[n]).length + 1; if (size > MAX_BATCH_BYTES && n) break; n++; }
  return buf.splice(0, n);
}

async function flush(): Promise<void> {
  timer = undefined;
  while (buf.length) {
    const batch = take();
    try {
      const r = await origFetch(ENDPOINT, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ entries: batch }), keepalive: true });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
    } catch {
      buf = batch.concat(buf).slice(-MAX_BUF); // server away (restarting): keep them, try again later
      schedule(10_000);
      return;
    }
  }
}

// Leaving or hiding the page: send what's left with sendBeacon (survives unload).
function beacon() {
  while (buf.length) {
    const batch = take();
    if (!navigator.sendBeacon?.(ENDPOINT, new Blob([JSON.stringify({ entries: batch })], { type: "application/json" }))) { buf = batch.concat(buf); return; }
  }
}
addEventListener("pagehide", beacon);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") beacon(); });

// The browser's own console methods, before they're wrapped below: for lines this file prints itself (not re-captured).
const raw = { debug: console.debug.bind(console), info: console.info.bind(console), warn: console.warn.bind(console), error: console.error.bind(console) };

// ---- console ----
for (const m of ["debug", "log", "info", "warn", "error"] as const) {
  const orig = console[m].bind(console);
  console[m] = (...args: unknown[]) => {
    orig(...args);
    if (busy) return;
    busy = true;
    try { const { msg, stack } = formatArgs(args); push(m, msg, stack ? { stack } : {}); } catch { /* never break console */ } finally { busy = false; }
  };
}

// ---- uncaught errors, failed script/style loads ----
addEventListener("error", (e) => {
  busy = true;
  try {
    const t = e.target as HTMLElement | null;
    if (t && t !== (window as unknown) && t.tagName) {
      // Resource load failures (capture phase only). Images are skipped: missing favicons are expected and handled.
      if (t.tagName === "SCRIPT" || t.tagName === "LINK") push("error", `[load] failed to load ${t.tagName.toLowerCase()} ${(t as HTMLScriptElement).src || (t as HTMLLinkElement).href}`);
      return;
    }
    const ev = e as ErrorEvent;
    const i = errInfo(ev.error);
    push("error", `[uncaught] ${i?.msg ?? ev.message}`, { stack: i?.stack, ctx: ev.filename ? { at: `${ev.filename}:${ev.lineno}:${ev.colno}` } : undefined });
  } finally { busy = false; }
}, true);

addEventListener("unhandledrejection", (e) => {
  busy = true;
  try { const i = errInfo(e.reason); push("error", `[unhandled rejection] ${i?.msg ?? formatArgs([e.reason]).msg}`, { stack: i?.stack }); } finally { busy = false; }
});

// ---- fetch: network failures and HTTP errors ----
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
  const raw = input instanceof Request ? input.url : String(input);
  let label = raw;
  try { const u = new URL(raw, location.href); label = u.origin === location.origin ? u.pathname + u.search : u.origin + u.pathname; } catch { /* keep raw */ }
  const ours = label.startsWith(ENDPOINT);
  const t0 = performance.now();
  try {
    const res = await origFetch(input, init);
    if (!res.ok && !ours && !busy) {
      const ms = Math.round(performance.now() - t0);
      // A short look at the error body (cloned, so the caller still gets it).
      const detail = await res.clone().text().then((t) => t.slice(0, 300)).catch(() => "");
      push(res.status >= 500 ? "error" : "warn", `[fetch] ${method} ${label} → ${res.status} ${res.statusText} (${ms}ms)${detail ? ` · ${detail}` : ""}`);
    }
    return res;
  } catch (e) {
    if (!ours && !busy && (e as Error)?.name !== "AbortError") push("error", `[fetch] ${method} ${label} failed: ${(e as Error)?.message ?? e}`);
    throw e;
  }
};

// ---- navigation: every link click and window.open (for "links open in a new tab" style bugs) ----
const desc = (el: Element | null) => {
  if (!el) return "?";
  const cls = typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 3).join(".")}` : "";
  return `<${el.tagName.toLowerCase()}${cls}>`;
};
let lastClick: { at: number; what: string } | undefined;
/** A navigation trace: into the app log and the DevTools console (link clicks at Info, other clicks at Verbose). */
const nav = (level: "debug" | "info", msg: string, extra: Partial<Entry> = {}) => {
  push(level, `[nav] ${msg}`, extra);
  raw[level]("%c[nav]%c " + msg, "color:#0c66e4;font-weight:600", "");
};
for (const type of ["click", "auxclick"] as const) {
  // Registered before the app mounts, so this runs ahead of every app handler (same window/capture phase, added first).
  addEventListener(type, (e) => {
    const t = e.target as Element | null;
    const a = t?.closest?.("a[href]") as HTMLAnchorElement | null;
    const keys = ["meta", "ctrl", "alt", "shift"].filter((k) => (e as unknown as Record<string, boolean>)[`${k}Key`]).join("+");
    const what = `${type}${e.button ? ` button ${e.button}` : ""}${keys ? ` ${keys}` : ""} on ${desc(t)}`;
    lastClick = { at: Date.now(), what };
    if (!a) {
      // Every click, so "nothing logged" can be told apart from "clicks aren't links" (composedPath sees into shadow DOM).
      const inner = (e.composedPath?.() ?? []).find((n) => n instanceof HTMLAnchorElement && n.href) as HTMLAnchorElement | undefined;
      nav("debug", `${what}${inner ? ` → <a href="${inner.href}"> inside a shadow root` : " (not a link)"}`);
      return;
    }
    const info = `${what} → <a href="${a.href}"${a.target ? ` target="${a.target}"` : ""}>`;
    // After every handler has run: did anything take it over, or does the browser follow the link itself?
    setTimeout(() => nav("info", `${info} · ${e.defaultPrevented ? "handled by the app" : "NOT handled: the browser follows it"}`), 0);
  }, true);
}
const origOpen = window.open.bind(window);
window.open = (url?: string | URL, target?: string, features?: string) => {
  const recent = lastClick && Date.now() - lastClick.at < 1000 ? ` · after ${lastClick.what}` : "";
  nav("info", `window.open(${String(url ?? "")}, ${target ?? "(no target)"})${recent}`, { stack: new Error("window.open").stack });
  return origOpen(url, target, features);
};

const framed = (() => { try { return window.top !== window; } catch { return true; } })();
const standalone = matchMedia("(display-mode: standalone)").matches || matchMedia("(display-mode: window-controls-overlay)").matches;
push("info", `[client] page loaded · ${innerWidth}×${innerHeight}${framed ? " · IN A FRAME" : ""}${standalone ? " · installed-app window" : ""}`,
  { ctx: { ua: navigator.userAgent, ...(framed && { referrer: document.referrer || null }) } });

// For poking at it from devtools: __appLog.flush(), __appLog.page.
(window as unknown as { __appLog: unknown }).__appLog = { page, flush, pending: () => buf.length };
