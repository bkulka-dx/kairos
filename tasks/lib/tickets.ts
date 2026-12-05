// Tickets (server only): the CE ticket sync, plus helpers shared with the MCP tools.
//
// Two Slack sources, both read through this machine's Claude Code login and the claude.ai Slack connector (read-only), with Sonnet:
//  - #customerengineering (CE_HUB_CHANNEL): the hub for every CE request in the org. The DX Hub bot posts one card per request
//    ("*New Request:* Post-Sales <type> request from: @x / *Account* / *Relevant Products* / *Request* / *Added Context* / *AE/CSM*").
//    Status lives in the reactions: :ticket: = logged, a CE's personal emoji = claimed by them, :pending:/:hourglass: = waiting,
//    :white_check_mark: = done.
//  - #ce-postsales-recap (CE_RECAP_CHANNEL): every hour a bot posts one thread per CE (headed by their emoji) listing their open tickets.
//    It's the authoritative list of who holds what, including tickets older than the hub window.
//
// Each run: (1) a recap scan (every CE's open list, reaction spot-checks for old unassigned tickets, and full details for your own
// tickets), then (2) hub scans over the new part of the channel in windows of a few days, so each answer stays small. This file then
// upserts tickets (key "slack:<channel>/<ts>"), works out phase/assignees/mine, closes what's done, makes a task for each of your
// tickets, and prunes old closed tickets nobody needs.
//
// Scheduling: there's no timer here. The 06:00 daily sync (lib/daily.ts → the /daily-sync skill) runs this through /slack-sync.
//
// Settings (.env.local, all optional):
//   CE_HUB_CHANNEL=C06J93STT2M      #customerengineering
//   CE_HUB_LOOKBACK_DAYS=7          how far back the first sync reads the hub
//   CE_RECAP_CHANNEL=C087DCX4XL7    #ce-postsales-recap
//   CE_RECAP_EMOJI=benkulka         your emoji (it marks "My Tickets")
//   CE_SLACK_WORKSPACE=dx           workspace name stored on Slack ids
//   CE_IMPORT_MODEL=claude-sonnet-5-5
//   CE_IMPORT_PROJECT=Name          project for tasks made from your tickets (default: Inbox)
//   CE_PRUNE_DAYS=45                delete closed tickets after this many days unless they're yours or linked to a task
import { promises as fs } from "fs";
import path from "path";
import { query, type CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { heldPrompt, waitForServers } from "./agentWait";
import { dailySchedule } from "./daily";
import { explain, trackQuery } from "benbot/server";
import { aiRun } from "./aiUsageStore";
import { z } from "zod";
import { mdToHtml } from "./markdown";
import { LOE_SIZES, addDays, uid, type Loe, type SlackRef, type State, type Task, type Ticket, type TicketPhase } from "./model";
import { load, mutate } from "./serverStore";
import { markStart } from "./jobClock";

const cfg = () => ({
  hub: process.env.CE_HUB_CHANNEL || "C06J93STT2M",
  lookbackDays: Math.max(1, Number(process.env.CE_HUB_LOOKBACK_DAYS) || 7),
  channel: process.env.CE_RECAP_CHANNEL || "C087DCX4XL7",
  emoji: (process.env.CE_RECAP_EMOJI || "benkulka").replace(/^:|:$/g, ""),
  model: process.env.CE_IMPORT_MODEL || "claude-sonnet-5-5",
  workspace: process.env.CE_SLACK_WORKSPACE || "dx", // the Slack workspace name stored on People (Person.slack)
  project: process.env.CE_IMPORT_PROJECT || "",
  pruneDays: Math.max(7, Number(process.env.CE_PRUNE_DAYS) || 45),
});
const WINDOW_DAYS = 3; // hub scan chunk size
const DETAIL_BATCH = 25, DETAIL_MAX = 100; // details backfill per run
const DAY = 864e5;

// ---------- run log ----------
const DATA_DIR = path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json"));
const META = path.join(DATA_DIR, "ce-import.json");
export type ImportResult = {
  at: string; found: number; created: number; updated: number; closed: number; reopened: number;
  open?: number; mine?: number; tasks?: number; pruned?: number; note?: string; costUsd?: number;
};
type Meta = {
  lastRun?: string; last?: ImportResult; lastError?: string; lastErrorAt?: string;
  hubCursor?: string; // newest hub ts read so far
  roster?: string[]; // CE emojis seen heading recap threads
  progress?: string; // what a running sync is doing
};
const readMeta = async (): Promise<Meta> => { try { return JSON.parse(await fs.readFile(/*turbopackIgnore: true*/ META, "utf8")); } catch { return {}; } };
const writeMeta = async (m: Meta) => { await fs.mkdir(DATA_DIR, { recursive: true }); await fs.writeFile(/*turbopackIgnore: true*/ META, JSON.stringify(m, null, 2)); };
const patchMeta = async (p: Partial<Meta>) => writeMeta({ ...(await readMeta()), ...p });

export async function importStatus() {
  const c = cfg(), d = dailySchedule();
  const { roster: _r, ...m } = await readMeta();
  return {
    enabled: d.enabled, time: d.time, skipWeekends: false, schedule: "Runs with the daily sync (see daily_sync_status)",
    hub: c.hub, channel: c.channel, emoji: c.emoji, model: c.model, running: !!g.__ceRunning, ...m,
  };
}

// ---------- keys & parsing ----------
/** Stable key for a ticket URL: Slack permalinks become "slack:<channel>/<ts>" so link variants match. */
export function ticketKey(url: string) {
  const m = url.match(/\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})/);
  if (m) return `slack:${m[1]}/${m[2]}.${m[3]}`;
  return url.trim().replace(/[?#].*$/, "").replace(/\/$/, "");
}
const hubKey = (ts: string) => `slack:${cfg().hub}/${ts}`;
const tsOfKey = (key: string) => key.match(/\/(\d{10}\.\d{6})$/)?.[1];
const permalink = (ts: string) => `https://getdx.slack.com/archives/${cfg().hub}/p${ts.replace(".", "")}`;
const TS = /^\d{10}\.\d{6}$/;

// Reactions that mean something other than "this person claimed it".
const NOT_PEOPLE = new Set(["ticket", "needs-action", "needs_action", "action", "blocked", "urgent", "escalated", "in-progress", "wip", "on-hold", "parked", "snooze", "white_check_mark", "heavy_check_mark", "ballot_box_with_check", "pending", "hourglass", "hourglass_flowing_sand",
  "fast_forward", "eyes", "thread", "+1", "thumbsup", "-1", "pray", "raised_hands", "clap", "tada", "heart", "rocket", "fire", "100",
  "white_circle", "large_yellow_circle", "red_circle", "large_green_circle", "large_blue_circle", "warning", "question", "exclamation", "bangbang", "x",
  "no_entry", "speech_balloon", "memo", "link", "calendar", "spiral_calendar_pad", "mag", "bulb", "sparkles", "muscle", "joy", "sweat_smile", "smile",
  "slightly_smiling_face", "ack", "done", "noted", "thank-you", "thankyou", "ty", "heart_eyes", "star", "point_up", "wave", "check", "checkmark", "green_check"]);
const DONE = (r: string[]) => r.some((x) => ["white_check_mark", "heavy_check_mark", "ballot_box_with_check"].includes(x));
const WAITING = (r: string[]) => r.some((x) => ["pending", "hourglass", "hourglass_flowing_sand"].includes(x));
const clean = (r: string[]) => [...new Set(r.map((x) => x.replace(/^:|:$/g, "").replace(/::skin-tone-\d$/, "").trim().toLowerCase()).filter(Boolean))];
const peopleIn = (r: string[], roster: Set<string>) => r.filter((x) => roster.has(x) || !NOT_PEOPLE.has(x));

// ---------- Claude ----------
const Details = z.object({
  ts: z.string().describe("The request card's message ts, e.g. \"1796235739.465089\""),
  posted_at: z.string().describe("When it was posted, ISO 8601 with offset, e.g. \"2026-12-02T12:22:19-06:00\""),
  segment: z.string().describe("\"Pre-Sales\" or \"Post-Sales\""),
  request_type: z.string().describe("e.g. \"Data studio report\", \"Investigate an issue\", \"General / Other question\""),
  requester: z.string(), requester_slack_id: z.string().describe("From the <@U…|Name> mention, or empty"),
  account: z.string().describe("Account without the tier, e.g. \"LTK\""), tier: z.string().describe("e.g. \"Tier 2\", or empty"),
  account_id: z.string().nullable().describe("Matching id from <accounts>, or null"),
  products: z.array(z.string()),
  summary: z.string().describe("The ask in one or two plain sentences, at most 300 characters. Keep the customer's actual question."),
  context: z.string().describe("Added context in at most 300 characters, or empty. Skip bare 'slack'/'n/a'."),
  owner: z.string().describe("AE/CSM name, or empty"), owner_slack_id: z.string().describe("AE/CSM Slack id, or empty"),
  reactions: z.array(z.string()).describe("Reaction emoji names on the card, e.g. [\"ticket\",\"cheng\",\"white_check_mark\"]"),
  replies: z.number().int().describe("Thread reply count, 0 if none"),
  last_reply_at: z.string().describe("ISO time of the latest reply, or empty"),
});
type Details = z.infer<typeof Details>;
const Mine = Details.extend({
  digest: z.string().describe("Markdown digest of the thread so far: who picked it up, open questions, promised follow-ups, latest state. Under 800 characters."),
  effort: z.enum(LOE_SIZES).describe("The user's remaining hands-on effort to finish the ask, as a t-shirt size: xs under 5 min, s under 30 min, m under 1 h, l 1-2 h, xl 2-4 h, epic 4-8 h. Most CE requests are m to xl; when unsure, pick the larger."),
});
const RecapAnswer = z.object({
  recap_found: z.boolean().describe("Found a recap run from the last 36 hours"),
  recap_posted_at: z.string(),
  people: z.array(z.object({
    emoji: z.string().describe("The emoji heading this person's thread, without colons"),
    tickets: z.array(z.object({
      url: z.string(), title: z.string(), section: z.string(), age: z.string(), requester: z.string(), requester_slack_id: z.string(),
      emoji: z.string().describe("The emoji at the start of the bullet (who claimed it), without colons; may differ from the thread's"),
    })),
  })).describe("Every person's thread in the latest run, with every ticket bullet in it"),
  checks: z.array(z.object({ ts: z.string(), found: z.boolean(), reactions: z.array(z.string()), replies: z.number().int() })).describe("One per ts in <check_ts>"),
  mine: z.array(Mine).describe("Full details for each ts in <need_details>"),
  note: z.string(),
});
const DetailAnswer = z.object({
  requests: z.array(Details.extend({ found: z.boolean().describe("false if the message is gone") })).describe("One per ts in <ts_list>"),
  note: z.string(),
});
const HubAnswer = z.object({
  ok: z.boolean().describe("You read the channel for the whole window"),
  requests: z.array(Details).describe("Every DX Hub *New Request* card in the window, oldest first"),
  note: z.string(),
});

const SLACK_WRITES = ["send_message", "send_message_draft", "schedule_message", "add_reaction", "create_canvas", "update_canvas", "create_conversation",
  "create_list", "update_list", "add_list_record", "update_list_record", "add_list_comment", "update_list_comment", "get_file_upload_url", "complete_file_upload"];
const BLOCKED = [
  "mcp__tasks", "mcp__easel", "mcp__claude-vscode",
  ...["Atlassian_Rovo_v2", "Figma", "Gmail", "Google_Calendar", "Google_Docs", "Google_Drive", "Google_Sheets", "Google_Slides", "Trello", "Datadog"].map((x) => `mcp__claude_ai_${x}`),
  ...SLACK_WRITES.map((x) => `mcp__claude_ai_Slack__slack_${x}`),
];
const READ_TOOLS = /^mcp__claude_ai_Slack__slack_(read_channel|read_thread|search_public_and_private|search_public|read_user_profile)$/;

async function ask<T extends z.ZodType>(system: string, prompt: string, schema: T, maxTurns = 40): Promise<{ out: z.infer<T>; cost: number }> {
  // Read-only Slack tools and tool search only; everything else is refused.
  const canUseTool: CanUseTool = async (name, input) =>
    READ_TOOLS.test(name) || name === "ToolSearch"
      ? { behavior: "allow", updatedInput: input }
      : { behavior: "deny", message: "This sync is read-only: only the Slack read tools are available." };
  const env: Record<string, string | undefined> = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "tasks-ce-sync/0.2" };
  delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN; // claude.ai connectors need the Claude Code login

  // Hold the prompt until the Slack connector is up (see lib/agentWait.ts).
  const held = heldPrompt(prompt);
  let connectErr = "";
  const q = query({
    prompt: held.prompt,
    options: {
      model: cfg().model, systemPrompt: system, effort: "medium", maxTurns, persistSession: false,
      // claude.ai connectors only load with the user settings source. That also brings in the user's other MCP servers and
      // permission rules, so everything but Slack's read tools is removed outright (canUseTool is the second guard).
      tools: ["ToolSearch"], settingSources: ["user"], strictMcpConfig: false, mcpServers: {},
      disallowedTools: BLOCKED, canUseTool, permissionMode: "default",
      outputFormat: { type: "json_schema", schema: z.toJSONSchema(schema, { target: "draft-7" }) as Record<string, unknown> },
      env,
    },
  });
  trackQuery("ce-import", q, { model: cfg().model });
  waitForServers(q, [/slack/i]).catch(explain)
    .then((err) => { if (err) { connectErr = err; q.close(); } }).finally(held.release);
  const noSlack = () => new Error(`Couldn't read Slack, so nothing was changed. ${connectErr} Check it's connected in claude.ai settings (Settings › Connectors).`);
  try {
    for await (const m of q) {
      if (m.type !== "result") continue;
      if (m.subtype !== "success") throw new Error(m.errors?.join("; ") || `Claude stopped (${m.subtype})`);
      if (m.is_error) throw new Error(m.result || "Claude returned an error");
      let raw: unknown = m.structured_output;
      if (raw === undefined) try { raw = JSON.parse(m.result); } catch {}
      const parsed = schema.safeParse(raw);
      if (!parsed.success) throw new Error("Claude returned an unexpected answer");
      return { out: parsed.data, cost: m.total_cost_usd ?? 0 };
    }
  } catch (e) { if (!connectErr) throw e; }
  if (connectErr) throw noSlack();
  throw new Error("Claude ended without an answer");
}

