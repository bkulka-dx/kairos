// AI usage: what each model call cost, and what AI did to your tasks. Pure functions (no I/O) shared by the AI usage tab,
// GET /api/ai-usage and the get_ai_usage MCP tool. The log itself is in lib/aiUsageStore.ts (server only).
import type { TaskTouch, Tokens, UsageEvent } from "benbot/server";
import { costOf } from "./aiPricing";
import type { State, Task, TaskOrigin } from "./model";

export type UsageRecord = UsageEvent & { id: string; cost_usd: number; tasks_touched: TaskTouch[] };

export const KEEP_DAYS = 90;
const DAY = 86_400_000;

/** Records newer than `days` (default 90). */
export const pruneRecords = (rs: UsageRecord[], now = Date.now(), days = KEEP_DAYS) => rs.filter((r) => r.ts >= now - days * DAY);

/** Price an event and give it an id. */
export function toRecord(e: UsageEvent, id: string): UsageRecord {
  const cost = e.by_model
    ? Object.entries(e.by_model).reduce((n, [m, t]) => n + costOf(m, t), 0)
    : costOf(e.model, e);
  return { ...e, id, cost_usd: round6(cost), tasks_touched: e.tasks_touched ?? [] };
}

// ---------- task changes ----------

/**
 * What a write did to tasks, for a run's tasks_touched. A task can be both rescheduled and sized; "updated" covers
 * any other change. Completing a recurring task (it advances instead of closing) counts as completed.
 */
export function diffTasks(prev: Task[], next: Task[]): TaskTouch[] {
  const before = new Map(prev.map((t) => [t.id, t]));
  const out: TaskTouch[] = [];
  for (const t of next) {
    const p = before.get(t.id);
    if (!p) { out.push({ id: t.id, action: "created" }); continue; }
    before.delete(t.id);
    if (p === t) continue;
    const completed = (!p.done && t.done) || (t.doneLog?.length ?? 0) > (p.doneLog?.length ?? 0);
    const acts: TaskTouch["action"][] = [];
    if (completed) acts.push("completed");
    else if (p.due !== t.due) acts.push("rescheduled");
    if ((p.loe ?? null) !== (t.loe ?? null)) acts.push("sized");
    if (!acts.length && JSON.stringify(p) !== JSON.stringify(t)) acts.push("updated");
    for (const action of acts) out.push({ id: t.id, action });
  }
  for (const id of before.keys()) out.push({ id, action: "deleted" });
  return out;
}

// ---------- where a task came from ----------

export const ORIGINS: Record<TaskOrigin, { label: string; ai: boolean; synced?: boolean }> = {
  manual: { label: "By hand", ai: false },
  claude: { label: "Claude quick add", ai: true },
  benbot: { label: "benbot", ai: true },
  mcp: { label: "Claude Code (MCP)", ai: true },
  "daily-sync": { label: "Daily sync", ai: true },
  "ce-import": { label: "CE ticket import", ai: true },
  "ghost-gmail": { label: "Ghost task · email", ai: true },
  "ghost-notes": { label: "Ghost task · notes", ai: true },
  "ghost-dx": { label: "Ghost task · DX", ai: true },
  gcal: { label: "Calendar sync", ai: false, synced: true },
  rule: { label: "Rules", ai: false, synced: true },
};

/** A task's origin: recorded when it was created, or inferred for tasks from before origins were recorded. */
export function originOf(t: Task, S: Pick<State, "suggestions" | "tickets">): TaskOrigin {
  if (t.origin && ORIGINS[t.origin]) return t.origin;
  if (t.meeting) return "gcal";
  const g = S.suggestions?.find((x) => x.taskId === t.id);
  if (g) return g.source === "notes" ? "ghost-notes" : g.source === "dx" ? "ghost-dx" : "ghost-gmail";
  if (t.fromRule) return "rule";
  if (t.tickets?.some((k) => S.tickets.find((x) => x.id === k)?.source === "ce-request")) return "ce-import";
  return "manual";
}

