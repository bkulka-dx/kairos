// benbot code-change mode's staged workspace (benbot/src/server/stage.ts): edits stay out of the live repo until promoted,
// untouched files follow the live repo, conflicts aren't overwritten, node_modules links into the repo point at the stage.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CodeLog } from "../../benbot/src/server/code";
import { Stage } from "../../benbot/src/server/stage";

let tmp = "", live = "", stageRoot = "";
const w = (rel: string, s: string) => { mkdirSync(path.dirname(path.join(live, rel)), { recursive: true }); writeFileSync(path.join(live, rel), s); };
const r = (base: string, rel: string) => readFileSync(path.join(base, rel), "utf8");

before(() => {
  tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), "stage-test-")));
  live = path.join(tmp, "repo");
  stageRoot = path.join(tmp, "stage", "chat1");
  w("app/a.ts", "export const a = 1;\n");
  w("app/b.ts", "export const b = 1;\n");
  w("app/credentials.json", "{}");
  w("app/data/tasks.json", "{}");
  w("app/gen.d.ts", "// generated\n");
  w(".gitignore", "node_modules\ngen.d.ts\n");
  w("lib/index.ts", "export const lib = 1;\n");
  mkdirSync(path.join(live, "app/node_modules/dep"), { recursive: true });
  writeFileSync(path.join(live, "app/node_modules/dep/index.js"), "");
  symlinkSync("../../lib", path.join(live, "app/node_modules/lib")); // a file: dependency
  execFileSync("git", ["init", "-q"], { cwd: live });
});
after(() => rmSync(tmp, { recursive: true, force: true }));

const mk = () => new Stage({ live, root: stageRoot, deny: [/^app\/data(\/|$)/], include: ["app/gen.d.ts"] });

test("sync copies the repo's files, minus secrets and data, plus includes", async () => {
  const s = mk();
  await s.sync();
  assert.equal(r(stageRoot, "app/a.ts"), "export const a = 1;\n");
  assert.equal(r(stageRoot, "app/gen.d.ts"), "// generated\n");
  assert.ok(!existsSync(path.join(stageRoot, "app/credentials.json")));
  assert.ok(!existsSync(path.join(stageRoot, "app/data/tasks.json")));
  // node_modules: links to the live packages, except links into the repo, which go to the stage's copy.
  assert.equal(readlinkSync(path.join(stageRoot, "app/node_modules/dep")), path.join(live, "app/node_modules/dep"));
  assert.equal(readlinkSync(path.join(stageRoot, "app/node_modules/lib")), path.join(stageRoot, "lib"));
});

test("edits stay staged; untouched files follow the live repo; promote copies, backs up, and revert restores", async () => {
  const s = mk();
  await s.sync();
  await s.edited("app/a.ts", r(stageRoot, "app/a.ts"));
  writeFileSync(path.join(stageRoot, "app/a.ts"), "export const a = 2;\n");
  await s.edited("app/new.ts", null);
  writeFileSync(path.join(stageRoot, "app/new.ts"), "export const n = 1;\n");
  assert.equal(r(live, "app/a.ts"), "export const a = 1;\n"); // live untouched

  w("app/b.ts", "export const b = 2;\n"); // the user edits another file meanwhile
  const s2 = mk();
  await s2.sync(); // next turn: pending edits kept, the rest re-synced
  assert.deepEqual(s2.pending(), ["app/a.ts", "app/new.ts"]);
  assert.equal(r(stageRoot, "app/a.ts"), "export const a = 2;\n");
  assert.equal(r(stageRoot, "app/b.ts"), "export const b = 2;\n");

  const log = new CodeLog(path.join(tmp, "backups"), live);
  const p = await s2.promote(log, "g1", "chat1");
  assert.deepEqual(p, { files: ["app/a.ts", "app/new.ts"], conflicts: [] });
  await s2.done(p.files);
  assert.equal(r(live, "app/a.ts"), "export const a = 2;\n");
  assert.equal(r(live, "app/new.ts"), "export const n = 1;\n");
  assert.deepEqual(s2.pending(), []);

  const back = await log.revertLast("chat1");
  assert.deepEqual(back?.files.sort(), ["app/a.ts", "app/new.ts"]);
  await s2.reset(back!.files);
  assert.equal(r(live, "app/a.ts"), "export const a = 1;\n");
  assert.ok(!existsSync(path.join(live, "app/new.ts")));
  assert.equal(r(stageRoot, "app/a.ts"), "export const a = 1;\n");
  assert.ok(!existsSync(path.join(stageRoot, "app/new.ts")));
});

test("a file that changed live while staged is a conflict: nothing is promoted", async () => {
  const s = mk();
  await s.sync();
  await s.edited("app/a.ts", r(stageRoot, "app/a.ts"));
  writeFileSync(path.join(stageRoot, "app/a.ts"), "export const a = 3;\n");
  await s.edited("app/b.ts", r(stageRoot, "app/b.ts"));
  writeFileSync(path.join(stageRoot, "app/b.ts"), "export const b = 3;\n");
  w("app/a.ts", "export const a = 99;\n"); // someone else changed it live
  const p = await s.promote(new CodeLog(path.join(tmp, "backups"), live), "g2", "chat1");
  assert.deepEqual(p, { files: [], conflicts: ["app/a.ts"] });
  assert.equal(r(live, "app/b.ts"), "export const b = 2;\n"); // not promoted either
  await s.reset(p.conflicts);
  assert.equal(r(stageRoot, "app/a.ts"), "export const a = 99;\n");
  assert.deepEqual(s.pending(), ["app/b.ts"]);
});