const COMMON = `You read Slack for the user's task manager. Only read; never post, react or change anything. Be faithful: copy what the
messages say and don't invent details. Use slack_read_channel / slack_read_thread (response_format "detailed" when you need reactions).
A permalink /archives/<channel>/p<10 digits><6 digits> is the message ts "<10 digits>.<6 digits>" in that channel.
DX Hub request cards look like: "*New Request:* Post-Sales  Data studio report request from: <@U…|Name> / *Account*: LTK - Tier 2 /
*Relevant Products*: … / *Request*: … / *Added Context*: … / *AE/CSM*: <@U…|Name>".`;

async function recapScan(S: State, checkTs: string[], needDetails: string[]) {
  const c = cfg();
  const system = `${COMMON}

The recap: channel ${c.channel} (#ce-postsales-recap) gets a run every hour or so. Each run posts one top-level message per CE, headed by
their emoji plus ":thread:" and a count, e.g. ":${c.emoji}: :thread: (1)". There may also be a status thread (e.g. ":needs-action:"):
read it the same way and report it under that emoji. The thread reply lists that person's open tickets in sections like
":bust_in_silhouette: *Assigned* :bust_in_silhouette:", one bullet each: "• :emoji: <https://…/archives/${c.hub}/p…|Account - Tier 3> Requested 2d0h ago by <@U…|Name> :large_yellow_circle:".

Steps:
1. Read the newest ~100 messages of ${c.channel}. Take the most recent run (messages within a few minutes of the newest). For EVERY person's
   message in that run, read its thread and list every bullet (latest reply). The user is ":${c.emoji}:".
2. For each ts in <check_ts> (request cards in ${c.hub}), read just that card: slack_read_thread with channel ${c.hub}, message_ts = that ts,
   limit 1 (the parent message shows its reactions and the reply count). Report its reactions and reply count; found=false if it's gone.
   (Don't use slack_read_channel with oldest = latest: that range is empty.)
3. For each ts in <need_details>, read that request card and its thread in ${c.hub} and return its full details plus a digest of the thread.`;
  const prompt = `<accounts>\n${JSON.stringify(S.accounts.map((a) => ({ id: a.id, name: a.name })))}\n</accounts>\n<check_ts>\n${JSON.stringify(checkTs)}\n</check_ts>\n<need_details>\n${JSON.stringify(needDetails)}\n</need_details>\n\nToday is ${addDays(0)}.`;
  return ask(system, prompt, RecapAnswer, 80);
}