// ---------- the aggregate ----------

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const tokensIn = (t: Tokens) => t.input_tokens + t.output_tokens + t.cache_read_tokens + t.cache_write_tokens;
const pad = (n: number) => String(n).padStart(2, "0");
const dayOf = (ts: number) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

type Row = Tokens & { calls: number; errors: number; cost_usd: number };
const emptyRow = (): Row => ({ calls: 0, errors: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0 });
const callsOf = (x: UsageRecord) => x.calls ?? 1;
function addTo(r: Row, x: UsageRecord, t: Tokens = x, cost = x.cost_usd, calls = callsOf(x)) {
  r.calls += calls; if (!x.ok && calls) r.errors++; // a multi-model call fails once, not once per model
  r.input_tokens += t.input_tokens; r.output_tokens += t.output_tokens;
  r.cache_read_tokens += t.cache_read_tokens; r.cache_write_tokens += t.cache_write_tokens;
  r.cost_usd += cost;
}
const finish = (r: Row) => ({ ...r, total_tokens: tokensIn(r), cost_usd: round6(r.cost_usd) });

/** A record's per-model slices: its own tokens, or each model's share when it used several. */
function slices(r: UsageRecord, keep: (m: string) => boolean = () => true): { model: string; t: Tokens; cost: number; calls: number }[] {
  if (!r.by_model) return keep(r.model) ? [{ model: r.model, t: r, cost: r.cost_usd, calls: callsOf(r) }] : [];
  const out = Object.entries(r.by_model).filter(([m]) => keep(m)).map(([model, t]) => ({ model, t, cost: costOf(model, t), calls: 0 }));
  // The call counts once, on its main model (or the first model kept by the filter).
  if (out.length) (out.find((x) => x.model === r.model) ?? out[0]).calls = callsOf(r);
  return out;
}

/** Calls and tokens per model. A call that used several models adds each model's tokens there (the call counts on its main model). */
function byModel(rs: UsageRecord[], keep?: (m: string) => boolean) {
  const m = new Map<string, Row>();
  for (const r of rs) for (const x of slices(r, keep)) addTo(m.get(x.model) ?? m.set(x.model, emptyRow()).get(x.model)!, r, x.t, x.cost, x.calls);
  return [...m].map(([model, r]) => ({ model, ...finish(r) })).sort((a, b) => b.cost_usd - a.cost_usd || b.calls - a.calls);
}

function byFeature(rs: UsageRecord[], keep?: (m: string) => boolean) {
  const m = new Map<string, Row>();
  for (const r of rs) for (const x of slices(r, keep)) addTo(m.get(r.feature) ?? m.set(r.feature, emptyRow()).get(r.feature)!, r, x.t, x.cost, x.calls);
  return [...m].map(([feature, r]) => ({ feature, ...finish(r) })).sort((a, b) => b.cost_usd - a.cost_usd || b.calls - a.calls);
}

/** Which calls to count: ignore some features (call types), only some models, only failed or only successful calls. */
export type UsageFilter = { ignore?: string[]; models?: string[]; status?: "ok" | "failed" };

/**
 * The AI usage numbers. `days` is the window for the daily chart, totals, runs and task usage (default 30);
 * model usage is always given for 7 days, 30 days and all time (all kept records: 90 days). `filter` applies to every
 * call number; `available` lists every feature and model in the window, unfiltered, for the filter controls.
 */
