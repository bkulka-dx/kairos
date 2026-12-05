// Claude context (lib/entityContext.ts): change summaries, the store logging MCP writes with their `why`, and remember / forget / get_*.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { migrate, type State, type Task } from "../lib/model";

const dir = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), "ctx-test-"));
process.env.TASKS_FILE = path.join(dir, "tasks.json");
process.env.CONTEXT_DIR = path.join(dir, "context");

const task = (id: string, num: number, o: Partial<Task> = {}) => ({ id, num, title: `Task ${num}`, desc: "", done: false, pri: 3, due: "2026-12-04", created: 0, projId: null, initId: null, ...o }) as Task;
const base = (): State => migrate({
  version: 2, tasks: [task("t1", 1), task("t2", 2)], projects: [{ id: "p1", name: "Work", color: "#000", initiatives: [] }],
  accounts: [{ id: "acme", name: "Acme", health: "healthy", notes: "", contacts: [], created: 0 }], people: [{ id: "ann", name: "Ann Lee", created: 0 }], tickets: [],
});

test("diffItems summarizes field changes with names, completions, creates and deletes", async () => {
  const { diffItems } = await import("../lib/entityContext");
  const s = base();
  const next: State = { ...s, tasks: [{ ...s.tasks[0], due: "2026-12-06", pri: 1, projId: "p1", accountId: "acme", people: ["ann"], done: true }, task("t3", 3)] };
  const d = diffItems(s, next);
  const t1 = d.find((x) => x.id === "t1")!.text;
  assert.match(t1, /due: 2026-12-04 → 2026-12-06/);
  assert.match(t1, /priority: P3 → P1/);
  assert.match(t1, /project: none → Work/);
  assert.match(t1, /account: none → Acme/);
  assert.match(t1, /people: none → Ann Lee/);
  assert.match(t1, /completed/);
  assert.deepEqual(d.filter((x) => x.id !== "t1").map((x) => [x.id, x.text]).sort(), [["t2", "deleted"], ["t3", "created"]]);
});

test("logOp records each touched item with tool, who and why; renderContext shows notes, then history", async () => {
  const { appendContext, logOp, readContext, removeContext, renderContext } = await import("../lib/entityContext");
  const s = base();
  await logOp(s, { ...s, tasks: [{ ...s.tasks[0], due: "2026-12-08" }, s.tasks[1]] }, { tool: "update_task", why: "Customer asked to push to Tuesday" }, "benbot");
  const [op] = await readContext("task", "t1");
  assert.deepEqual([op.kind, op.tool, op.by, op.why], ["op", "update_task", "benbot", "Customer asked to push to Tuesday"]);
  assert.match(op.text, /due: 2026-12-04 → 2026-12-08/);
  assert.deepEqual(await readContext("task", "t2"), [], "untouched items get nothing");

  const [note] = await appendContext("task", "t1", [{ kind: "note", by: "benbot", text: "Ann owns the rollout.", why: "the user said" }]);
  const out = renderContext("task T-1", await readContext("task", "t1"));
  assert.ok(out.indexOf("Ann owns the rollout") < out.indexOf("why: Customer asked"), "notes before history");
  assert.match(out, new RegExp(`\\[${note.id}\\]`));
  assert.equal(renderContext("task T-1", await readContext("task", "t1"), { ops: 0 }).includes("History"), false);

  assert.equal(await removeContext("task", "t1", [note.id]), 1);
  assert.deepEqual((await readContext("task", "t1")).map((e) => e.kind), ["op"]);
  assert.equal(renderContext("x", []), "");
});

test("a bulk write (over 40 items) isn't logged per item", async () => {
  const { logOp, readContext } = await import("../lib/entityContext");
  const s = base();
  const many = Array.from({ length: 41 }, (_, i) => task(`b${i}`, 100 + i));
  await logOp(s, { ...s, tasks: [...s.tasks, ...many] }, { tool: "x" }, "mcp");
  assert.deepEqual(await readContext("task", "b0"), []);
});
