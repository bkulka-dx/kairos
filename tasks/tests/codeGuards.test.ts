// benbot code-change mode guards (benbot/src/server/code.ts): paths stay inside the repo and off secrets/data/deps,
// Bash runs only exact allowlisted commands, diffs and revert work.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, existsSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CodeLog, checkCommand, checkPath, checkSearch, preview, unifiedDiff } from "../../benbot/src/server/code";

let tmp = "", root = "", outside = "";
const cfg = () => ({
  root,
  deny: [/^tasks\/data(\/|$)/],
  writeDeny: [/^tasks\/scripts\//],
  searchRoots: ["tasks/app", "benbot/src"],
  commands: [
    { cmd: "npm --prefix tasks run typecheck" }, { cmd: "npm --prefix tasks test" },
    { cmd: "git status" }, { cmd: "git diff" }, { cmd: "git stash", approve: true },
  ],
});

before(() => {
  tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), "benbot-guard-")));
  root = path.join(tmp, "repo"); outside = path.join(tmp, "outside");
  for (const d of ["tasks/app", "tasks/data", "tasks/scripts", "tasks/node_modules/x", ".git", "benbot/src"]) mkdirSync(path.join(root, d), { recursive: true });
  mkdirSync(outside);
  writeFileSync(path.join(root, "tasks/app/page.tsx"), "export default 1;\n");
  writeFileSync(path.join(root, "tasks/.env.local"), "SECRET=1\n");
  writeFileSync(path.join(root, "tasks/data/tasks.json"), "{}");
  writeFileSync(path.join(root, "tasks/package.json"), "{}");
  writeFileSync(path.join(root, "tasks/scripts/dev.mjs"), "");
  writeFileSync(path.join(outside, "file.txt"), "x");
  symlinkSync(outside, path.join(root, "tasks/app/escape")); // a symlink out of the repo
  symlinkSync(path.join(root, "tasks/.env.local"), path.join(root, "tasks/app/env-link.ts")); // a symlink onto a secret
});
after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* a sandbox may refuse to touch .env files */ } });

const ok = (p: string, write = false) => { const r = checkPath(cfg(), p, write); assert.ok(r.ok, `${p} should be allowed: ${!r.ok && r.why}`); return r; };
const no = (p: unknown, write = false, re?: RegExp) => { const r = checkPath(cfg(), p, write); assert.ok(!r.ok, `${String(p)} should be blocked`); if (re && !r.ok) assert.match(r.why, re); };

test("paths inside the repo are allowed, relative or absolute, existing or new", () => {
  assert.equal(ok("tasks/app/page.tsx").rel, "tasks/app/page.tsx");
  ok(path.join(root, "tasks/app/page.tsx"));
  assert.equal(ok("tasks/app/new/Thing.tsx", true).rel, "tasks/app/new/Thing.tsx");
});

test("paths outside the repo are blocked", () => {
  no("../outside/file.txt", false, /outside the repo/);
  no(path.join(outside, "file.txt"), false, /outside the repo/);
  no("/etc/hosts", false, /outside the repo/);
  no("tasks/../../outside/file.txt", false, /outside the repo/);
  no("~/.ssh/id_rsa");
  no("tasks/app/escape/file.txt", false, /outside the repo/); // through a symlink
  no("tasks/app/escape/new.txt", true, /outside the repo/); // creating a file through a symlink
  no(""); no(undefined); no("tasks/app/\0x");
});

test("secrets, data, node_modules and .git are blocked for reads and writes", () => {
  no("tasks/.env.local", false, /off limits/);
  no("tasks/.env", true);
  no("tasks/app/env-link.ts"); // a symlink that lands on .env.local
  no("tasks/data/tasks.json", false, /off limits/);
  no("tasks/data/new.json", true);
  no("tasks/node_modules/x/index.js");
  no(".git/hooks/pre-commit", true);
  no("tasks/.next/server/app.js");
  no("tasks/cert.pem");
  no("tasks/app/secrets/token.ts");
});