async function hubScan(S: State, oldest: number, latest: number) {
  const c = cfg();
  const system = `${COMMON}

Read every message in channel ${c.hub} (#customerengineering) from ts ${oldest.toFixed(6)} to ts ${latest.toFixed(6)}:
slack_read_channel with oldest/latest set, limit 100, response_format "detailed", following the cursor until there are no more pages.
Return every top-level DX Hub "*New Request:*" card (ignore other messages and replies), with its reactions and thread reply count.
Don't open threads.`;
  const prompt = `<accounts>\n${JSON.stringify(S.accounts.map((a) => ({ id: a.id, name: a.name })))}\n</accounts>\n\nList the request cards in that window.`;
  return ask(system, prompt, HubAnswer, 40);
}

/** Full card details for tickets we only know from the recap (older than the hub window). */
async function detailScan(S: State, tsList: string[]) {
  const c = cfg();
  const system = `${COMMON}

For each ts in <ts_list>, read that one request card: slack_read_thread with channel ${c.hub}, message_ts = that ts, limit 1
(the parent message is the card and shows its reactions and the thread's reply count). Return its details, reactions and reply count.
found=false if it's gone. Don't use slack_read_channel with oldest = latest: that range is empty.`;
  const prompt = `<accounts>\n${JSON.stringify(S.accounts.map((a) => ({ id: a.id, name: a.name })))}\n</accounts>\n<ts_list>\n${JSON.stringify(tsList)}\n</ts_list>`;
  return ask(system, prompt, DetailAnswer, 60);
}

