import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { isLocal, localOnly } from "@/lib/localOnly";

// Each attempt is appended here (host, origin, result), so "links don't open" can be traced to the click, the guard or `open`.
const LOG = path.join(path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json")), "open-log.jsonl");
const log = (entry: Record<string, unknown>) =>
  fs.appendFile(/*turbopackIgnore: true*/ LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n").catch(() => {});

/** POST { url } — open an http(s) link in Google Chrome on this machine (any click on a link chip). macOS, local only. */
export async function POST(req: Request) {
  const who = { host: req.headers.get("host"), origin: req.headers.get("origin"), ua: req.headers.get("user-agent")?.slice(0, 120) };
  if (!isLocal(req)) { await log({ ...who, result: "refused: not local" }); return localOnly("Open link"); }
  if (process.platform !== "darwin") return Response.json({ error: "Only supported on macOS" }, { status: 501 });
  const { url } = (await req.json().catch(() => ({}))) as { url?: unknown };
  let u: URL;
  try { u = new URL(String(url ?? "")); } catch { await log({ ...who, result: "bad url" }); return Response.json({ error: "Bad URL" }, { status: 400 }); }
  if (!/^https?:$/.test(u.protocol)) return Response.json({ error: "Only http(s) links" }, { status: 400 });
  const run = (cmd: string, args: string[]) => new Promise<string>((r) => execFile(cmd, args, { timeout: 10_000 }, (e, _o, err) => r(e ? (err || e.message).trim() || "failed" : "")));
  // Chrome (since ~Dec 2026, v158) accepts `open -a "Google Chrome" <url>` with exit 0 and then silently drops it, so
  // ask Chrome itself for a new tab via AppleScript. execFile (no shell) and the URL arrives as argv, never spliced
  // into the script. Falls back to `open -a`, then the default browser.
  const script = [
    "on run argv",
    'tell application "Google Chrome"',
    "if (count of windows) = 0 then make new window",
    "tell front window to make new tab with properties {URL:(item 1 of argv)}",
    "activate",
    "end tell",
    "end run",
  ].flatMap((l) => ["-e", l]);
  const chrome = await run("osascript", [...script, u.href]);
  const viaOpen = chrome ? await run("open", ["-a", "Google Chrome", u.href]) : "";
  const fallback = chrome && viaOpen ? await run("open", [u.href]) : "";
  await log({ ...who, url: u.origin + u.pathname.slice(0, 60), result: !chrome ? "opened in Chrome" : !viaOpen ? `Chrome script failed (${chrome}); used open -a` : !fallback ? `Chrome failed (${chrome}); opened in default browser` : `failed: ${chrome} / ${fallback}` });
  return !chrome || !viaOpen || !fallback ? Response.json({ ok: true, ...(chrome && viaOpen && { browser: "default" }) }) :Response.json({ error: `Couldn't open the link: ${chrome}` }, { status: 500 });
}
