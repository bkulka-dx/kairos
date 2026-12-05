#!/usr/bin/env node
// Fake `dx` for tests (DX_CLI_BIN=tests/fixtures/dx-stub.mjs). Echoes what it was called with as JSON, so tests can
// assert argv, that the token arrived only via env, and that stdin bodies came through. Never prints the token itself.
import { appendFileSync, readFileSync, existsSync } from "node:fs";
const require_append = (f, argv) => appendFileSync(f, JSON.stringify(argv) + "\n");
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  const argv = process.argv.slice(2);
  const tok = process.env.DX_API_TOKEN ?? "";
  if (argv.includes("fail")) { process.stderr.write(`boom with token ${tok}\n`); process.exit(3); }
  if (argv.includes("whoami")) { console.log(JSON.stringify({ account: { id: process.env.STUB_ACCOUNT_ID ?? "acc1", name: "Stub Co" }, token_type: "account" })); return; }
  if (process.env.STUB_LOG) require_append(process.env.STUB_LOG, argv);
  const cmd = argv.filter((a) => !a.startsWith("--") && !["tasks", "tasks-benbot", "tasks-mcp"].includes(a)).slice(0, 3).join(" ");
  console.log(JSON.stringify({ cmd, nonce: process.env.STUB_NONCE_FILE && existsSync(process.env.STUB_NONCE_FILE) ? readFileSync(process.env.STUB_NONCE_FILE, "utf8") : null, argv, tokenInEnv: tok.length > 0, tokenInArgv: tok !== "" && argv.some((a) => a.includes(tok)), stdin: input, apiBase: process.env.DX_API_BASE_URL ?? null }));
});
