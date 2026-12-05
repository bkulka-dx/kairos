// AI usage: pricing, pruning, task diffs, origins and the ai_usage aggregate (lib/aiUsage.ts, lib/aiPricing.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { aggregateUsage, diffTasks, originOf, pruneRecords, toRecord, type UsageRecord } from "../lib/aiUsage";
import { costOf } from "../lib/aiPricing";
import type { State, Suggestion, Task, Ticket } from "../lib/model";

const DAY = 86_400_000;
const NOW = new Date("2026-12-03T12:00:00").getTime();
const task = (id: string, x: Partial<Task> = {}): Task => ({ id, title: id, desc: "", done: false, due: "2026-12-03", pri: 4, projId: null, initId: null, created: NOW, ...x });
const state = (x: Partial<State> = {}): State => ({ version: 2, tasks: [], projects: [], accounts: [], people: [], tickets: [], suggestions: [], rules: [], notes: [], ...x });
const tok = (i: number, o: number, r = 0, w = 0) => ({ input_tokens: i, output_tokens: o, cache_read_tokens: r, cache_write_tokens: w });
let n = 0;
const rec = (x: Partial<UsageRecord> & { feature: string; model: string }): UsageRecord =>
  toRecord({ ts: NOW, duration_ms: 1000, ok: true, ...tok(0, 0), ...x }, `r${++n}`);

test("cost is tokens × price, with 1-hour cache writes at the higher rate", () => {
  // Sonnet 5.5: $2 in, $10 out, $0.10 cache read, $2.50 5-min write, $4 1-hour write (per million)
  assert.equal(costOf("claude-sonnet-5-5", tok(1_000_000, 0)), 2);
  assert.equal(costOf("claude-sonnet-5-5", tok(0, 1_000_000)), 10);
  assert.equal(costOf("claude-sonnet-5-5", tok(0, 0, 1_000_000)), 0.1);
  assert.equal(costOf("claude-sonnet-5-5", tok(0, 0, 0, 1_000_000)), 2.5);
  assert.equal(costOf("claude-sonnet-5-5", { ...tok(0, 0, 0, 1_000_000), cache_write_1h_tokens: 1_000_000 }), 4);
  assert.equal(costOf("claude-haiku-5-5[1m]", tok(1_000_000, 1_000_000)), 0.6); // suffixed ids match their row
  assert.equal(costOf("some-other-model", tok(1_000_000, 1_000_000)), 0);
});

test("a call that used several models is priced per model", () => {
  const r = rec({
    feature: "gcal-sync", model: "claude-sonnet-5-5", ...tok(1_000_100, 1_000_000),
    by_model: { "claude-sonnet-5-5": tok(100, 1_000_000), "claude-haiku-5-5": tok(1_000_000, 0) },
  });
  assert.equal(r.cost_usd, Math.round((100 * 2 + 1_000_000 * 10 + 1_000_000 * 0.1) / 1e6 * 1e6) / 1e6);
});

test("records older than 90 days are pruned", () => {
  const rs = [rec({ feature: "a", model: "m", ts: NOW - 91 * DAY }), rec({ feature: "a", model: "m", ts: NOW - 89 * DAY })];
  assert.deepEqual(pruneRecords(rs, NOW).map((r) => r.id), [rs[1].id]);
});

test("diffTasks names what changed", () => {
  const prev = [task("a"), task("b"), task("c"), task("d", { recur: { every: 1, unit: "day" } }), task("e"), task("gone")];
  const next = [
    task("a", { done: true }), task("b", { due: "2026-12-05" }), task("c", { loe: "m" }),
    task("d", { recur: { every: 1, unit: "day" }, due: "2026-12-04", doneLog: ["2026-12-03"] }), // recurring completion advances due
    task("e", { title: "renamed" }), task("new"),
  ];
  const got = diffTasks(prev, next).map((t) => `${t.id}:${t.action}`).sort();
  assert.deepEqual(got, ["a:completed", "b:rescheduled", "c:sized", "d:completed", "e:updated", "gone:deleted", "new:created"]);
  assert.deepEqual(diffTasks(prev, prev), []);
});

