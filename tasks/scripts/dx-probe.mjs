#!/usr/bin/env node
// Phase-0 DX probe (read-only): runs every read command in lib/dx/cli.ts's registry against one real connection and
// records the SHAPE of each JSON response (keys and value types, never values) in tests/fixtures/dx/shapes.json, so the
// parsers in lib/dx.ts can be pinned to real output. Nothing customer-identifying is written: strings become "string",
// numbers "number", arrays keep one merged element shape.
//
//   node scripts/dx-probe.mjs --account <tasks account id>     # uses that account's org token from the Keychain
//   node scripts/dx-probe.mjs --staff [--target-env NAME=ID]   # uses the staff token (try targeting a customer account)
//
// Needs network access to DX (api.getdx.com or the account's API base). Survey comment commands are skipped.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const SERVICE = process.env.DX_KEYCHAIN_SERVICE || "tasks-dx";
const BIN = process.env.DX_CLI_BIN || "dx";

const run = (bin, argv, env) => new Promise((res) => {
  const p = spawn(bin, argv, { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  const t = setTimeout(() => p.kill("SIGKILL"), 90_000);
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
  p.on("close", (code) => { clearTimeout(t); res({ code, out, err }); });
  p.on("error", (e) => { clearTimeout(t); res({ code: -1, out: "", err: String(e) }); });
});

const item = args.includes("--staff") ? (process.env.DX_STAFF_KEYCHAIN_ACCOUNT || "staff") : opt("--account");
if (!item) { console.error("Usage: node scripts/dx-probe.mjs --account <tasks account id> | --staff [--target-env NAME=ID]"); process.exit(2); }
const kc = await run("security", ["find-generic-password", "-s", SERVICE, "-a", item, "-w"], process.env);
if (kc.code !== 0) { console.error(`No Keychain item ${SERVICE}/${item} (security exited ${kc.code}).`); process.exit(1); }
const token = kc.out.trim();
const env = { ...process.env, DX_API_TOKEN: token };
const te = opt("--target-env");
if (te) { const [k, v] = te.split("="); env[k] = v; }
const redact = (s) => s.split(token).join("•••").slice(0, 400);

/** Value → shape. Arrays merge their elements' shapes; objects keep keys. */
function shape(v, depth = 0) {
  if (v === null) return "null";
  if (Array.isArray(v)) return v.length ? [v.slice(0, 20).map((x) => shape(x, depth + 1)).reduce(merge)] : [];
  if (typeof v === "object") return depth > 8 ? "object" : Object.fromEntries(Object.keys(v).sort().map((k) => [k, shape(v[k], depth + 1)]));
  return typeof v;
}
function merge(a, b) {
  if (JSON.stringify(a) === JSON.stringify(b)) return a;
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const o = { ...a };
    for (const k of Object.keys(b)) o[k] = k in o ? merge(o[k], b[k]) : b[k];
    return o;
  }
  return [a, b].flat().filter((x, i, all) => all.findIndex((y) => JSON.stringify(y) === JSON.stringify(x)) === i).join(" | ");
}
const ids = (j) => {
  const list = Array.isArray(j) ? j : Object.values(j ?? {}).find(Array.isArray) ?? j?.data ?? [];
  return Array.isArray(list) ? list.map((x) => x?.id ?? x?.identifier).filter(Boolean) : [];
};

// The read commands to probe, with how to fill in required args from earlier results.
const src = readFileSync(path.join(ROOT, "lib/dx/cli.ts"), "utf8");
const reads = [...src.matchAll(/^\s*"([a-zA-Z ]+)": \{ kind: "read"/gm)].map((m) => m[1]).filter((c) => !/whoami|doctor/.test(c));
const out = { probed_at: new Date().toISOString(), cli: (await run(BIN, ["--version"], env)).out.trim(), via: args.includes("--staff") ? "staff" : "org", commands: {} };

const call = async (cmd, extra = []) => {
  const r = await run(BIN, ["--json", "--agent", "tasks-probe", ...cmd.split(" "), ...extra], env);
  if (r.code !== 0) return { error: redact(r.err || r.out) };
  try { return { json: JSON.parse(r.out) }; } catch { return { error: "non-JSON output" }; }
};

const who = await call("auth whoami");
out.commands["auth whoami"] = who.error ? { error: who.error } : { shape: shape(who.json) };
console.log("whoami:", who.error ?? "ok");

const snaps = await call("snapshots list");
const snapId = snaps.json ? ids(snaps.json).at(-1) ?? ids(snaps.json)[0] : undefined;
const firsts = {};
for (const cmd of ["scorecards list", "catalog entities list", "studio reports list", "studio variables list", "teams list", "workflows list"]) {
  const r = await call(cmd); firsts[cmd] = r.json ? ids(r.json)[0] : undefined;
}
const fill = {
  id: snapId, "scorecards info": firsts["scorecards list"], "catalog entities info": firsts["catalog entities list"],
  "catalog entities scorecards": firsts["catalog entities list"], "catalog entities tasks": firsts["catalog entities list"],
  "studio reports info": firsts["studio reports list"], "studio variables info": firsts["studio variables list"],
};
for (const cmd of reads) {
  if (/Comments/.test(cmd)) continue; // customer free text: never probed
  let extra = [];
  if (/^snapshots (info|\w+Scores list|snapshotTeams list|allocationPercentages list)$/.test(cmd)) { if (!snapId) { out.commands[cmd] = { skipped: "no snapshot" }; continue; } extra = ["--id", snapId]; }
  else if (fill[cmd]) extra = ["--", fill[cmd]];
  else if (/ info$| scorecards$| tasks$|links list|workflowRuns info|relationEdges|findByMembers|linkableAccounts|studio query/.test(cmd)) { out.commands[cmd] = { skipped: "needs an id" }; continue; }
  const r = await call(cmd, extra);
  out.commands[cmd] = r.error ? { error: r.error } : { shape: shape(r.json) };
  console.log(cmd.padEnd(40), r.error ? "✖ " + r.error.slice(0, 80) : "✔");
}
// Data Studio: is information_schema queryable?
const q = await call("studio query", ["--", "SELECT table_name FROM information_schema.tables LIMIT 3"]);
out.information_schema = q.error ? { ok: false, error: q.error } : { ok: true, shape: shape(q.json) };
console.log("information_schema:", q.error ? "✖ " + q.error.slice(0, 80) : "✔");

mkdirSync(path.join(ROOT, "tests/fixtures/dx"), { recursive: true });
const file = path.join(ROOT, "tests/fixtures/dx", `shapes-${out.via}.json`);
writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
console.log("\nShapes (no values) written to", path.relative(ROOT, file));
