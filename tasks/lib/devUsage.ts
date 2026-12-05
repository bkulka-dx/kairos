// Development usage (server only): what Claude Code sessions working on this repo used, read from Claude Code's own
// transcripts (~/.claude/projects/<project>/<session>.jsonl, plus subagent transcripts). Exact per-message `usage`, never
// estimated. Shown in the AI usage tab as the "claude-code" feature, one record per session per day.
//
// - Projects: every Claude Code project whose folder is this workspace or inside it (tasks, benbot, notes…).
// - Sessions started by the Agent SDK (entrypoint "sdk-ts"/"sdk-py": benbot chats, the syncs) are skipped: the app
//   already logs those calls itself (lib/aiUsageStore.ts), so counting them here would count them twice.
// - Nothing is copied into the usage log; transcripts are re-read when they change (cached by mtime and size).
//
// Settings (.env.local): DEV_USAGE=off to leave Claude Code sessions out.
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Tokens } from "benbot/server";
import { KEEP_DAYS, toRecord, type UsageRecord } from "./aiUsage";

const ROOT = path.resolve(process.cwd(), "..");
const PROJECTS = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
/** Claude Code's folder name for a project path: every character that isn't a letter or digit becomes "-". */
const slug = (p: string) => p.replace(/[^A-Za-z0-9]/g, "-");

type Day = { session: string; day: string; first: number; last: number; client: string; byModel: Record<string, Tokens & { messages: number }> };
type FileEntry = { mtimeMs: number; size: number; days: Day[] };
const G = globalThis as unknown as { __devUsage?: Map<string, FileEntry> };
const cache = (G.__devUsage ??= new Map());

const pad = (n: number) => String(n).padStart(2, "0");
const dayOf = (ts: number) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

type Usage = {
  input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_1h_input_tokens?: number };
};

/** Per session-day token totals from one transcript, or [] for an SDK session. */
export function parseTranscript(text: string, since = 0): Day[] {
  const msgs = new Map<string, { ts: number; model: string; usage: Usage; session: string }>();
  let client = "";
  for (const line of text.split("\n")) {
    if (!line.includes('"assistant"') && !(client === "" && line.includes('"entrypoint"'))) continue;
    let d: { type?: string; entrypoint?: string; sessionId?: string; timestamp?: string; message?: { id?: string; model?: string; usage?: Usage } };
    try { d = JSON.parse(line); } catch { continue; }
    if (!client && d.entrypoint) {
      client = d.entrypoint;
      if (/^sdk/.test(client)) return []; // benbot / syncs: already in the usage log
    }
    const m = d.message;
    if (d.type !== "assistant" || !m?.usage || !m.model || m.model === "<synthetic>") continue;
    const ts = Date.parse(d.timestamp ?? "");
    if (!(ts >= since)) continue;
    // A message is written once per content block, each line repeating the same usage: count it once.
    msgs.set(m.id ?? `${ts}:${msgs.size}`, { ts, model: m.model, usage: m.usage, session: d.sessionId ?? "" });
  }
  const days = new Map<string, Day>();
  for (const x of msgs.values()) {
    const key = `${x.session}:${dayOf(x.ts)}`;
    const day = days.get(key) ?? days.set(key, { session: x.session, day: dayOf(x.ts), first: x.ts, last: x.ts, client: client || "cli", byModel: {} }).get(key)!;
    day.first = Math.min(day.first, x.ts); day.last = Math.max(day.last, x.ts);
    const t = (day.byModel[x.model] ??= { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cache_write_1h_tokens: 0, messages: 0 });
    t.input_tokens += x.usage.input_tokens ?? 0;
    t.output_tokens += x.usage.output_tokens ?? 0;
    t.cache_read_tokens += x.usage.cache_read_input_tokens ?? 0;
    t.cache_write_tokens += x.usage.cache_creation_input_tokens ?? 0;
    t.cache_write_1h_tokens! += x.usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    t.messages++;
  }
  return [...days.values()];
}

async function transcriptFiles(): Promise<string[]> {
  const base = PROJECTS(), mine = slug(ROOT);
  const dirs = (await fs.readdir(base).catch(() => [] as string[])).filter((d) => d === mine || d.startsWith(mine + "-"));
  const out: string[] = [];
  for (const d of dirs) {
    const dir = path.join(base, d);
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.isFile() && e.name.endsWith(".jsonl")) out.push(path.join(dir, e.name));
      else if (e.isDirectory()) {
        const sub = path.join(dir, e.name, "subagents");
        for (const f of await fs.readdir(sub).catch(() => [] as string[])) if (f.endsWith(".jsonl")) out.push(path.join(sub, f));
      }
    }
  }
  return out;
}

/** Claude Code development usage as usage records (feature "claude-code"), for the last 90 days. */
export async function devUsageRecords(now = Date.now()): Promise<UsageRecord[]> {
  if (/^(off|false|0|no)$/i.test(process.env.DEV_USAGE ?? "")) return [];
  const since = now - KEEP_DAYS * 86_400_000;
  const files = await transcriptFiles();
  const days: Day[] = [];
  for (const f of files) {
    const st = await fs.stat(f).catch(() => null);
    if (!st || st.mtimeMs < since) continue;
    let hit = cache.get(f);
    if (!hit || hit.mtimeMs !== st.mtimeMs || hit.size !== st.size) {
      const text = await fs.readFile(f, "utf8").catch(() => "");
      hit = { mtimeMs: st.mtimeMs, size: st.size, days: parseTranscript(text, since) };
      cache.set(f, hit);
    }
    days.push(...hit.days);
  }
  // A session's main and subagent transcripts land on the same session-day.
  const merged = new Map<string, Day>();
  for (const d of days) {
    const key = `${d.session}:${d.day}`, cur = merged.get(key);
    if (!cur) { merged.set(key, { ...d, byModel: Object.fromEntries(Object.entries(d.byModel).map(([k, v]) => [k, { ...v }])) }); continue; }
    cur.first = Math.min(cur.first, d.first); cur.last = Math.max(cur.last, d.last);
    for (const [m, t] of Object.entries(d.byModel)) {
      const c = (cur.byModel[m] ??= { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cache_write_1h_tokens: 0, messages: 0 });
      c.input_tokens += t.input_tokens; c.output_tokens += t.output_tokens; c.cache_read_tokens += t.cache_read_tokens;
      c.cache_write_tokens += t.cache_write_tokens; c.cache_write_1h_tokens! += t.cache_write_1h_tokens ?? 0; c.messages += t.messages;
    }
  }
  return [...merged.values()].map((d) => {
    const models = Object.entries(d.byModel);
    const main = models.sort((a, b) => b[1].output_tokens - a[1].output_tokens)[0]?.[0] ?? "unknown";
    const sum = (k: keyof Tokens) => models.reduce((n, [, t]) => n + (t[k] ?? 0), 0);
    const by_model = Object.fromEntries(models.map(([m, { messages: _m, ...t }]) => [m, t]));
    return toRecord({
      ts: d.first, feature: "claude-code", model: main, duration_ms: d.last - d.first, ok: true, session_id: d.session,
      input_tokens: sum("input_tokens"), output_tokens: sum("output_tokens"), cache_read_tokens: sum("cache_read_tokens"),
      cache_write_tokens: sum("cache_write_tokens"), cache_write_1h_tokens: sum("cache_write_1h_tokens"),
      calls: models.reduce((n, [, t]) => n + t.messages, 0), client: d.client,
      ...(models.length > 1 && { by_model }),
    }, `cc:${d.session}:${d.day}`);
  });
}