// ---------- applying ----------
type Recap = z.infer<typeof RecapAnswer>;
export type Scan = { recap: Recap; hub: Details[]; hubFrom: number; hubOk: boolean; roster: Set<string>; details?: (Details & { found: boolean })[] };

const ms = (iso: string) => { const n = Date.parse(iso); return Number.isFinite(n) ? n : undefined; };
const ref = (id?: string): SlackRef | undefined => (/^[UW][A-Z0-9]{6,}$/.test(id ?? "") ? { workspace: cfg().workspace, id: id! } : undefined);
const titleOf = (d: { account: string; tier: string }) => [d.account.trim(), d.tier.trim()].filter(Boolean).join(" - ") || "CE request";
const note = (html: string) => ({ id: uid(), html, at: Date.now() });

function taskFor(S: State, t: Ticket): Task {
  const proj = cfg().project ? S.projects.find((p) => p.name.toLowerCase() === cfg().project.toLowerCase()) : undefined;
  const desc = [
    t.summary,
    [t.requester && `**Requested by** ${t.requester}`, t.owner && `**AE/CSM** ${t.owner}`, t.products?.length && `**Products** ${t.products.join(", ")}`].filter(Boolean).join(" · "),
    t.url && `[Open the request in Slack](${t.url})`,
  ].filter(Boolean).join("\n\n");
  return {
    id: uid(), title: `CE: ${t.title}`, desc: mdToHtml(desc), done: false, due: addDays(0), pri: 2, ...(t.loe && { loe: t.loe }),
    projId: proj?.id ?? null, initId: null, accountId: t.accountId ?? null, tags: ["ce-request"], tickets: [t.id], created: Date.now(),
  };
}