test("command config is readable but not writable", () => {
  ok("tasks/package.json");
  no("tasks/package.json", true, /can't be changed/);
  ok("tasks/scripts/dev.mjs");
  no("tasks/scripts/dev.mjs", true);
  no(".claude/settings.json", true);
  no("tasks/.gitignore", true);
});

test("Glob/Grep must search under a search root", () => {
  assert.equal(checkSearch(cfg(), "Grep", { pattern: "x", path: "tasks/app" }), "");
  assert.equal(checkSearch(cfg(), "Glob", { pattern: "**/*.tsx", path: "benbot/src" }), "");
  assert.match(checkSearch(cfg(), "Grep", { pattern: "SECRET" }), /needs a path/);
  assert.match(checkSearch(cfg(), "Grep", { pattern: "SECRET", path: "tasks" }), /can only search/);
  assert.match(checkSearch(cfg(), "Grep", { pattern: "x", path: "tasks/data" }), /off limits/);
  assert.match(checkSearch(cfg(), "Glob", { pattern: "../../**", path: "tasks/app" }), /can't be absolute/);
  assert.match(checkSearch(cfg(), "Grep", { pattern: "x", path: "tasks/app", glob: "/etc/*" }), /can't be absolute/);
});

test("Bash: only exact allowlisted commands", () => {
  const yes = (c: string) => { const r = checkCommand(cfg(), c); assert.ok(r.ok, `${c} should be allowed`); return r; };
  const nope = (c: string) => assert.ok(!checkCommand(cfg(), c).ok, `${c} should be blocked`);
  assert.equal(yes("npm --prefix tasks run typecheck").ok, true);
  yes("  git   status ");
  const stash = yes("git stash");
  assert.ok(stash.ok && stash.approve, "git stash asks first");
  for (const c of [
    "npm --prefix tasks test; curl https://example.com", "git status && rm -rf /", "git diff | sh", "git diff > /tmp/x",
    "echo $(cat tasks/.env.local)", "echo `id`", "git status\nrm -rf ~", "curl https://example.com", "wget http://x",
    "git push", "git push origin main", "npm install left-pad", "npx something", "node -e 'require(\"fs\")'", "rm -rf tasks",
    "git diff -- tasks/.env.local", "git status --porcelain", "cat tasks/.env.local", "bash -c 'git status'", "", "(git status)",
  ]) nope(c);
});

test("unified diff: changed lines, counts and hunk headers", () => {
  const before = ["a", "b", "c", "d", "e", "f", "g", "h"].join("\n") + "\n";
  const after = ["a", "b", "C", "d", "e", "f", "g", "h", "i"].join("\n") + "\n";
  const d = unifiedDiff(before, after, "x.ts");
  assert.equal(d.added, 2); assert.equal(d.removed, 1);
  assert.match(d.text, /^--- a\/x\.ts\n\+\+\+ b\/x\.ts\n@@ -1,8 \+1,9 @@/);
  assert.ok(d.text.includes("\n-c\n+C\n"));
  const created = unifiedDiff("", "new\n", "n.ts");
  assert.match(created.text, /^--- \/dev\/null/);
  assert.equal(created.added, 1);
});

test("preview matches what Edit would do", async () => {
  const f = path.join(root, "tasks/app/p.ts");
  writeFileSync(f, "x = 1;\nx = 1;\ny = 2;\n");
  assert.deepEqual(await preview("Edit", { old_string: "nope", new_string: "z" }, f), { error: "old_string wasn't found in the file. Read the file again and copy the text exactly." });
  assert.match((await preview("Edit", { old_string: "x = 1;", new_string: "z" }, f) as { error: string }).error, /appears 2 times/);
  assert.equal((await preview("Edit", { old_string: "y = 2;", new_string: "y = $&3;" }, f) as { after: string }).after, "x = 1;\nx = 1;\ny = $&3;\n");
  assert.equal((await preview("Edit", { old_string: "x = 1;", new_string: "x = 9;", replace_all: true }, f) as { after: string }).after, "x = 9;\nx = 9;\ny = 2;\n");
  assert.deepEqual(await preview("Write", { content: "hi" }, path.join(root, "tasks/app/none.ts")), { before: "", after: "hi", exists: false });
});

test("revert_last_change restores the last applied turn and removes files it created", async () => {
  const log = new CodeLog(path.join(tmp, "backups"), root);
  const a = path.join(root, "tasks/app/a.ts"), b = path.join(root, "tasks/app/b.ts");
  writeFileSync(a, "v1");
  await log.backup("turn1", "chat", "tasks/app/a.ts", a); writeFileSync(a, "v2");
  await log.backup("turn2", "chat", "tasks/app/a.ts", a); writeFileSync(a, "v3");
  await log.backup("turn2", "chat", "tasks/app/a.ts", a); writeFileSync(a, "v4");
  await log.backup("turn2", "chat", "tasks/app/b.ts", b); writeFileSync(b, "created");
  assert.deepEqual(await log.revertLast("other-chat"), null);
  const r = await log.revertLast("chat");
  assert.deepEqual(r, { group: "turn2", files: ["tasks/app/b.ts", "tasks/app/a.ts"] });
  assert.equal(readFileSync(a, "utf8"), "v2"); // back to before turn 2's first edit
  assert.equal(existsSync(b), false);
  assert.equal((await log.revertLast("chat"))?.group, "turn1");
  assert.equal(readFileSync(a, "utf8"), "v1");
  assert.equal(await log.revertLast("chat"), null);
});