export function aggregateUsage(records: UsageRecord[], S: State, o: { days?: number; now?: number; filter?: UsageFilter } = {}) {
  const now = o.now ?? Date.now();
  const days = Math.max(1, Math.min(KEEP_DAYS, Math.round(o.days ?? 30)));
  const f = o.filter ?? {};
  const ignore = new Set(f.ignore ?? []), only = f.models?.length ? new Set(f.models) : null;
  const keepModel = only ? (m: string) => only.has(m) : undefined;
  const allCalls = records.filter((r) => r.kind !== "code_change");
  const startOfWindow = now - days * DAY;
  const inWindow = allCalls.filter((r) => r.ts >= startOfWindow);
  const calls = allCalls.filter((r) => !ignore.has(r.feature)
    && (!f.status || (f.status === "ok" ? r.ok : !r.ok))
    && (!only || slices(r, keepModel).length > 0));
  const since = (d: number) => calls.filter((r) => r.ts >= now - d * DAY);
  const win = since(days);
  // With a model filter, a multi-model call only counts the chosen models' tokens.
  const tokensOf = (r: UsageRecord) => {
    const xs = slices(r, keepModel);
    return { input_tokens: xs.reduce((n, x) => n + x.t.input_tokens, 0), output_tokens: xs.reduce((n, x) => n + x.t.output_tokens, 0),
      cache_read_tokens: xs.reduce((n, x) => n + x.t.cache_read_tokens, 0), cache_write_tokens: xs.reduce((n, x) => n + x.t.cache_write_tokens, 0),
      cost_usd: xs.reduce((n, x) => n + x.cost, 0), calls: xs.reduce((n, x) => n + x.calls, 0) };
  };

  // Daily stacked tokens, oldest first.
  const daily = Array.from({ length: days }, (_, i) => ({ date: dayOf(now - (days - 1 - i) * DAY), input: 0, output: 0, cache_read: 0, cache_write: 0, cost_usd: 0 }));
  const idx = new Map(daily.map((d, i) => [d.date, i]));
  for (const r of win) {
    const d = daily[idx.get(dayOf(r.ts)) ?? -1];
    if (!d) continue;
    const t = tokensOf(r);
    d.input += t.input_tokens; d.output += t.output_tokens; d.cache_read += t.cache_read_tokens; d.cache_write += t.cache_write_tokens; d.cost_usd += t.cost_usd;
  }
  for (const d of daily) d.cost_usd = round6(d.cost_usd);

  const totals = emptyRow();
  let sdk = 0;
  for (const r of win) { const t = tokensOf(r); addTo(totals, r, t, t.cost_usd, t.calls); sdk += r.sdk_cost_usd ?? 0; }

  // Calls by feature, split by model.
  const fm = new Map<string, Map<string, Row>>();
  for (const r of win) {
    const per = fm.get(r.feature) ?? fm.set(r.feature, new Map()).get(r.feature)!;
    for (const x of slices(r, keepModel)) addTo(per.get(x.model) ?? per.set(x.model, emptyRow()).get(x.model)!, r, x.t, x.cost, x.calls);
  }
  const by_feature_model = [...fm].map(([feature, per]) => {
    const models = [...per].map(([model, r]) => ({ model, ...finish(r) })).sort((a, b) => b.calls - a.calls);
    return { feature, calls: models.reduce((n, m) => n + m.calls, 0), cost_usd: round6(models.reduce((n, m) => n + m.cost_usd, 0)), models };
  }).sort((a, b) => b.calls - a.calls);

  // What the filter controls offer: everything in the window, before filtering.
  const count = (key: (r: UsageRecord) => string[]) => {
    const m = new Map<string, number>();
    for (const r of inWindow) for (const k of key(r)) m.set(k, (m.get(k) ?? 0) + callsOf(r));
    return [...m].map(([id, calls]) => ({ id, calls })).sort((a, b) => b.calls - a.calls);
  };

  // Tasks created in the window, by where they came from.
  const created = S.tasks.filter((t) => t.created >= startOfWindow);
  const origins = new Map<TaskOrigin, number>();
  for (const t of created) { const k = originOf(t, S); origins.set(k, (origins.get(k) ?? 0) + 1); }
  const by_origin = [...origins].map(([origin, count]) => ({ origin, label: ORIGINS[origin].label, ai: ORIGINS[origin].ai, count })).sort((a, b) => b.count - a.count);
  const sumWhere = (f: (o: TaskOrigin) => boolean) => by_origin.filter((x) => f(x.origin)).reduce((n, x) => n + x.count, 0);

  const tickets = (S.tickets ?? []).filter((t) => t.created >= startOfWindow);
  const ghosts = (S.suggestions ?? []).filter((g) => g.created >= startOfWindow);
  const ghost_by_source = (["gmail", "notes", "dx"] as const).map((source) => {
    const g = ghosts.filter((x) => x.source === source);
    const accepted = g.filter((x) => x.status === "accepted").length, declined = g.filter((x) => x.status === "declined").length;
    return { source, label: source === "gmail" ? "Email" : source === "dx" ? "DX" : "Notes", proposed: g.length, accepted, declined, pending: g.length - accepted - declined, acceptance_rate: accepted + declined ? accepted / (accepted + declined) : null };
  });

  // What AI did to tasks, from the runs' tasks_touched.
  const ACTIONS = ["created", "completed", "rescheduled", "sized", "updated", "deleted"] as const;
  const countActions = (rs: UsageRecord[]) => ACTIONS.map((action) => ({ action, count: rs.reduce((n, r) => n + r.tasks_touched.filter((x) => x.action === action).length, 0) }));
  const benbotRuns = win.filter((r) => r.feature.startsWith("benbot"));
  const featuresTouching = [...new Set(win.filter((r) => r.tasks_touched.length).map((r) => r.feature))];

  const changes = records.filter((r) => r.kind === "code_change" && r.ts >= startOfWindow);

  return {
    days, generated: new Date(now).toISOString(),
    filter: { ignore: [...ignore], models: [...(only ?? [])], status: f.status ?? null },
    available: { features: count((r) => [r.feature]), models: count((r) => (r.by_model ? Object.keys(r.by_model) : [r.model])) },
    model_usage: {
      d7: byModel(since(7), keepModel), d30: byModel(since(30), keepModel), all: byModel(calls, keepModel),
      by_feature: byFeature(win, keepModel),
      by_feature_model,
    },
    token_usage: {
      daily,
      totals: { ...finish(totals), sdk_cost_usd: round6(sdk) },
      cost_by_model: byModel(win, keepModel).map(({ model, cost_usd, total_tokens, calls }) => ({ model, cost_usd, total_tokens, calls })),
      cost_by_feature: byFeature(win, keepModel).map(({ feature, cost_usd, total_tokens, calls }) => ({ feature, cost_usd, total_tokens, calls })),
      top_runs: [...win].sort((a, b) => b.cost_usd - a.cost_usd).slice(0, 10).map(runRow),
      // Every run in the window (newest first, up to 1000), for the sortable runs table.
      runs: [...win].sort((a, b) => b.ts - a.ts).slice(0, 1000).map(runRow),
    },
    task_usage: {
      tasks: { ai: sumWhere((k) => ORIGINS[k].ai), manual: sumWhere((k) => k === "manual"), synced: sumWhere((k) => !!ORIGINS[k].synced), by_origin },
      tickets: { ai: tickets.filter((t) => t.source === "ce-request").length, manual: tickets.filter((t) => t.source !== "ce-request").length },
      ghost_by_source,
      benbot_actions: countActions(benbotRuns),
      ai_actions_by_feature: featuresTouching.map((feature) => ({ feature, actions: countActions(win.filter((r) => r.feature === feature)).filter((a) => a.count) })),
    },
    code_changes: {
      count: changes.length,
      approved: changes.filter((r) => r.code?.approval === "approved").length,
      rejected: changes.filter((r) => r.code?.approval === "rejected").length,
      reverted: changes.filter((r) => r.code?.approval === "reverted").length,
      recent: changes.slice(-10).reverse().map((r) => ({ ts: r.ts, ...r.code })),
    },
  };
}
export type AiUsage = ReturnType<typeof aggregateUsage>;

const runRow = (r: UsageRecord) => ({
  id: r.id, ts: r.ts, feature: r.feature, model: r.model, models: r.by_model ? Object.keys(r.by_model) : [r.model], calls: callsOf(r),
  tokens: tokensIn(r), input_tokens: r.input_tokens, output_tokens: r.output_tokens, cache_read_tokens: r.cache_read_tokens,
  cache_write_tokens: r.cache_write_tokens, cost_usd: r.cost_usd, duration_ms: r.duration_ms, ok: r.ok,
  ...(r.error && { error: r.error }), ...(r.client && { client: r.client }), touched: r.tasks_touched.length,
});