/** Merge one sync's findings into the state. Pure, so it's testable. */
export function applySync(S: State, x: Scan, now = Date.now()): { state: State; result: Omit<ImportResult, "at" | "costUsd" | "note"> } {
  const c = cfg(), today = addDays(0), me = c.emoji;
  const accounts = new Set(S.accounts.map((a) => a.id));
  const byKey = new Map(S.tickets.map((t) => [t.key, { ...t }]));
  const r = { found: 0, created: 0, updated: 0, closed: 0, reopened: 0, tasks: 0, pruned: 0 };
  const touched = new Set<string>(); // keys whose status this run established
  const wasOpen = new Map(S.tickets.map((t) => [t.key, t.status === "open"]));

  const fromDetails = (d: Details, digest?: string): Partial<Ticket> => ({
    title: titleOf(d), url: permalink(d.ts), accountName: d.account.trim() || undefined, tier: d.tier.trim() || undefined,
    accountId: d.account_id && accounts.has(d.account_id) ? d.account_id : undefined,
    segment: d.segment.trim() || undefined, requestType: d.request_type.trim().replace(/\s+request$/i, "") || undefined, products: d.products,
    requester: d.requester.trim() || undefined, requesterSlack: ref(d.requester_slack_id), owner: d.owner.trim() || undefined, ownerSlack: ref(d.owner_slack_id),
    summary: d.summary.trim() || undefined,
    context: (digest?.trim() ? [d.context.trim(), digest.trim()].filter(Boolean).join("\n\n") : d.context.trim()) || undefined,
    postedAt: ms(d.posted_at) ?? Number(d.ts) * 1000, replies: d.replies, lastReplyAt: d.last_reply_at ? ms(d.last_reply_at) : undefined,
  });
  const upsert = (key: string, p: Partial<Ticket>) => {
    // Never blank out what's stored with an empty field from a thinner source.
    const defined = Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length))) as Partial<Ticket>;
    const old = byKey.get(key);
    if (old) { const t = { ...old, ...defined, accountId: old.accountId ?? defined.accountId ?? null, updated: now }; byKey.set(key, t); return t; }
    const t: Ticket = { id: uid(), key, source: "ce-request", title: "CE request", status: "open", created: now, updated: now, ...defined };
    byKey.set(key, t); r.created++;
    return t;
  };
  const setStatus = (t: Ticket, reactions: string[]) => {
    const people = peopleIn(reactions, x.roster);
    const done = DONE(reactions);
    const phase: TicketPhase = done ? "done" : WAITING(reactions) ? "waiting" : people.length ? "assigned" : "unassigned";
    Object.assign(t, {
      status: done ? "closed" : "open", phase, assignees: people.length ? people : t.assignees,
      mine: !!t.mine || people.includes(me), lastSeen: today, closedAt: done ? t.closedAt ?? now : undefined,
    });
    touched.add(t.key);
  };

  // 1) Hub cards: details + status from reactions.
  for (const d of x.hub) if (TS.test(d.ts)) setStatus(upsert(hubKey(d.ts), fromDetails(d)), clean(d.reactions));
  // 1b) Backfilled details for recap-only tickets (status still comes from the recap below).
  for (const d of x.details ?? []) {
    if (!TS.test(d.ts) || !d.found) continue;
    const t = upsert(hubKey(d.ts), fromDetails(d));
    const r0 = clean(d.reactions);
    if (DONE(r0)) setStatus(t, r0); else if (WAITING(r0)) t.phase = "waiting";
  }
  // 2) Spot-checked old tickets.
  for (const ck of x.recap.checks) {
    const t = byKey.get(hubKey(ck.ts));
    if (!t || touched.has(t.key)) continue;
    if (!ck.found) { Object.assign(t, { status: "closed", phase: "done", closedAt: now }); touched.add(t.key); continue; }
    t.replies = ck.replies;
    setStatus(t, clean(ck.reactions));
  }
  // 3) Details for my tickets.
  for (const d of x.recap.mine) {
    if (!TS.test(d.ts)) continue;
    const t = upsert(hubKey(d.ts), fromDetails(d, d.digest));
    if (!touched.has(t.key)) setStatus(t, clean(d.reactions));
    t.mine = true;
    if ((LOE_SIZES as readonly string[]).includes(d.effort)) t.loe = d.effort as Loe;
  }
  // 4) Recap: who holds what. Listed tickets are open, unless a reaction this run says they're done (the recap lags by up to an hour).
  const holders = new Map<string, { people: Set<string>; b: Recap["people"][number]["tickets"][number] }>();
  for (const p of x.recap.people) for (const b of p.tickets) {
    const key = ticketKey(b.url);
    const h = holders.get(key) ?? { people: new Set<string>(), b };
    const head = clean([p.emoji])[0] ?? p.emoji;
    if (!NOT_PEOPLE.has(head)) h.people.add(head); // a status thread ("Needs Action") lists open tickets nobody holds
    const own = clean([b.emoji ?? ""])[0];
    if (own && !NOT_PEOPLE.has(own)) h.people.add(own);
    holders.set(key, h);
  }
  for (const [key, h] of holders) {
    const t = byKey.get(key) ?? upsert(key, { title: h.b.title.trim() || "CE request", url: h.b.url, requester: h.b.requester || undefined, requesterSlack: ref(h.b.requester_slack_id) });
    t.stage = [h.b.section, h.b.age && `requested ${h.b.age} ago`].filter(Boolean).join(" · ");
    if (touched.has(key) && t.status === "closed") continue;
    const people = [...h.people];
    const wasWaiting = t.phase === "waiting";
    Object.assign(t, {
      status: "open", closedAt: undefined, assignees: people.length ? people : undefined, mine: !!t.mine || people.includes(me), lastSeen: today,
      phase: wasWaiting ? "waiting" : people.length ? "assigned" : "unassigned",
    });
    touched.add(key);
  }
  // 5) Open tickets this run didn't see: if someone held them, they've left every recap, so they're done. Unseen ones inside
  //    a fully read hub window are gone too. Unassigned old ones beyond the spot-check cap stay as they are.
  if (x.recap.recap_found) for (const t of byKey.values()) {
    if (t.source !== "ce-request" || t.status !== "open" || touched.has(t.key)) continue;
    const ts = tsOfKey(t.key);
    const inWindow = x.hubOk && !!ts && Number(ts) * 1000 >= x.hubFrom;
    if (t.assignees?.length || inWindow) Object.assign(t, { status: "closed", phase: "done", closedAt: now, updated: now });
  }

  // Counts and closing/reopening notes on my tasks.
  let tickets = [...byKey.values()];
  let tasks = [...S.tasks];
  for (const t of tickets) {
    const before = wasOpen.get(t.key);
    if (before === undefined) { r.found++; continue; }
    if (touched.has(t.key)) r.found++;
    if (before && t.status === "closed") {
      r.closed++;
      tasks = tasks.map((k) => k.tickets?.includes(t.id) && !k.done
        ? { ...k, comments: [...(k.comments ?? []), note(`<p>The CE request looks done as of ${today} (checked off in #customerengineering or gone from the recap).</p>`)] } : k);
    } else if (!before && t.status === "open") {
      r.reopened++;
      tasks = tasks.map((k) => k.tickets?.includes(t.id) && !k.done ? { ...k, comments: [...(k.comments ?? []), note("<p>The CE request is open again.</p>")] } : k);
    } else if (touched.has(t.key)) r.updated++;
  }
  // Every open ticket of mine gets a task (once: a completed task means I'm done with it; a deleted one is recreated).
  for (const t of tickets) {
    if (!t.mine || t.status !== "open" || tasks.some((k) => k.tickets?.includes(t.id))) continue;
    tasks.push(taskFor({ ...S, tickets }, t)); r.tasks++;
  }
  // Prune: closed a while ago, not mine, not on any task.
  const cutoff = now - c.pruneDays * DAY;
  const linked = new Set(tasks.flatMap((k) => k.tickets ?? []));
  const keep = tickets.filter((t) => !(t.source === "ce-request" && t.status === "closed" && (t.closedAt ?? t.updated) < cutoff && !t.mine && !linked.has(t.id)));
  r.pruned = tickets.length - keep.length; tickets = keep;

  const open = tickets.filter((t) => t.status === "open");
  return { state: { ...S, tickets, tasks }, result: { ...r, open: open.length, mine: open.filter((t) => t.mine).length } };
}

