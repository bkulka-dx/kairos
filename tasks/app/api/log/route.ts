import { isLocal, localOnly } from "@/lib/localOnly";
import { clean, LEVELS, readLog, writeLog, type LogEntry, type LogLevel } from "@/lib/logStore";

/** POST { entries } — the browser's console output and errors (instrumentation-client.ts), appended to data/logs/. */
export async function POST(req: Request) {
  if (!isLocal(req)) return localOnly("Log");
  // sendBeacon posts text/plain; parse the body ourselves either way.
  const body = (await req.text().then((t) => JSON.parse(t)).catch(() => null)) as { entries?: unknown } | null;
  if (!body || !Array.isArray(body.entries)) return Response.json({ error: "Expected { entries: [...] }" }, { status: 400 });
  const entries = body.entries.slice(0, 200).filter((e): e is Partial<LogEntry> => !!e && typeof e === "object").map((e) => clean(e, "client"));
  await writeLog(entries);
  return Response.json({ ok: true, n: entries.length });
}

/**
 * GET — recent log entries, oldest first. Query: level (minimum: debug|log|info|warn|error), src (client|server),
 * since (ISO time), q (text search), limit (default 200, max 2000), days (files to search back, default 2).
 */
export async function GET(req: Request) {
  if (!isLocal(req)) return localOnly("Log");
  const p = new URL(req.url).searchParams;
  const level = p.get("level") as LogLevel | null;
  const src = p.get("src");
  const entries = await readLog({
    level: level && LEVELS.includes(level) ? level : undefined,
    src: src === "client" || src === "server" ? src : undefined,
    since: p.get("since") ?? undefined,
    q: p.get("q") ?? undefined,
    limit: Math.min(Number(p.get("limit")) || 200, 2000),
    days: Number(p.get("days")) || 2,
  });
  return Response.json({ entries });
}
