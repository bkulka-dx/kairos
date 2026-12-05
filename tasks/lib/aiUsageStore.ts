// The AI usage log (server only): one JSON line per model call or code change, in data/ai-usage.jsonl next to the task
// data. Records are priced with lib/aiPricing.ts and kept for 90 days (pruned at startup). Every model call reports
// here through benbot's trackQuery / recordUsage (see benbot/src/server/usage.ts).
//
// A run groups a job's calls with what it did to tasks:
//   - background jobs (syncs) run inside aiRun(feature, origin, fn): their calls are held until the job ends, then written
//     with the tasks the job touched (writes happen after the model answers, in the same job).
//   - a benbot turn passes its run id itself; its record is written when the turn's result arrives, with the task
//     changes its tool calls made.
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { setUsageSink, type UsageEvent } from "benbot/server";
import { currentAi, takeTouches, withAi } from "./aiContext";
import { aggregateUsage, pruneRecords, toRecord, type UsageFilter, type UsageRecord } from "./aiUsage";
import { devUsageRecords } from "./devUsage";
import type { TaskOrigin } from "./model";
import { load } from "./serverStore";

const DATA_DIR = path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json"));
export const USAGE_FILE = path.join(DATA_DIR, "ai-usage.jsonl");

const G = globalThis as unknown as { __aiOpenRuns?: Map<string, UsageEvent[]>; __aiWrite?: Promise<unknown>; __aiPruned?: boolean };
const open: Map<string, UsageEvent[]> = (G.__aiOpenRuns ??= new Map());
G.__aiWrite ??= Promise.resolve();

/** Append records, one write at a time. */
function append(rs: UsageRecord[]) {
  if (!rs.length) return Promise.resolve();
  const run = G.__aiWrite!.then(async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.appendFile(/*turbopackIgnore: true*/ USAGE_FILE, rs.map((r) => JSON.stringify(r)).join("\n") + "\n");
  });
  G.__aiWrite = run.catch((e) => console.error("[ai-usage] write failed", e));
  return run;
}

function sink(e: UsageEvent) {
  const run = e.run ?? currentAi()?.run;
  const ev = { ...e, ...(run && { run }) };
  const held = run ? open.get(run) : undefined;
  if (held) { held.push(ev); return; }
  void append([toRecord({ ...ev, tasks_touched: [...(e.tasks_touched ?? []), ...(run ? takeTouches(run) : [])] }, randomUUID())]);
}
setUsageSink(sink);
/** Make sure this bundle's sink is the registered one (instrumentation calls it at startup). */
export const registerUsageSink = () => setUsageSink(sink);

/**
 * Run a background job as one AI run: new tasks it creates get `origin`, and its model calls are written when it ends,
 * the last one carrying the tasks the job touched.
 */
export async function aiRun<T>(feature: string, origin: TaskOrigin, fn: () => Promise<T>, run = randomUUID()): Promise<T> {
  open.set(run, []);
  try {
    return await withAi({ run, origin, feature }, fn);
  } finally {
    const evs = open.get(run) ?? [];
    open.delete(run);
    const touched = takeTouches(run);
    void append(evs.map((e, i) => toRecord({ ...e, tasks_touched: i === evs.length - 1 ? [...(e.tasks_touched ?? []), ...touched] : e.tasks_touched }, randomUUID())));
  }
}

/** Whether `run` is a job that's still going (a request claiming to be part of one, e.g. the daily sync's MCP calls). */
export const isOpenRun = (run: string) => open.has(run);

/** Records from the last 90 days (all of them with `all`). */
export async function readUsage(o: { now?: number; all?: boolean } = {}): Promise<UsageRecord[]> {
  await G.__aiWrite;
  let text = "";
  try { text = await fs.readFile(/*turbopackIgnore: true*/ USAGE_FILE, "utf8"); } catch { return []; }
  const out: UsageRecord[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* a torn line from a crash: skip it */ }
  }
  return o.all ? out : pruneRecords(out, o.now);
}

/** Drop records older than 90 days. Once per process, at startup. */
export async function pruneUsage() {
  if (G.__aiPruned) return;
  G.__aiPruned = true;
  const text = await fs.readFile(/*turbopackIgnore: true*/ USAGE_FILE, "utf8").catch(() => "");
  const lines = text.split("\n").filter((l) => l.trim()).length;
  const keep = pruneRecords(await readUsage({ all: true }).catch(() => []));
  if (keep.length === lines) return;
  const run = G.__aiWrite!.then(async () => {
    const tmp = `${USAGE_FILE}.${process.pid}.tmp`;
    await fs.writeFile(/*turbopackIgnore: true*/ tmp, keep.map((r) => JSON.stringify(r)).join("\n") + (keep.length ? "\n" : ""));
    await fs.rename(tmp, USAGE_FILE);
    console.log(`[ai-usage] pruned ${lines - keep.length} records older than 90 days`);
  });
  G.__aiWrite = run.catch((e) => console.error("[ai-usage] prune failed", e));
  await run.catch(() => {});
}

/** The ai_usage aggregate (AI usage tab, GET /api/ai-usage, get_ai_usage): the app's calls plus Claude Code development sessions. */
export async function aiUsage(days?: number, filter?: UsageFilter) {
  const [app, dev] = await Promise.all([readUsage(), devUsageRecords().catch((e) => { console.error("[ai-usage] Claude Code transcripts", e); return []; })]);
  return aggregateUsage([...app, ...dev], await load(), { days, filter });
}

/** Filter from query parameters / tool input: ignore=a,b models=x,y status=ok|failed. */
export function parseFilter(q: { ignore?: string | string[] | null; models?: string | string[] | null; status?: string | null }): UsageFilter {
  const list = (v?: string | string[] | null) => (Array.isArray(v) ? v : (v ?? "").split(",")).map((x) => x.trim()).filter(Boolean).slice(0, 50);
  return { ignore: list(q.ignore), models: list(q.models), ...(q.status === "ok" || q.status === "failed" ? { status: q.status } : {}) };
}
