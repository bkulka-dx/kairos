// Drag and drop in the task list: group drop targets, what a drop changes, and flat-list row drops (lib/model.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { dropLabel, dropPatch, groupTasks, rowDrop, type State, type Task } from "../lib/model";

const TODAY = "2026-12-03";
const task = (id: string, x: Partial<Task> = {}): Task => ({ id, title: id, desc: "", done: false, due: TODAY, pri: 4, projId: null, initId: null, created: 0, ...x });
const S: State = {
  version: 2, tasks: [], accounts: [], people: [], tickets: [], suggestions: [], rules: [], notes: [],
  projects: [{ id: "p1", name: "Alpha", color: "#000", initiatives: [{ id: "i1", name: "Launch" }] }],
} as unknown as State;

test("priority groups carry their priority; dropping into another tier changes only pri", () => {
  const gs = groupTasks([task("a", { pri: 2 })], "pri", S, "all", TODAY);
  assert.deepEqual(gs.map((g) => g.key), ["p2"]);
  const all = groupTasks([task("a", { pri: 2 })], "pri", S, "all", TODAY, true);
  assert.deepEqual(all.map((g) => g.key), ["p1", "p2", "p3", "p4"]);
  assert.deepEqual(dropPatch(task("a", { pri: 2 }), all[0].drop), { pri: 1 });
  assert.equal(dropPatch(task("a", { pri: 2 }), all[1].drop), null); // its own tier
});

test("date groups: drop sets due (or clears it); Overdue and meeting dates aren't targets", () => {
  const gs = groupTasks([task("a", { due: "2026-12-01" }), task("b", { due: "2026-12-09" })], "due", S, "all", TODAY, true);
  const by = Object.fromEntries(gs.map((g) => [g.key, g]));
  assert.ok(by[TODAY] && by["2026-12-04"] && by.nodate, "keeps Today, Tomorrow and No date while dragging");
  assert.equal(by.overdue.drop, undefined);
  assert.deepEqual(dropPatch(task("a", { due: "2026-12-01" }), by["2026-12-09"].drop), { due: "2026-12-09" });
  assert.deepEqual(dropPatch(task("a"), by.nodate.drop), { due: null });
  const mtg = task("m", { meeting: { start: "", end: "" } as Task["meeting"] });
  assert.equal(dropPatch(mtg, by["2026-12-09"].drop), null);
});

test("project groups: into a project clears the initiative; into an initiative sets both", () => {
  const gs = groupTasks([task("a")], "project", S, "all", TODAY, true);
  const alpha = gs.find((g) => g.key === "p1")!;
  assert.deepEqual(dropPatch(task("a"), alpha.drop), { projId: "p1" });
  assert.deepEqual(dropPatch(task("a"), alpha.children![0].drop), { projId: "p1", initId: "i1" });
  assert.deepEqual(dropPatch(task("a", { projId: "p1", initId: "i1" }), alpha.drop), { initId: null });
  assert.deepEqual(dropPatch(task("a", { projId: "p1", initId: "i1" }), gs.find((g) => g.key === "inbox")!.drop), { projId: null, initId: null });
  assert.equal(dropLabel({ initId: "i1" }, S), "Launch");
  assert.equal(dropLabel({ projId: "p1", initId: null }, S), "Alpha");
});

test("flat list sorted by priority or date: dropping on a task takes its priority or date", () => {
  assert.deepEqual(rowDrop(task("t", { pri: 1 }), "pri", TODAY), { pri: 1 });
  assert.deepEqual(rowDrop(task("t", { due: "2026-12-05" }), "due", TODAY), { due: "2026-12-05" });
  assert.equal(rowDrop(task("t", { due: "2026-11-30" }), "due", TODAY), undefined); // not onto an overdue date
  assert.equal(rowDrop(task("t"), "title", TODAY), undefined);
});
