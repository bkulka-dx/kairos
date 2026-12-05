// DX CLI registry (lib/dx/cli.ts): only registered commands run, arguments are validated by kind, writes are refused
// outside a proposal, the token reaches `dx` only through env, agent headers are sent, and errors are redacted.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { agentFlags, buildArgs, commands, dx, DxError, REGISTRY, spec } from "../lib/dx/cli";
import { withAi } from "../lib/aiContext";

process.env.DX_CLI_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "dx-stub.mjs");
const TOKEN = "tok_SECRET_1234567890";
const ctx = { token: TOKEN };

test("unknown commands and unknown flags are refused", () => {
  assert.throws(() => buildArgs("auth login"), DxError);
  assert.throws(() => buildArgs("snapshots list; rm -rf /"), DxError);
  assert.throws(() => buildArgs("__proto__"), DxError);
  assert.throws(() => buildArgs("snapshots info", { flags: { id: "x", token: "y" } }), /doesn't take --token/);
});

test("required flags and positionals are enforced", () => {
  assert.throws(() => buildArgs("snapshots info"), /needs --id/);
  assert.throws(() => buildArgs("scorecards info"), /needs an argument/);
  assert.throws(() => buildArgs("snapshots list", { arg: "x" }), /no positional/);
  assert.deepEqual(buildArgs("scorecards info", { arg: "qjfj1a6cmit4", flags: { include: "core, checks" } }),
    ["scorecards", "info", "--include", "core,checks", "--", "qjfj1a6cmit4"]);
});

test("values are validated by kind and can't smuggle options", () => {
  assert.throws(() => buildArgs("snapshots info", { flags: { id: "--help" } }), /may not start with '-'/);
  assert.throws(() => buildArgs("scorecards info", { arg: "-rf" }), DxError);
  assert.throws(() => buildArgs("snapshots driverScores list", { flags: { id: "a", "team-ids": "a,b c" } }), /comma-separated ids/);
  assert.throws(() => buildArgs("scorecards list", { flags: { limit: "0" } }), /positive integer/);
  assert.throws(() => buildArgs("workflows list", { flags: { scope: "ALL" } }), /one of GLOBAL\|ENTITY/);
  assert.throws(() => buildArgs("teams findByMembers", { flags: { "team-emails": "not-an-email" } }), /emails/);
  assert.throws(() => buildArgs("catalog entities list", { flags: { "search-term": "a\u0007b" } }), /control/);
  assert.throws(() => buildArgs("snapshots info", { flags: { id: ["a", "b"] } }), /only be given once/);
});

test("boolean switches and repeatable flags", () => {
  assert.deepEqual(buildArgs("catalog entities scorecards", { arg: "svc", flags: { "only-failing": true } }), ["catalog", "entities", "scorecards", "--only-failing", "--", "svc"]);
  assert.deepEqual(buildArgs("catalog entities scorecards", { arg: "svc", flags: { "only-failing": false } }), ["catalog", "entities", "scorecards", "--", "svc"]);
  assert.deepEqual(buildArgs("studio query", { arg: "select 1", flags: { variable: ["a=1", "b=x,y"] } }),
    ["studio", "query", "--variable", "a=1", "--variable", "b=x,y", "--", "select 1"]);
});

test("every registry entry is well-formed; comments are sensitive and never cached", () => {
  for (const c of commands()) {
    const s = spec(c)!;
    assert.ok(s.about, c);
    if (s.kind !== "read") assert.ok(!s.ttl, `${c} must not have a cache ttl`);
    for (const r of s.required ?? []) assert.ok(r === "<arg>" ? s.positional : s.flags && r in s.flags, `${c}: required ${r} isn't declared`);
  }
  assert.equal(REGISTRY["snapshots driverComments list"].kind, "sensitive");
  assert.equal(REGISTRY["snapshots csatComments list"].kind, "sensitive");
  assert.ok(commands("write").every((c) => !c.startsWith("auth")));
});

test("writes are refused unless explicitly allowed (proposal apply path)", async () => {
  await assert.rejects(dx(ctx, "scorecards delete", { arg: "abc" }), /propose it/);
  await assert.rejects(dx(ctx, "scorecards update", { arg: "abc" }, { allowWrite: true }), /needs a YAML\/JSON body/);
  await assert.rejects(dx(ctx, "snapshots list", {}, { input: "x" }), /doesn't take a body/);
  const r = await dx(ctx, "scorecards update", { arg: "abc" }, { allowWrite: true, input: "name: X\n" });
  assert.equal(r.stdin, "name: X\n");
  assert.ok(r.argv.includes("--from-stdin"));
});

test("the token is passed only via env; agent headers are sent", async () => {
  const r = await withAi({ run: "run_42", feature: "benbot", model: "claude-opus-5-5" }, () => dx(ctx, "snapshots info", { flags: { id: "snap1" } }));
  assert.equal(r.tokenInEnv, true);
  assert.equal(r.tokenInArgv, false);
  assert.deepEqual(r.argv.slice(0, 7), ["--json", "--agent", "tasks-benbot", "--agent-model", "claude-opus-5-5", "--agent-session-id", "run_42"]);
  assert.deepEqual(r.argv.slice(7), ["snapshots", "info", "--id", "snap1"]);
});

test("agent headers drop unsafe values", () => {
  const f = withAi({ run: "bad id with spaces", feature: "x;y" }, () => agentFlags());
  assert.deepEqual(f, ["--json", "--agent", "tasks"]);
});

test("CLI errors are redacted", async () => {
  // "fail" isn't a registered command, so trigger it through a positional the stub recognizes
  await assert.rejects(dx(ctx, "scorecards info", { arg: "fail" }), (e: Error) => e instanceof DxError && !e.message.includes(TOKEN) && e.message.includes("•••"));
});
