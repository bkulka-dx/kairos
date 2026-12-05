// Staged DX writes (lib/dx/proposals.ts), end to end against the stub CLI and a stub `security` (Keychain):
// propose validates and captures state without writing; apply re-checks for drift, needs confirmation for destructive
// changes, runs once, and audits. Pure helpers too.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
let tmp = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let P: any, D: any;

before(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "dx-prop-"));
  const bin = path.join(tmp, "bin");
  writeFileSync(path.join(tmp, "placeholder"), "");
  // fake `security`: find-generic-password -w prints a token; everything else succeeds
  const { mkdirSync } = await import("node:fs");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "security"), "#!/bin/sh\ncase \"$*\" in *-w*) echo tok_TEST_123456789;; esac\nexit 0\n");
  chmodSync(path.join(bin, "security"), 0o755);
  process.env.PATH = `${bin}:${process.env.PATH}`;
  process.env.DX_CLI_BIN = path.join(here, "fixtures", "dx-stub.mjs");
  process.env.TASKS_FILE = path.join(tmp, "tasks.json");
  process.env.STUB_LOG = path.join(tmp, "calls.jsonl");
  process.env.STUB_NONCE_FILE = path.join(tmp, "nonce");
  writeFileSync(process.env.TASKS_FILE, JSON.stringify({
    version: 2, rev: 1, tasks: [], projects: [{ id: "p1", name: "Work", color: "#000", initiatives: [] }],
    accounts: [{ id: "a1", name: "Acme", color: "#000", health: "healthy", notes: "", contacts: [], created: 1, dx: { accountId: "acc1", accountName: "Stub Co" } }],
  }));
  P = await import("../lib/dx/proposals");
  D = await import("../lib/dx");
});
after(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); });

const writes = () => (existsSync(process.env.STUB_LOG!) ? readFileSync(process.env.STUB_LOG!, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]) : [])
  .filter((a) => a.includes("update") || a.includes("delete") || a.includes("create"));

test("readFor maps writes to the read that shows their current state", async () => {
  assert.deepEqual(P.readFor("scorecards update", { arg: "sc1" }), { cmd: "scorecards info", args: { arg: "sc1", flags: { include: "core,owners,checks" } } });
  assert.deepEqual(P.readFor("catalog entities upsert", { flags: { type: "service", identifier: "api" } }), { cmd: "catalog entities info", args: { arg: "api" } });
  assert.equal(P.readFor("scorecards create", {}), null);
});

test("stable() ignores key order", () => {
  assert.equal(P.stable({ b: 1, a: { d: 2, c: 3 } }), P.stable({ a: { c: 3, d: 2 }, b: 1 }));
});

test("lineDiff shows changes with context", () => {
  const d = P.lineDiff("a\nb\nc\nd\ne\nf\ng", "a\nb\nc\nX\ne\nf\ng", 1);
  assert.match(d, /- d\n\+ X/);
  assert.match(d, /…/);
});

test("propose validates and never writes", async () => {
  await assert.rejects(P.propose({ accountId: "a1", command: "snapshots list", reason: "x" }), /Not a DX write command/);
  await assert.rejects(P.propose({ accountId: "a1", command: "scorecards update", arg: "sc1", reason: "x" }), /needs a YAML\/JSON body/);
  await assert.rejects(P.propose({ accountId: "a1", command: "scorecards update", arg: "sc1", body: "name: X", reason: "" }), /reason/);
  await assert.rejects(P.propose({ accountId: "a1", command: "scorecards update", arg: "--evil", body: "x", reason: "r" }), /may not start/);
  const p = await P.propose({ accountId: "a1", command: "scorecards update", arg: "sc1", body: "name: Better\n", reason: "Fix the level names" });
  assert.equal(p.status, "pending");
  assert.match(p.diff, /dx scorecards update sc1 --from-stdin/);
  assert.equal(writes().length, 0, "no write ran");
  assert.equal((await P.listProposals({ status: "pending" })).length, 1);
});

