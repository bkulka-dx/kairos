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
  const run = (args: string[]) => new Promise<string>((r) => execFile("open", args, { timeout: 10_000 }, (e, _o, err) => r(e ? (err || e.message).trim() || "failed" : "")));
  // execFile (no shell): the URL is a single argument. Chrome if it's installed, else the default browser.
  const chrome = await run(["-a", "Google Chrome", u.href]);
  const fallback = chrome ? await run([u.href]) : "";
  await log({ ...who, url: u.origin + u.pathname.slice(0, 60), result: !chrome ? "opened in Chrome" : !fallback ? `Chrome failed (${chrome}); opened in default browser` : `failed: ${chrome} / ${fallback}` });
  return !chrome || !fallback ? Response.json({ ok: true, ...(chrome && { browser: "default" }) }) : Response.json({ error: `Couldn't open the link: ${chrome}` }, { status: 500 });
}
