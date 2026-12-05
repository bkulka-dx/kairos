// The daily sync (server only): the app's one scheduled calibration run.
//
// Every day at DAILY_SYNC_TIME (06:00; catches up if the app starts later) the app runs the /daily-sync skill headlessly through
// this machine's Claude Code login. That skill runs /slack-sync (CE tickets, the people on them, synced docs from Slack canvases and
// files), /google-sync (meetings, email, and /docs-sync + /sheets-sync for synced docs from Google) and /confluence-sync (/notes-sync,
// then synced docs from Confluence pages; lib/docSync.ts). The skills are the one definition of what a sync does, so the 06:00 run and a manual /daily-sync behave the same.
//
// The run is unattended, so every tool call is checked against an allowlist in a PreToolUse hook. Hooks run even when the user's
// own permission rules would auto-allow a call. The allowlist is the `allowed-tools` frontmatter of the skills in SKILLS, plus:
//   - Skill, for those skills only
//   - Bash, for the two exact curl shapes the skills use: the Gravatar photo check and the local /api fallbacks
// Anything else is denied.
//
// Settings (.env.local, all optional):
//   DAILY_SYNC=off                 turn the scheduled run off (/daily-sync still works by hand)
//   DAILY_SYNC_TIME=06:00          when to run each day
//   DAILY_SYNC_MODEL=claude-sonnet-5-5
import { promises as fs } from "fs";
import path from "path";
import { query, type CanUseTool, type HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { explain, trackQuery } from "benbot/server";
import { currentAi } from "./aiContext";
import { refreshAllOverviews } from "./accountOverview";
import { aiRun } from "./aiUsageStore";
import { heldPrompt, waitForServers } from "./agentWait";
import { addDays } from "./model";
import { runSync as runGoogleSync } from "./gcal";
import { runNotes } from "./notes";
import { markStart } from "./jobClock";

const cfg = () => ({
  enabled: !/^(off|false|0|no)$/i.test(process.env.DAILY_SYNC ?? ""),
  time: /^\d{1,2}:\d{2}$/.test(process.env.DAILY_SYNC_TIME ?? "") ? process.env.DAILY_SYNC_TIME! : "06:00",
  model: process.env.DAILY_SYNC_MODEL || "claude-sonnet-5-5",
});
/** For the per-sync status tools (tickets, gcal), which no longer have schedules of their own. */
export const dailySchedule = () => { const c = cfg(); return { enabled: c.enabled, time: c.time }; };

// ---------- run log ----------
const DATA_DIR = path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json"));
const META = path.join(DATA_DIR, "daily-sync.json");
export type DailyResult = { at: string; args?: string; report: string; turns?: number; costUsd?: number; denied?: string[] };
type Meta = { lastRun?: string; last?: DailyResult; lastError?: string; lastErrorAt?: string };
const readMeta = async (): Promise<Meta> => { try { return JSON.parse(await fs.readFile(/*turbopackIgnore: true*/ META, "utf8")); } catch { return {}; } };
const writeMeta = async (m: Meta) => { await fs.mkdir(DATA_DIR, { recursive: true }); await fs.writeFile(/*turbopackIgnore: true*/ META, JSON.stringify(m, null, 2)); };

export async function dailyStatus() {
  const c = cfg();
  const running = !!g.__dailyRunning && !g.__dailyStatusOnly;
  return {
    enabled: c.enabled, time: c.time, model: c.model, skill: "/daily-sync (runs /slack-sync, /google-sync, then /confluence-sync)", running,
    // Manual runs from the Sync button: which one is running, and how the last one went.
    sync: { running: g.__syncRunning ?? (running ? ("all" as const) : undefined), last: g.__syncLast },
    ...(await readMeta()),
  };
}

// ---------- the allowlist ----------
const SKILLS = ["daily-sync", "slack-sync", "google-sync", "confluence-sync", "notes-sync", "docs-sync", "sheets-sync"];
const SKILL_DIR = path.join(process.cwd(), ".claude", "skills");
const BASH = [
  // /slack-sync's profile-photo check
  /^curl -s -o \/dev\/null -w ["']?%\{http_code\}["']? ["']?https:\/\/secure\.gravatar\.com\/avatar\/[0-9a-f]{32,64}\?d=404["']?$/,
  // the skills' HTTP fallbacks when an MCP tool is missing (never /api/daily, so a run can't start another)
  /^curl -s (-X POST )?["']?http:\/\/(127\.0\.0\.1|localhost):\d+\/api\/(tickets|gcal|notes)["']?( -H ["']content-type: application\/json["'] -d '\{[^'`$;|&<>\\\n]*\}')?$/,
];

/** Tool names from the skills' `allowed-tools` lines (Bash patterns are handled by BASH above). */
async function allowedTools() {
  const names = new Set(["ToolSearch"]);
  for (const s of SKILLS) {
    const md = await fs.readFile(/*turbopackIgnore: true*/ path.join(SKILL_DIR, s, "SKILL.md"), "utf8");
    const line = md.match(/^allowed-tools:\s*(.+)$/m)?.[1] ?? "";
    for (const t of line.match(/Bash\([^)]*\)|\S+/g) ?? []) if (!t.startsWith("Bash(")) names.add(t);
  }
  return names;
}

function check(names: Set<string>, tool: string, input: Record<string, unknown>): string {
  if (tool === "Skill") return SKILLS.includes(String(input.skill ?? "").replace(/^\//, "")) ? "" : `Only ${SKILLS.map((x) => "/" + x).join(", ")} can run here.`;
  if (tool === "Bash") return BASH.some((re) => re.test(String(input.command ?? "").trim())) ? "" : "Only the skills' own curl checks can run here.";
  return names.has(tool) ? "" : `${tool} isn't in the daily sync's skills' allowed-tools.`;
}

// ---------- run ----------
/**
 * Run /daily-sync now (or one of its parts, `skill` = "slack-sync"). `args` is passed to the skill ("status" reports without syncing).
 * Only a full, real /daily-sync counts as the day's run (writes the run log).
 */
export async function runDaily(args = "", skill: "daily-sync" | "slack-sync" = "daily-sync"): Promise<DailyResult> {
  if (g.__dailyRunning) return g.__dailyRunning;
  const run = aiRun(skill, "daily-sync", async () => {
    const c = cfg();
    const aiRunId = currentAi()?.run ?? "";
    const denied: string[] = [];
    const logged = !args && skill === "daily-sync"; // only a full, real run is the day's run
    try {
      const names = await allowedTools();
      const guard: HookCallback = async (h) => {
        if (h.hook_event_name !== "PreToolUse") return {};
        const why = check(names, h.tool_name, (h.tool_input ?? {}) as Record<string, unknown>);
        if (!why) return {};
        denied.push(h.tool_name === "Bash" ? `Bash: ${String((h.tool_input as { command?: string })?.command ?? "").slice(0, 120)}` : h.tool_name);
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } };
      };
      const canUseTool: CanUseTool = async (name, input) => {
        const why = check(names, name, input);
        return why ? { behavior: "deny", message: why } : { behavior: "allow", updatedInput: input };
      };

      const env: Record<string, string | undefined> = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "tasks-daily-sync/0.1", MCP_TOOL_TIMEOUT: "600000" };
      delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN; // claude.ai connectors need the Claude Code login

      const held = heldPrompt(`/${skill}${args ? " " + args : ""}`);
      let connectErr = "";
      const q = query({
        prompt: held.prompt,
        options: {
          model: c.model, cwd: process.cwd(), maxTurns: 200, persistSession: false,
          // "user" loads the claude.ai connectors (the people sync needs Slack and Atlassian); "project" loads the skills.
          // The tasks server is named explicitly so this doesn't depend on .mcp.json being approved.
          settingSources: ["user", "project"], tools: ["Skill", "ToolSearch", "Bash"], strictMcpConfig: false,
          // x-ai-run ties the tools' task changes to this run in the usage log (lib/aiUsageStore.ts).
          mcpServers: { tasks: { type: "http", url: `http://127.0.0.1:${process.env.PORT || "3000"}/api/mcp`, headers: { "x-ai-run": aiRunId, "x-ai-origin": "daily-sync" } } },
          hooks: { PreToolUse: [{ hooks: [guard] }] }, canUseTool, permissionMode: "default", env,
        },
      });
      trackQuery(skill, q, { model: c.model });
      waitForServers(q, [/^tasks$/], [/slack/i, /atlassian/i]).catch(explain)
        .then((err) => { if (err) { connectErr = err; q.close(); } }).finally(held.release);

      let out: DailyResult | undefined;
      try {
        for await (const m of q) {
          if (m.type !== "result") continue;
          if (m.subtype !== "success") throw new Error(m.errors?.join("; ") || `Claude stopped (${m.subtype})`);
          if (m.is_error) throw new Error(m.result || "Claude returned an error");
          out = {
            at: new Date().toISOString(), ...(args && { args }), report: m.result?.trim() || "(no report)", turns: m.num_turns,
            costUsd: m.total_cost_usd, ...(denied.length && { denied: [...new Set(denied)] }),
          };
        }
      } catch (e) { if (!connectErr) throw e; }
      if (connectErr) throw new Error(`Couldn't start the daily sync: ${connectErr} Is the app's MCP server reachable at /api/mcp?`);
      if (!out) throw new Error("Claude ended without a report");
      if (logged) {
        // Account overviews last, so they see everything the sync brought in: new accounts get one from Opus, the rest are
        // updated by Haiku/Sonnet from what changed (lib/accountOverview.ts). A failure here doesn't fail the sync.
        const ov = await refreshAllOverviews().catch((e) => ({ results: [], errors: [{ account: "all", error: explain(e) }] }));
        const made = ov.results.filter((r) => r.changed);
        out.report += `\n\n**Account overviews:** ${made.length ? made.map((r) => `${r.account} (${r.model}: ${r.note})`).join("; ") : "no changes"}`
          + (ov.errors.length ? ` · failed: ${ov.errors.map((x) => `${x.account} (${x.error})`).join("; ")}` : "");
        await writeMeta({ lastRun: addDays(0), last: out });
      }
      console.log(`[${skill}] done${args ? ` (${args})` : ""} · ${out.turns ?? "?"} turns · $${(out.costUsd ?? 0).toFixed(2)}${out.denied ? ` · denied: ${out.denied.join(", ")}` : ""}`);
      return out;
    } catch (e) {
      const msg = explain(e);
      if (logged) await writeMeta({ ...(await readMeta()), lastRun: addDays(0), lastError: msg, lastErrorAt: new Date().toISOString() });
      throw new Error(msg);
    } finally {
      g.__dailyRunning = undefined;
    }
  });
  g.__dailyRunning = run;
  markStart("daily");
  g.__dailyStatusOnly = !!args;
  return run;
}

// ---------- schedule ----------
// One timer per process, calling through `g` so hot reloads run the latest code.
const g = globalThis as unknown as {
  __dailyStatusOnly?: boolean; __dailyStarted?: boolean; __dailyTick?: () => void; __dailyRunning?: Promise<DailyResult>;
  __syncRunning?: SyncKind; __syncLast?: SyncOutcome;
};

// ---------- manual sync (the Sync button) ----------
export type SyncKind = "all" | "slack" | "google" | "notes";
export type SyncOutcome = { kind: SyncKind; at: string; ok: boolean; summary: string };
const firstLine = (s: string) => { const l = s.split("\n").map((x) => x.replace(/^[#*\s-]+/, "").trim()).find(Boolean) ?? ""; return l.length > 160 ? l.slice(0, 157) + "…" : l; };

/** Start a sync in the background: everything (/daily-sync), just Slack (/slack-sync), or just Google Calendar. Poll dailyStatus().sync. */
export function startSync(kind: SyncKind): { started: boolean; running?: SyncKind } {
  const busy = g.__syncRunning ?? (g.__dailyRunning ? "all" : undefined);
  if (busy) return { started: false, running: busy };
  g.__syncRunning = kind;
  markStart("sync");
  const job: Promise<string> = kind === "google"
    ? runGoogleSync().then((r) => `${r.meetings} meetings · ${r.created} new · ${r.updated} changed · ${r.removed} removed`)
    : kind === "notes"
    ? runNotes().then((r) => `${r.pages} pages · ${r.created} new · ${r.updated} changed · ${r.suggested} action items suggested`)
    : runDaily("", kind === "slack" ? "slack-sync" : "daily-sync").then((r) => firstLine(r.report) || "Done");
  job.then((summary) => ({ ok: true, summary }), (e) => ({ ok: false, summary: explain(e) }))
    .then((o) => { g.__syncLast = { kind, at: new Date().toISOString(), ...o }; })
    .finally(() => { g.__syncRunning = undefined; });
  return { started: true };
}
g.__dailyTick = () => { tick(); };

async function tick() {
  const c = cfg();
  if (!c.enabled || g.__dailyRunning) return;
  const now = new Date();
  const [h, m] = c.time.split(":").map(Number);
  if (now.getHours() * 60 + now.getMinutes() < h * 60 + m) return;
  if ((await readMeta()).lastRun === addDays(0)) return; // once a day, including failed runs (retry with /daily-sync)
  await runDaily().catch((e) => console.error("[daily-sync] failed:", e.message));
}

/** Called once at server start (instrumentation.ts). */
export function startDaily() {
  if (g.__dailyStarted) return;
  g.__dailyStarted = true;
  if (!cfg().enabled) return;
  console.log(`[daily-sync] /daily-sync scheduled daily at ${cfg().time}`);
  setTimeout(() => g.__dailyTick?.(), 20_000).unref?.(); // let the server finish starting first
  setInterval(() => g.__dailyTick?.(), 60_000).unref?.();
}
