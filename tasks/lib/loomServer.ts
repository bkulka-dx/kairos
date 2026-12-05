// Loom adapter (server only): Loom videos and meeting recordings (Loom AI for Meetings), read through this machine's Claude Code
// login and the claude.ai Atlassian Rovo connector, which carries Loom. Read-only: Tasks never shares, comments on or edits a recording.
//
//   listRecordings(range)          recordings created in a window (yours by default), each matched to its meeting task
//   recordingsForTask(task)        the recordings made during a calendar meeting
//   getRecording(identifier, parts) a recording's AI brief, action items, transcript and comments (cached)
//
// Claude only drives the connector (as in lib/gcal.ts): a PostToolUse hook takes each raw Loom response straight from the tool
// and hands the model a short note instead (counts and pagination), so no transcript passes through the model. A PreToolUse
// guard allows only the exact calls asked for (listLoomObjects on the configured site, getLoomObjectsContent on the requested
// recordings, resume cursors the connector handed out), so nothing in a recording can steer the session.
//
// Cache (data/): loom.json keeps the recordings listed so far (by ARI, with the meeting task each matched) and the last run;
// loom/<video id>.json keeps fetched content, with the raw payload for debugging a changed shape.
//
// The notes sync still files new meeting recordings into Confluence and proposes ghost tasks from their action items
// (notes/src/server/inbox.ts); this adapter is for reading recordings on demand (benbot, Claude Code, the app).
//
// Settings (.env.local, all optional):
//   LOOM_SITE=hello.atlassian.net  Atlassian site whose Loom workspace to read (default: NOTES_SITE)
//   LOOM_MODEL=claude-haiku-5-5    model that drives the connector
import { promises as fs } from "fs";
import path from "path";
import { createHash } from "crypto";
import { query, type CanUseTool, type HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { explain, trackQuery } from "benbot/server";
import { configFromEnv } from "notes/server";
import { heldPrompt, waitForServers } from "./agentWait";
import { aiRun } from "./aiUsageStore";
import { load } from "./serverStore";
import type { Task, TaskOrigin } from "./model";
import {
  EXPAND, appendLines, cursorsOf, identifierOf, isErrorPayload, matchMeeting, parseContent, parseList, payloadOf, sameRecording, videoIdOf, windowFor,
  type LoomContent, type LoomPart, type LoomType, type Recording,
} from "./loom";

const EXEC_READ = "mcp__claude_ai_Atlassian_Rovo_v2__executeRead";
const CONTENT = "mcp__claude_ai_Atlassian_Rovo_v2__getLoomObjectsContent";
const DATA_DIR = path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json"));
const INDEX = path.join(DATA_DIR, "loom.json");
const CONTENT_DIR = path.join(DATA_DIR, "loom");
const MAX_KEPT = 1000;

export type Scope = "MINE" | "SHARED_WITH_ME" | "ALL";
const cfg = () => ({
  site: (process.env.LOOM_SITE || configFromEnv(process.env, { inboxDir: "", stateDir: DATA_DIR }).site).replace(/^https?:\/\//, "").replace(/\/.*$/, ""),
  model: process.env.LOOM_MODEL || "claude-haiku-5-5",
});

// ---------- cache ----------
type Run = { at: string; kind: "list" | "content"; count: number; costUsd?: number; error?: string };
type Index = { recordings: Recording[]; last?: Run; lastError?: { at: string; error: string } };
const readIndex = async (): Promise<Index> => { try { return { recordings: [], ...JSON.parse(await fs.readFile(/*turbopackIgnore: true*/ INDEX, "utf8")) }; } catch { return { recordings: [] }; } };
const writeIndex = async (x: Index) => { await fs.mkdir(DATA_DIR, { recursive: true }); await fs.writeFile(/*turbopackIgnore: true*/ INDEX, JSON.stringify(x, null, 1)); };
let chain: Promise<unknown> = Promise.resolve();
/** Serialized read-modify-write of loom.json. */
function updIndex<T>(fn: (x: Index) => T): Promise<T> {
  const p = chain.then(async () => { const x = await readIndex(); const out = fn(x); await writeIndex(x); return out; });
  chain = p.catch(() => {});
  return p;
}
const contentFile = (ident: string) => path.join(CONTENT_DIR, `${videoIdOf(ident) ?? createHash("sha1").update(ident).digest("hex").slice(0, 20)}.json`);
type Cached = LoomContent & { raw?: unknown[] };
async function readContent(ident: string): Promise<Cached | null> {
  try { return JSON.parse(await fs.readFile(/*turbopackIgnore: true*/ contentFile(ident), "utf8")); } catch { return null; }
}
async function writeContent(ident: string, c: Cached) {
  await fs.mkdir(CONTENT_DIR, { recursive: true });
  await fs.writeFile(/*turbopackIgnore: true*/ contentFile(ident), JSON.stringify(c));
}

export async function loomStatus() {
  const c = cfg(), x = await readIndex();
  const linked = x.recordings.filter((r) => r.taskId).length;
  return {
    site: c.site, model: c.model, connector: "claude.ai Atlassian Rovo (Loom)", recordings_cached: x.recordings.length, linked_to_meetings: linked,
    last: x.last ?? null, last_error: x.lastError ?? null,
    note: "Read-only. New meeting recordings are also filed into the Confluence notes space by the notes sync (notes_sync_status).",
  };
}

// ---------- driving the connector ----------
type Drive = {
  feature: string; system: string; maxTurns: number;
  /** "" allows the call, anything else is why it's refused. */
  check: (tool: string, input: Record<string, unknown>) => string;
  /** Takes the raw output; returns the short note the model sees instead (null leaves the output as is). */
  take: (tool: string, input: Record<string, unknown>, output: unknown) => string | null;
};
function shrink(r: unknown, text: string): unknown {
  if (Array.isArray(r)) return [{ type: "text", text }];
  if (r && typeof r === "object" && "content" in r) return { content: [{ type: "text", text }] };
  return text;
}
async function drive(d: Drive): Promise<{ costUsd?: number; reply: string }> {
  const c = cfg();
  const always = (n: string) => n === "ToolSearch";
  const guard: HookCallback = async (h) => {
    if (h.hook_event_name !== "PreToolUse" || always(h.tool_name)) return {};
    const why = d.check(h.tool_name, (h.tool_input ?? {}) as Record<string, unknown>);
    return why ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } } : {};
  };
  const capture: HookCallback = async (h) => {
    if (h.hook_event_name !== "PostToolUse") return {};
    const note = d.take(h.tool_name, (h.tool_input ?? {}) as Record<string, unknown>, h.tool_response);
    return note == null ? {} : { hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: shrink(h.tool_response, note) } };
  };
  const canUseTool: CanUseTool = async (name, input) => {
    if (always(name)) return { behavior: "allow", updatedInput: input };
    const why = d.check(name, input);
    return why ? { behavior: "deny", message: why } : { behavior: "allow", updatedInput: input };
  };
  const env: Record<string, string | undefined> = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "tasks-loom/0.1", MAX_MCP_OUTPUT_TOKENS: "500000" };
  delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN; // claude.ai connectors need the Claude Code login

  const held = heldPrompt("Go.");
  let costUsd: number | undefined, reply = "", connectErr = "";
  const q = query({
    prompt: held.prompt,
    options: {
      model: c.model, systemPrompt: d.system, maxTurns: d.maxTurns, persistSession: false,
      tools: ["ToolSearch"], settingSources: [], strictMcpConfig: false, mcpServers: {}, // claude.ai connectors only
      canUseTool, permissionMode: "default", env,
      hooks: { PreToolUse: [{ hooks: [guard] }], PostToolUse: [{ hooks: [capture] }] },
    },
  });
  trackQuery(d.feature, q, { model: c.model });
  waitForServers(q, [/atlassian/i]).catch(explain).then((err) => { if (err) { connectErr = err; q.close(); } }).finally(held.release);
  try {
    for await (const m of q) {
      if (m.type !== "result") continue;
      costUsd = m.total_cost_usd;
      if (m.subtype !== "success") throw new Error(m.errors?.join("; ") || `Claude stopped (${m.subtype})`);
      if (m.is_error) throw new Error(m.result || "Claude returned an error");
      reply = m.result?.trim() ?? "";
    }
  } catch (e) { if (!connectErr) throw new Error(explain(e)); }
  if (connectErr) throw new Error(`Couldn't reach Loom. ${connectErr} Check the Atlassian connector is connected in claude.ai settings (Settings › Connectors).`);
  return { costUsd, reply };
}
const sameSite = (site: string, v: unknown) => typeof v === "string" && v.replace(/^https?:\/\//, "").replace(/\/.*$/, "").toLowerCase() === site.toLowerCase();
/** The error text in a failed connector response. */
const errorText = (r: unknown) => {
  const p = payloadOf(r) as Record<string, unknown> | string;
  const m = typeof p === "string" ? p : (p?.message ?? p?.error);
  return String(typeof m === "string" ? m : JSON.stringify(p)).slice(0, 300);
};

// ---------- listing ----------
export type ListOptions = { from?: string; to?: string; scope?: Scope; type?: LoomType; max?: number; origin?: TaskOrigin };
/** Recordings created in [from, to] (ISO), newest first, each matched to its meeting task. Reads Loom live and updates the cache. */
export async function listRecordings(o: ListOptions = {}): Promise<{ recordings: Recording[]; complete: boolean; costUsd?: number }> {
  const c = cfg();
  const max = Math.min(100, Math.max(1, o.max ?? 25));
  const inputs: Record<string, unknown> = {
    scope: o.scope ?? "MINE",
    ...(o.type && { artifactTypes: [o.type === "meeting" ? "MEETING_RECORDING" : "ASYNC_VIDEO"] }),
    ...((o.from || o.to) && { createdAtRange: { ...(o.from && { from: o.from }), ...(o.to && { to: o.to }) } }),
    sort: "CREATED_DESC", limit: Math.min(25, max),
  };
  const maxPages = Math.ceil(max / 25) + 2;
  const pages: { offset: number; items: Omit<Recording, "taskId">[]; hasNextPage: boolean }[] = [];
  let failure = "";
  // Same arguments as asked, whatever order the model writes the keys in (offset may change).
  const canon = (i: Record<string, unknown>) => JSON.stringify(["scope", "artifactTypes", "createdAtRange", "sort", "limit"].map((k) => {
    const v = i[k];
    return v && typeof v === "object" && !Array.isArray(v) ? Object.entries(v).sort() : v ?? null;
  }));
  const same = (i: Record<string, unknown>) => canon(i) === canon(inputs);
  const system = `You fetch the user's Loom recordings for an app. Only read.
1. The tool is deferred: first call ToolSearch with query "select:${EXEC_READ}". Use real tool calls, never write calls out as text.
2. Call ${EXEC_READ} with exactly: ${JSON.stringify({ name: "listLoomObjects", cloudId: c.site, inputs })}
3. Each response is a short note with hasNextPage and nextOffset. While hasNextPage is true and you've made fewer than ${maxPages} calls,
   call again with the same arguments plus "offset": nextOffset inside inputs. Don't change anything else.
When done, reply with one line: how many pages you fetched, or the error.`;
  const run = await aiRun("loom-list", o.origin ?? "mcp", () => drive({
    feature: "loom-list", system, maxTurns: maxPages * 2 + 4,
    check: (tool, input) => {
      if (tool !== EXEC_READ) return "Only listLoomObjects can be run here.";
      const i = (input.inputs ?? {}) as Record<string, unknown>;
      if (input.name !== "listLoomObjects" || !sameSite(c.site, input.cloudId ?? i.cloudId) || !same(i)) return `Call listLoomObjects with exactly the arguments given (offset may change).`;
      return pages.length >= maxPages ? "That's enough pages." : "";
    },
    take: (tool, input, output) => {
      if (tool !== EXEC_READ) return null;
      if (isErrorPayload(output)) { failure = errorText(output); return JSON.stringify({ error: failure }); }
      const p = parseList(output);
      if (!p) { failure = "Loom returned something unexpected."; return JSON.stringify({ error: failure }); }
      const offset = Number(((input.inputs ?? {}) as Record<string, unknown>).offset ?? 0);
      pages.push({ offset, items: p.items, hasNextPage: p.hasNextPage });
      return JSON.stringify({ items_received: p.items.length, hasNextPage: p.hasNextPage, nextOffset: p.nextOffset ?? null });
    },
  })).catch(async (e) => { await noteError(e); throw e; });
  if (!pages.length) {
    const err = failure || run.reply || "Loom wasn't read.";
    await noteError(new Error(err));
    throw new Error(`Couldn't list Loom recordings: ${err}`);
  }
  const S = await load();
  const seen = new Map<string, Recording>();
  for (const p of pages.sort((a, b) => a.offset - b.offset)) for (const r of p.items) if (!seen.has(r.ari)) {
    const t = matchMeeting(S, r);
    seen.set(r.ari, { ...r, ...(t && { taskId: t.id }) });
  }
  const recordings = [...seen.values()].slice(0, max);
  const complete = !pages.some((p) => p.hasNextPage) || recordings.length >= max;
  await updIndex((x) => {
    const by = new Map(x.recordings.map((r) => [r.ari, r]));
    for (const r of recordings) by.set(r.ari, { ...by.get(r.ari), ...r });
    x.recordings = [...by.values()].sort((a, b) => (b.created ?? "").localeCompare(a.created ?? "")).slice(0, MAX_KEPT);
    x.last = { at: new Date().toISOString(), kind: "list", count: recordings.length, ...(run.costUsd != null && { costUsd: run.costUsd }) };
  });
  return { recordings, complete, costUsd: run.costUsd };
}
const noteError = (e: unknown) => updIndex((x) => { x.lastError = { at: new Date().toISOString(), error: explain(e) }; }).catch(() => {});

/** Recordings already listed (no Loom call), newest first. */
export async function cachedRecordings(f: { from?: string; to?: string; taskId?: string } = {}) {
  const x = await readIndex();
  return x.recordings.filter((r) => (!f.taskId || r.taskId === f.taskId) && (!f.from || (r.created ?? "") >= f.from) && (!f.to || (r.created ?? "") <= f.to));
}

/** The recordings made during a calendar meeting task (read live; falls back to none if the meeting has no time). */
export async function recordingsForTask(t: Task, o: { scope?: Scope; origin?: TaskOrigin } = {}): Promise<Recording[]> {
  const w = windowFor(t);
  if (!w) throw new Error(`"${t.title}" isn't a calendar meeting, so there's no time to look for its recording. Pass a Loom link or ARI instead.`);
  const { recordings } = await listRecordings({ ...w, scope: o.scope ?? "ALL", max: 25, origin: o.origin });
  const mine = recordings.filter((r) => r.taskId === t.id);
  return mine.length ? mine : recordings.filter((r) => r.type !== "video" && !r.taskId);
}

// ---------- content ----------
export type GetOptions = { parts?: LoomPart[]; refresh?: boolean; origin?: TaskOrigin };
const DEFAULT_PARTS: LoomPart[] = ["brief", "action_items", "transcript"];
const has = (c: LoomContent, p: LoomPart) => c.parts.includes(p);
/** Fresh enough to reuse: has the parts, no error, and (for a recent recording) wasn't read before Loom AI finished with it. */
const reusable = (c: Cached | null, parts: LoomPart[], created?: string): c is Cached => {
  if (!c || c.error || !parts.every((p) => has(c, p))) return false;
  if (parts.includes("transcript") && !c.transcript?.length) return false;
  if (parts.includes("brief") && !c.brief && created && c.fetched - Date.parse(created) < 6 * 3600_000) return false;
  return !parts.includes("comments") || Date.now() - c.fetched < 3600_000; // comments change; the rest doesn't
};

/**
 * A recording's content: AI brief, action items, transcript (every page) and comments. `ident` is an ARI or a Loom URL.
 * Cached; `refresh` reads Loom again.
 */
export async function getRecordings(idents: string[], o: GetOptions = {}): Promise<{ content: (LoomContent & { recording?: Recording })[]; costUsd?: number }> {
  const parts = [...new Set(o.parts?.length ? o.parts : DEFAULT_PARTS)];
  const ids = [...new Set(idents.map((s) => identifierOf(s) ?? s))];
  const bad = ids.filter((s) => !identifierOf(s));
  if (bad.length) throw new Error(`Not a Loom recording: ${bad.join(", ")}. Pass an ARI (ari:cloud:loom:…) or a loom.com share link.`);
  const idx = await readIndex();
  const recOf = (s: string) => idx.recordings.find((r) => sameRecording(r.ari, s) || sameRecording(r.url, s));
  const out = new Map<string, LoomContent>();
  const todo: string[] = [];
  for (const s of ids) {
    const c = await readContent(s);
    if (!o.refresh && reusable(c, parts, recOf(s)?.created)) out.set(s, c);
    else todo.push(s);
  }
  let costUsd: number | undefined;
  for (let i = 0; i < todo.length; i += 5) {
    const batch = todo.slice(i, i + 5);
    const r = await fetchContent(batch, parts, o.origin ?? "mcp");
    costUsd = (costUsd ?? 0) + (r.costUsd ?? 0);
    for (const s of batch) {
      const c = r.content.get(s)!;
      if (!c.error) await writeContent(s, c);
      const { raw: _raw, ...rest } = c;
      out.set(s, rest);
    }
  }
  if (todo.length) await updIndex((x) => { x.last = { at: new Date().toISOString(), kind: "content", count: todo.length, ...(costUsd != null && { costUsd }) }; });
  return {
    content: ids.map((s) => { const c = out.get(s)!; const { raw: _raw, ...rest } = c as Cached; const rec = recOf(s); return { ...rest, ...(rec && { recording: rec }) }; }),
    costUsd,
  };
}
export async function getRecording(ident: string, o: GetOptions = {}) {
  const { content, costUsd } = await getRecordings([ident], o);
  return { ...content[0], costUsd };
}

async function fetchContent(idents: string[], parts: LoomPart[], origin: TaskOrigin): Promise<{ content: Map<string, Cached>; costUsd?: number }> {
  const c = cfg();
  const expand = parts.map((p) => EXPAND[p]);
  const now = Date.now();
  const acc = new Map<string, Cached>(idents.map((s) => [s, { ari: s, fetched: now, parts, transcript: [], actionItems: [], comments: [], raw: [] }]));
  const handed = new Set<string>(); // resume cursors the connector gave out
  let calls = 0, failure = "";
  const MAX_CALLS = 20;
  const system = `You fetch Loom recordings' content for an app. Only read.
1. The tool is deferred: first call ToolSearch with query "select:${CONTENT}". Use real tool calls, never write calls out as text.
2. Call ${CONTENT} with exactly: ${JSON.stringify({ cloudId: c.site, identifiers: idents, expand })}
3. Each response is a short note. If it lists "resume" cursors, call again with the same arguments plus "resume": exactly that list.
   Repeat until no cursors are listed or you've made ${MAX_CALLS} calls. Never write, edit or combine cursors.
When done, reply with one line: how many calls you made, or the error.`;
  const run = await aiRun("loom-read", origin, () => drive({
    feature: "loom-read", system, maxTurns: MAX_CALLS * 2 + 4,
    check: (tool, input) => {
      if (tool !== CONTENT) return "Only getLoomObjectsContent can be run here.";
      if (!sameSite(c.site, input.cloudId) || JSON.stringify(input.identifiers) !== JSON.stringify(idents)) return "Call it with exactly the cloudId and identifiers given.";
      if (JSON.stringify([...(input.expand as string[] ?? [])].sort()) !== JSON.stringify([...expand].sort())) return "Use exactly the expand list given.";
      const resume = (input.resume ?? []) as unknown[];
      if (!Array.isArray(resume) || resume.some((x) => typeof x !== "string" || !handed.has(x))) return "Pass only resume cursors from the last response, exactly as given.";
      return calls >= MAX_CALLS ? "That's enough calls." : "";
    },
    take: (tool, _input, output) => {
      if (tool !== CONTENT) return null;
      calls++;
      if (isErrorPayload(output)) { failure = errorText(output); return JSON.stringify({ error: failure }); }
      const results = parseContent(output);
      results.forEach((res, i) => {
        const s = idents.find((x) => res.key && sameRecording(x, res.key)) ?? idents[i];
        const a = s && acc.get(s);
        if (!a) return;
        a.raw!.push(payloadOf(output));
        if (res.ari) a.ari = res.ari;
        if (res.error && !a.transcript?.length && !a.brief) a.error = res.error;
        if (res.brief && !a.brief) a.brief = res.brief;
        if (res.actionItems.length && !a.actionItems?.length) a.actionItems = res.actionItems;
        if (res.comments.length) a.comments = [...(a.comments ?? []), ...res.comments.filter((x) => !a.comments?.some((y) => y.text === x.text && y.at === x.at))];
        if (res.transcript.length) appendLines(a.transcript!, res.transcript);
      });
      const cursors = cursorsOf(output);
      handed.clear(); for (const k of cursors) handed.add(k);
      return JSON.stringify({ results: results.map((r) => ({ identifier: r.key || null, ok: !r.error, ...(r.error && { error: r.error }), transcript_lines: r.transcript.length })), resume: cursors });
    },
  }));
  if (!calls) throw new Error(`Couldn't read the Loom recording${idents.length > 1 ? "s" : ""}: ${failure || run.reply || "Loom wasn't read."}`);
  if (failure) for (const a of acc.values()) if (!a.brief && !a.transcript?.length) a.error ??= failure;
  // Drop empty arrays so a missing part reads as "none" rather than an empty list.
  for (const a of acc.values()) {
    if (!a.raw?.length) a.error ??= "Loom returned nothing for this recording.";
    if (!a.transcript?.length) delete a.transcript;
    if (!a.actionItems?.length) delete a.actionItems;
    if (!a.comments?.length) delete a.comments;
  }
  return { content: acc, costUsd: run.costUsd };
}
