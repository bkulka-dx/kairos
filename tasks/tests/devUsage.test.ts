// Claude Code development usage from transcripts (lib/devUsage.ts parseTranscript).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTranscript } from "../lib/devUsage";

const line = (o: Record<string, unknown>) => JSON.stringify(o);
const asst = (id: string, ts: string, model: string, u: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  line({ type: "assistant", sessionId: "s1", timestamp: ts, entrypoint: "claude-vscode", message: { id, model, usage: u }, ...extra });

test("one total per session-day, each message counted once, 1-hour cache writes kept", () => {
  const u = { input_tokens: 2, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 50, cache_creation: { ephemeral_1h_input_tokens: 50 } };
  const text = [
    line({ type: "user", sessionId: "s1", entrypoint: "claude-vscode", timestamp: "2026-12-02T10:00:00Z" }),
    asst("m1", "2026-12-02T10:00:01Z", "claude-opus-5-5", u),
    asst("m1", "2026-12-02T10:00:02Z", "claude-opus-5-5", u), // same message, next content block
    asst("m2", "2026-12-02T11:00:00Z", "claude-haiku-5-5", { input_tokens: 5, output_tokens: 1 }),
    asst("m3", "2026-12-03T09:00:00Z", "claude-opus-5-5", u),
    asst("m4", "2026-12-03T09:00:00Z", "<synthetic>", u),
    "not json",
  ].join("\n");
  const days = parseTranscript(text);
  assert.equal(days.length, 2);
  const d1 = days.find((d) => d.byModel["claude-haiku-5-5"])!;
  assert.equal(d1.client, "claude-vscode");
  assert.deepEqual(d1.byModel["claude-opus-5-5"], { input_tokens: 2, output_tokens: 10, cache_read_tokens: 100, cache_write_tokens: 50, cache_write_1h_tokens: 50, messages: 1 });
  assert.equal(d1.byModel["claude-haiku-5-5"].messages, 1);
  assert.ok(!days.some((d) => d.byModel["<synthetic>"]));
});

test("Agent SDK sessions (benbot, the syncs) are skipped: the app logs those itself", () => {
  const text = [line({ type: "user", sessionId: "s2", entrypoint: "sdk-ts" }), asst("m1", "2026-12-02T10:00:01Z", "claude-sonnet-5-5", { input_tokens: 1, output_tokens: 1 }, { entrypoint: "sdk-ts" })].join("\n");
  assert.deepEqual(parseTranscript(text), []);
});