test("apply refuses when the object drifted (stale), and doesn't write", async () => {
  writeFileSync(process.env.STUB_NONCE_FILE!, "v1");
  const p = await P.propose({ accountId: "a1", command: "scorecards update", arg: "sc2", body: "name: Y\n", reason: "r" });
  writeFileSync(process.env.STUB_NONCE_FILE!, "v2"); // someone changed it in DX
  const out = await P.applyProposal(p.id);
  assert.equal(out.status, "stale");
  assert.equal(writes().length, 0);
});

test("apply runs once, with the body on stdin, and audits", async () => {
  writeFileSync(process.env.STUB_NONCE_FILE!, "v3");
  const p = await P.propose({ accountId: "a1", command: "scorecards update", arg: "sc3", body: "name: Z\n", reason: "r" });
  const out = await P.applyProposal(p.id);
  assert.equal(out.status, "applied");
  assert.equal(out.result.stdin, "name: Z\n");
  assert.equal(out.result.tokenInArgv, false);
  assert.equal(writes().length, 1);
  await assert.rejects(P.applyProposal(p.id), /already applied/);
  const log = await P.auditLog();
  assert.ok(log.some((l: Record<string, unknown>) => l.event === "applied" && l.id === p.id));
});

test("destructive changes need confirmation", async () => {
  const p = await P.propose({ accountId: "a1", command: "scorecards delete", arg: "sc4", reason: "Duplicate scorecard" });
  assert.equal(p.destructive, true);
  await assert.rejects(P.applyProposal(p.id), /Confirm it/);
  assert.equal((await P.applyProposal(p.id, { confirmDestructive: true })).status, "applied");
});

test("reject", async () => {
  const p = await P.propose({ accountId: "a1", command: "scorecards create", body: "name: New\n", reason: "r" });
  assert.equal((await P.rejectProposal(p.id)).status, "rejected");
  await assert.rejects(P.applyProposal(p.id), /already rejected/);
});

test("dxRead caches reads but never sensitive output", async () => {
  const r1 = await D.dxRead("a1", "teams list");
  const r2 = await D.dxRead("a1", "teams list");
  assert.equal(r1.cached, false); assert.equal(r2.cached, true);
  const c1 = await D.dxRead("a1", "snapshots driverComments list", { flags: { id: "s1" } });
  const c2 = await D.dxRead("a1", "snapshots driverComments list", { flags: { id: "s1" } });
  assert.equal(c1.cached, false); assert.equal(c2.cached, false); assert.equal(c1.sensitive, true);
  const disk = readFileSync(path.join(tmp, "dx-reads.json"), "utf8");
  assert.ok(!disk.includes("driverComments"), "comments never reach disk");
  await assert.rejects(D.dxRead("a1", "scorecards delete", { arg: "x" }), /propose it/);
});

test("studioQuery guards SQL before running", async () => {
  await assert.rejects(D.studioQuery("a1", "delete from github_pulls"), /Only SELECT|isn't allowed/);
  const r = await D.studioQuery("a1", "select 1 as x");
  assert.equal(r.addedLimit, true);
});

test("syncDx proposes ghost tasks for bad signals, once", async () => {
  const r1 = await D.syncDx({ all: true });
  assert.deepEqual(r1.accounts_checked, ["Acme"]);
  assert.ok(r1.ghost_tasks.length >= 1, "the stub has no completed snapshots → a 'stale' signal");
  const { load } = await import("../lib/serverStore");
  const s = await load();
  const g = s.suggestions!.filter((x) => x.source === "dx");
  assert.ok(g.every((x) => x.status === "pending" && x.accountId === "a1" && x.tags?.includes("dx")));
  assert.equal(s.tasks.length, 0, "never real tasks");
  const r2 = await D.syncDx({ all: true });
  assert.equal(r2.ghost_tasks.length, 0, "not proposed twice");
});
