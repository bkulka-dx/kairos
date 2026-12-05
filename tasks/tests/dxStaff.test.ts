// Staff Tools adapter targeting (lib/dx/staff.ts) and DX ghost-task keys (lib/dx.ts signalKey). Pure parts only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTarget, targetId, targeted } from "../lib/dx/staff";
import { signalKey } from "../lib/dx";
import type { DxSummary } from "../lib/dxShared";

test("DX_STAFF_TARGET forms", () => {
  assert.equal(parseTarget(undefined), null);
  assert.equal(parseTarget(" "), null);
  assert.deepEqual(parseTarget("env:DX_ACCOUNT_ID"), { kind: "env", name: "DX_ACCOUNT_ID" });
  assert.deepEqual(parseTarget("base:https://api.getdx.com/staff/{id}"), { kind: "base", template: "https://api.getdx.com/staff/{id}" });
  assert.throws(() => parseTarget("env:DX_API_TOKEN"), /can't set/);
  assert.throws(() => parseTarget("env:PATH"), /can't set/);
  assert.throws(() => parseTarget("base:http://insecure/{id}"), /should be/);
  assert.throws(() => parseTarget("base:https://no-placeholder"), /should be/);
  assert.throws(() => parseTarget("flag:--account"), /should be/);
});

test("targeting puts the account id in env or the API base, never argv", () => {
  const base = { token: "t0k3n_abcdefgh" };
  assert.deepEqual(targeted(base, { kind: "env", name: "DX_ACCOUNT_ID" }, "acc_9"), { token: base.token, extraEnv: { DX_ACCOUNT_ID: "acc_9" } });
  assert.equal(targeted(base, { kind: "base", template: "https://x.getdx.com/{id}/api" }, "acc 9".replace(" ", "_")).apiBase, "https://x.getdx.com/acc_9/api");
  assert.throws(() => targeted(base, { kind: "env", name: "X_ID" }, "a/../b"), /unsupported/);
});

test("targetId prefers the verified DX id, then the Staff Tools id", () => {
  assert.equal(targetId({ dx: { accountId: "dx1", staffId: "st1" } }), "dx1");
  assert.equal(targetId({ dx: { staffId: "st1" } }), "st1");
  assert.equal(targetId({}), "");
});

test("DX ghost tasks are keyed per account, signal and snapshot", () => {
  const sum = { at: Date.parse("2026-12-04"), current: { id: "open1" }, latest: { id: "s5" } } as unknown as DxSummary;
  assert.equal(signalKey("a1", sum, { kind: "dxi", text: "DXI down 3 pts" }), "dx:a1:dxi:s5");
  assert.equal(signalKey("a1", sum, { kind: "driver", text: "Deep Work down 6 pts (now 61)" }), "dx:a1:driver:s5:Deep Work");
  assert.equal(signalKey("a1", sum, { kind: "open", text: "Snapshot in progress" }), "dx:a1:open:open1");
  assert.equal(signalKey("a1", sum, { kind: "stale", text: "No snapshot in 200 days" }), "dx:a1:stale:s5:2026-12");
});