test("originOf uses the recorded origin, else infers it", () => {
  const S = state({
    suggestions: [{ id: "g", source: "notes", taskId: "fromNote" } as Suggestion],
    tickets: [{ id: "k", source: "ce-request" } as Ticket],
  });
  assert.equal(originOf(task("x", { origin: "benbot" }), S), "benbot");
  assert.equal(originOf(task("x", { meeting: { id: "e", calendar: "c", start: "", end: "" } }), S), "gcal");
  assert.equal(originOf(task("fromNote"), S), "ghost-notes");
  assert.equal(originOf(task("x", { fromRule: "r" }), S), "rule");
  assert.equal(originOf(task("x", { tickets: ["k"] }), S), "ce-import");
  assert.equal(originOf(task("x"), S), "manual");
});

test("aggregateUsage: model, token and task usage", () => {
  const records = [
    rec({ feature: "benbot-chat", model: "claude-sonnet-5-5", ...tok(100, 50, 1000, 200), ts: NOW - 1 * DAY,
      tasks_touched: [{ id: "t1", action: "created" }, { id: "t2", action: "completed" }, { id: "t3", action: "rescheduled" }] }),
    rec({ feature: "benbot-chat", model: "claude-haiku-5-5", ...tok(10, 5), ts: NOW - 2 * DAY, tasks_touched: [{ id: "t4", action: "sized" }] }),
    rec({ feature: "gmail-sync", model: "claude-sonnet-5-5", ...tok(5000, 900), ts: NOW - 20 * DAY, ok: false, error: "boom" }),
    rec({ feature: "notes-sync", model: "claude-sonnet-5-5", ...tok(1, 1), ts: NOW - 60 * DAY }),
    rec({ feature: "benbot-code", model: "claude-sonnet-5-5", kind: "code_change", ts: NOW - 1 * DAY,
      code: { tool: "Edit", files: ["tasks/app/App.tsx"], added: 2, removed: 1, approval: "approved" } }),
  ];
  const S = state({
    tasks: [task("t1", { origin: "benbot" }), task("m1", { origin: "manual" }), task("m2"), task("c1", { origin: "claude" }),
      task("old", { origin: "benbot", created: NOW - 40 * DAY }), task("meet", { meeting: { id: "e", calendar: "c", start: "", end: "" } })],
    tickets: [{ id: "k1", source: "ce-request", created: NOW } as Ticket, { id: "k2", source: "jira", created: NOW } as Ticket],
    suggestions: [
      { id: "s1", source: "gmail", status: "accepted", created: NOW } as Suggestion, { id: "s2", source: "gmail", status: "declined", created: NOW } as Suggestion,
      { id: "s3", source: "gmail", status: "declined", created: NOW } as Suggestion, { id: "s4", source: "notes", status: "pending", created: NOW } as Suggestion,
    ],
  });
  const u = aggregateUsage(records, S, { days: 30, now: NOW });

  // Calls leave out code-change log entries; windows are 7d / 30d / all.
  assert.equal(u.token_usage.totals.calls, 3);
  assert.equal(u.token_usage.totals.errors, 1);
  assert.equal(u.model_usage.d7.reduce((a, m) => a + m.calls, 0), 2);
  assert.equal(u.model_usage.d30.reduce((a, m) => a + m.calls, 0), 3);
  assert.equal(u.model_usage.all.reduce((a, m) => a + m.calls, 0), 4);
  const sonnet = u.model_usage.d30.find((m) => m.model === "claude-sonnet-5-5")!;
  assert.equal(sonnet.calls, 2);
  assert.equal(sonnet.input_tokens, 5100);
  assert.equal(sonnet.total_tokens, 100 + 50 + 1000 + 200 + 5000 + 900);
  assert.deepEqual(u.model_usage.by_feature.map((f) => [f.feature, f.calls]).sort(), [["benbot-chat", 2], ["gmail-sync", 1]]);

  // Daily stacked chart: one bucket per day, oldest first, tokens by kind.
  assert.equal(u.token_usage.daily.length, 30);
  assert.equal(u.token_usage.daily.at(-1)!.date, "2026-12-03");
  const yday = u.token_usage.daily.find((d) => d.date === "2026-12-02")!;
  assert.deepEqual([yday.input, yday.output, yday.cache_read, yday.cache_write], [100, 50, 1000, 200]);

  // Cost: tokens × price, summed; top runs most expensive first.
  const expected = costOf("claude-sonnet-5-5", tok(100, 50, 1000, 200)) + costOf("claude-haiku-5-5", tok(10, 5)) + costOf("claude-sonnet-5-5", tok(5000, 900));
  assert.ok(Math.abs(u.token_usage.totals.cost_usd - expected) < 1e-6);
  assert.equal(u.token_usage.top_runs[0].feature, "gmail-sync");
  assert.ok(u.token_usage.top_runs.every((r, i, a) => i === 0 || a[i - 1].cost_usd >= r.cost_usd));

  // Task usage: AI vs by hand (in the window), tickets, ghost acceptance, benbot actions.
  assert.equal(u.task_usage.tasks.ai, 2); // t1 (benbot) + c1 (claude quick add); "old" is outside the window
  assert.equal(u.task_usage.tasks.manual, 2); // m1, and m2 inferred
  assert.equal(u.task_usage.tasks.synced, 1); // the meeting
  assert.deepEqual(u.task_usage.tickets, { ai: 1, manual: 1 });
  const gmail = u.task_usage.ghost_by_source.find((g) => g.source === "gmail")!;
  assert.equal(gmail.acceptance_rate, 1 / 3);
  assert.equal(u.task_usage.ghost_by_source.find((g) => g.source === "notes")!.acceptance_rate, null);
  const acts = Object.fromEntries(u.task_usage.benbot_actions.map((a) => [a.action, a.count]));
  assert.deepEqual([acts.created, acts.completed, acts.rescheduled, acts.sized, acts.deleted], [1, 1, 1, 1, 0]);

  // Code changes are counted on their own.
  assert.equal(u.code_changes.count, 1);
  assert.equal(u.code_changes.approved, 1);
});