/** Run the sync now. Throws (and records the error) on failure. Nothing is written unless the recap was read. */
export async function runImport(): Promise<ImportResult> {
  if (g.__ceRunning) return g.__ceRunning;
  const run = aiRun("ce-import", "ce-import", async () => {
    try {
      const c = cfg(), meta = await readMeta(), S = await load(), now = Date.now();
      const roster = new Set(meta.roster ?? []);
      const hubFrom = meta.hubCursor ? Number(meta.hubCursor) * 1000 - DAY : now - c.lookbackDays * DAY; // 1 day overlap refreshes reactions
      const at = (k: string) => Number(tsOfKey(k) ?? 0) * 1000;

      // Old open tickets only reactions can update: unassigned ones from before the hub window. My tickets without details get a deep read.
      const checkTs = S.tickets.filter((t) => t.source === "ce-request" && t.status === "open" && !t.assignees?.length && at(t.key) && at(t.key) < hubFrom)
        .sort((a, b) => at(b.key) - at(a.key)).slice(0, 40).map((t) => tsOfKey(t.key)!);
      const needDetails = S.tickets.filter((t) => t.mine && t.status === "open" && !t.summary && tsOfKey(t.key)).map((t) => tsOfKey(t.key)!);

      await patchMeta({ progress: "Reading #ce-postsales-recap…" });
      let cost = 0;
      const rc = await recapScan(S, checkTs, needDetails); cost += rc.cost;
      if (!rc.out.recap_found) throw new Error(`Couldn't find a recent recap run in #ce-postsales-recap.${rc.out.note ? " " + rc.out.note : ""}`);
      for (const p of rc.out.people) roster.add(clean([p.emoji])[0] ?? p.emoji);

      const hub: Details[] = [];
      let hubOk = true, cursor = meta.hubCursor;
      const notes = [rc.out.note].filter(Boolean);
      for (let from = hubFrom; from < now; from += WINDOW_DAYS * DAY) {
        const to = Math.min(now, from + WINDOW_DAYS * DAY);
        await patchMeta({ progress: `Reading #customerengineering ${new Date(from).toLocaleDateString()} – ${new Date(to).toLocaleDateString()}…` });
        const h = await hubScan(S, from / 1000, to / 1000); cost += h.cost;
        if (h.out.note) notes.push(h.out.note);
        if (!h.out.ok) { hubOk = false; break; }
        hub.push(...h.out.requests);
        const newest = h.out.requests.map((d) => d.ts).filter((t) => TS.test(t)).sort().at(-1);
        if (newest && (!cursor || newest > cursor)) cursor = newest;
      }

      // Backfill card details for recap-listed tickets we've never read (older than the hub window), a few batches per run.
      const known = new Set([...S.tickets.filter((t) => t.summary).map((t) => t.key), ...hub.map((d) => hubKey(d.ts))]);
      const missing = [...new Set(rc.out.people.flatMap((p) => p.tickets.map((b) => ticketKey(b.url))))]
        .filter((k) => k.startsWith(`slack:${c.hub}/`) && !known.has(k)).map((k) => tsOfKey(k)!).filter(Boolean).slice(0, DETAIL_MAX);
      const details: (Details & { found: boolean })[] = [];
      for (let i = 0; i < missing.length; i += DETAIL_BATCH) {
        await patchMeta({ progress: `Reading details for older tickets (${i + 1}–${Math.min(missing.length, i + DETAIL_BATCH)} of ${missing.length})…` });
        try { const d = await detailScan(S, missing.slice(i, i + DETAIL_BATCH)); cost += d.cost; details.push(...d.out.requests); if (d.out.note) notes.push(d.out.note); }
        catch (e) { notes.push(`Details backfill stopped: ${explain(e)}`); break; } // optional: never fail the sync for it
      }

      let result!: Omit<ImportResult, "at" | "costUsd" | "note">;
      // Status from the recap must win for recap tickets, so apply against the recap *after* the backfilled details.
      await mutate((s) => { const out = applySync(s, { recap: rc.out, hub, hubFrom, hubOk, roster, details }); result = out.result; return out.state; }, "ce-sync");
      const done: ImportResult = { at: new Date().toISOString(), ...result, ...(notes.length && { note: notes.join(" ") }), costUsd: cost };
      await writeMeta({ ...(await readMeta()), lastRun: addDays(0), last: done, lastError: undefined, hubCursor: hubOk ? cursor : meta.hubCursor, roster: [...roster], progress: undefined });
      console.log(`[ce-sync] ${done.open} open (${done.mine} mine) · ${done.created} new · ${done.closed} closed · ${done.tasks} tasks · $${cost.toFixed(2)}`);
      return done;
    } catch (e) {
      const msg = explain(e);
      await patchMeta({ lastRun: addDays(0), lastError: msg, lastErrorAt: new Date().toISOString(), progress: undefined });
      throw new Error(msg);
    } finally {
      g.__ceRunning = undefined;
    }
  });
  g.__ceRunning = run;
  markStart("ce");
  return run;
}

const g = globalThis as unknown as { __ceRunning?: Promise<ImportResult> };