test("filters: ignore call types, pick models, failed only; feature × model split", () => {
  const rs = [
    rec({ feature: "benbot-chat", model: "claude-sonnet-5-5", ...tok(100, 10), ts: NOW - DAY }),
    rec({ feature: "benbot-chat", model: "claude-haiku-5-5", ...tok(50, 5), ts: NOW - DAY }),
    rec({ feature: "claude-code", model: "claude-opus-5-5", ...tok(1000, 100), calls: 40, ts: NOW - DAY,
      by_model: { "claude-opus-5-5": tok(990, 99), "claude-haiku-5-5": tok(10, 1) } }),
    rec({ feature: "gmail-sync", model: "claude-sonnet-5-5", ...tok(10, 1), ok: false, ts: NOW - DAY }),
  ];
  const S = state();
  const all = aggregateUsage(rs, S, { now: NOW });
  assert.equal(all.token_usage.totals.calls, 43); // a Claude Code session-day counts its 40 API calls
  assert.deepEqual(all.available.features.map((f) => f.id).sort(), ["benbot-chat", "claude-code", "gmail-sync"]);

  const noDev = aggregateUsage(rs, S, { now: NOW, filter: { ignore: ["claude-code"] } });
  assert.equal(noDev.token_usage.totals.calls, 3);
  assert.ok(!noDev.model_usage.by_feature.some((f) => f.feature === "claude-code"));
  assert.equal(noDev.available.features.length, 3, "the filter controls still list every call type");

  const haiku = aggregateUsage(rs, S, { now: NOW, filter: { models: ["claude-haiku-5-5"] } });
  assert.deepEqual(haiku.model_usage.d30.map((m) => m.model), ["claude-haiku-5-5"]);
  assert.equal(haiku.token_usage.totals.input_tokens, 60); // only haiku's share of the multi-model session
  assert.equal(haiku.token_usage.runs.length, 2);

  const failed = aggregateUsage(rs, S, { now: NOW, filter: { status: "failed" } });
  assert.deepEqual(failed.token_usage.runs.map((r) => r.feature), ["gmail-sync"]);

  const chat = all.model_usage.by_feature_model.find((f) => f.feature === "benbot-chat")!;
  assert.deepEqual(chat.models.map((m) => [m.model, m.calls]).sort(), [["claude-haiku-5-5", 1], ["claude-sonnet-5-5", 1]]);
  const dev = all.model_usage.by_feature_model.find((f) => f.feature === "claude-code")!;
  assert.equal(dev.calls, 40);
  assert.deepEqual(dev.models.map((m) => [m.model, m.calls, m.input_tokens]), [["claude-opus-5-5", 40, 990], ["claude-haiku-5-5", 0, 10]]);
});
