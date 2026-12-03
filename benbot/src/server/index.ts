// benbot server: runs chat turns through Claude Code (the Agent SDK) using the machine's Claude Code login,
// streams them to the client as NDJSON, and persists chats. Mount `handler` on a catch-all route.
import { createHash, randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import {
  createSdkMcpServer, query, startup, tool,
  type CanUseTool, type EffortLevel, type McpServerConfig, type McpServerStatus, type Options, type Query, type SDKMessage, type SDKUserMessage, type WarmQuery,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { ChatStore } from "./store";
import { BUILTIN_COMPONENTS, toolName, type ComponentDef } from "../ui/schema";
import { AUGMENT_BUDGET, DEFAULT_AUGMENT, isAugmentLevel } from "../augment";
import type { Attachment, AugmentLevel, BenbotInfo, Chat, ContextItem, Message, ModelOption, Part, PermissionRequest, StreamEvent, ToolStatus, TurnMeta, TurnRequest } from "../protocol";

export type { ComponentDef } from "../ui/schema";
export { ChatStore } from "./store";

export const DEFAULT_MODELS: ModelOption[] = [
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5", hint: "Balanced" },
  { id: "claude-opus-5-5", label: "Opus 5.5", hint: "Most capable" },
  { id: "claude-haiku-5-5", label: "Haiku 5.5", hint: "Fastest" },
];

export type BenbotConfig = {
  /** Display name, also used in the system prompt. */
  name?: string;
  /** Route prefix the handler is mounted on. */
  basePath?: string;
  /** Where chats and attachments are stored. */
  storeDir: string;
  /** Working directory for Claude Code (file tools are scoped here). Defaults to process.cwd(). */
  cwd?: string;
  /** App-specific instructions, appended to benbot's base prompt. Called per turn. */
  instructions?: string | ((req: Request) => string | Promise<string>);
  models?: ModelOption[];
  defaultModel?: string;
  effort?: EffortLevel;
  /** MCP servers for the app's own tools. Called per turn (in-process servers need a fresh instance). */
  mcpServers?: () => Record<string, McpServerConfig> | Promise<Record<string, McpServerConfig>>;
  /** Claude Code built-in tools to enable, e.g. ["WebSearch", "WebFetch", "Read", "Glob", "Grep"]. Default: web tools only. */
  builtinTools?: string[];
  /** App-defined rich components (rendered by matching `renderers` in <BenbotSidebar>). */
  components?: Record<string, ComponentDef>;
  /** Built-in component kinds to leave out. */
  disableComponents?: string[];
  /** Whether a tool call needs the user's approval. Default: names that look destructive or outward-facing. */
  requireApproval?: (tool: string, input: unknown) => boolean;
  /** Gate every request (e.g. localhost only). benbot acts with your Claude Code login, so don't expose it. */
  authorize?: (req: Request) => boolean | Promise<boolean>;
  /** "claude-code" (default) strips ANTHROPIC_API_KEY so your Claude Code login is used; "env" passes the environment through. */
  auth?: "claude-code" | "env";
  pathToClaudeCodeExecutable?: string;
  maxTurns?: number;
  /** Also load the MCP servers from your Claude Code / claude.ai config (Gmail, Slack, …). Default false: only `mcpServers`. */
  inheritMcpServers?: boolean;
  /**
   * claude.ai connectors the agent may use, keyed by connector name as shown in claude.ai ("Slack"), each with the tools it
   * may call ("slack_read_file"), or ["*"] for all of that connector's tools. Every other connector, and every other tool of
   * these, is removed from the session, and a call outside the list is refused without asking. Listed tools run without an
   * approval prompt, except ones that look irreversible (delete, trash, share, …; see `requireApproval`).
   * Needs auth "claude-code" (connectors come with the Claude Code login).
   * Results too big for the context are saved by Claude Code to a file, so this also enables a Read tool that can only open
   * those files (paged with offset/limit). Ignored when `inheritMcpServers` is set.
   */
  connectors?: Record<string, string[]>;
  /**
   * Defer MCP tools behind tool search (the ToolSearch tool loads them on demand), so many connectors fit in the context.
   * The app's own `mcpServers` and the rich-component tools are always loaded. Default false.
   */
  toolSearch?: boolean;
  /**
   * Turn the client's context items (their `ref`s) into details sized for the augmentation level, from fresh data.
   * Return the items to send, in priority order (pinned items always go first). Items without detail are sent as labels.
   */
  resolveContext?: (items: ContextItem[], o: { level: AugmentLevel; text: string; req: Request }) => ContextItem[] | Promise<ContextItem[]>;
  /** Added once when a chat's session starts (SessionStart hook), e.g. a compact index of the workspace. Return "" to skip. */
  sessionContext?: (o: { level: AugmentLevel; req: Request }) => string | Promise<string>;
  /** Extra guidance for the model when a tool fails (PostToolUseFailure hook). Default: a short generic hint. */
  toolFailureHint?: (tool: string, error: string) => string | undefined;
};

const DESTRUCTIVE = /(^|_|__)(delete|remove|destroy|drop|purge|archive|send|post|publish|share|transition|execute)/i;
/** Connector tools that still ask first when the connector is enabled: irreversible or they change who can see something. */
const CONNECTOR_DESTRUCTIVE = /(^|_)(delete|trash|destroy|purge|remove|clear|share|mark_.*spam)|^executeDestructive$/i;
const UI_SERVER = "benbot_ui";
const MAX_ATTACHMENT = 8 * 1024 * 1024;
const MAX_OUTPUT = 24_000;

type Pending = { resolve: (d: "allow" | "always" | "deny") => void; chatId: string; req: PermissionRequest };
type Registry = { running: Map<string, AbortController>; pending: Map<string, Pending> };
type Connector = { name: string; status: string; tools: string[] };
// Survive dev hot reloads: the stream and the /permission POST must see the same maps.
const G = globalThis as unknown as { __benbot?: Record<string, Registry>; __benbotConnectors?: { at: number; list: Promise<Connector[]> } };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Claude Code's tool prefix for an MCP server: "claude.ai Slack" → "mcp__claude_ai_Slack__". */
const mcpPrefix = (server: string) => `mcp__${server.replace(/[^A-Za-z0-9_-]/g, "_")}__`;
const isConnectorName = (server: string, key: string) => server === `claude.ai ${key}` || server === key;

/** Poll until every server `pick` selects has left "pending" (or `ms` passes). Returns the last status list. */
async function settle(q: Query, pick: (s: McpServerStatus) => boolean, ms: number, signal?: AbortSignal): Promise<McpServerStatus[]> {
  const end = Date.now() + ms;
  let st: McpServerStatus[] = [];
  while (Date.now() < end && !signal?.aborted) {
    st = await q.mcpServerStatus();
    const picked = st.filter(pick);
    if (picked.length && picked.every((s) => s.status !== "pending")) break;
    await sleep(300);
  }
  return st;
}

/**
 * The user's claude.ai connectors and their tools, from a session that only reads MCP status (no prompt, nothing toggled:
 * toggleMcpServer would save "disabled" into the user's Claude Code config). Cached for an hour.
 */
function connectorCatalog(env: Record<string, string | undefined>, exe?: string): Promise<Connector[]> {
  const hit = G.__benbotConnectors;
  if (hit && Date.now() - hit.at < 3_600_000) return hit.list;
  const list = (async () => {
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    async function* none(): AsyncGenerator<SDKUserMessage> { await hold; }
    const q = query({
      prompt: none(),
      options: { tools: [], settingSources: [], strictMcpConfig: false, mcpServers: {}, persistSession: false, env, ...(exe && { pathToClaudeCodeExecutable: exe }) },
    });
    try {
      const st = await settle(q, () => true, 30_000);
      return st.filter((s) => s.source === "claudeai" || s.scope === "claudeai")
        .map((s) => ({ name: s.name, status: s.status, tools: (s.tools ?? []).map((t) => t.name) }));
    } finally { release(); q.close(); }
  })();
  G.__benbotConnectors = { at: Date.now(), list };
  list.catch((e) => { console.error("[benbot] connector catalog", e); if (G.__benbotConnectors?.list === list) G.__benbotConnectors = undefined; });
  return list;
}

type Auth = "claude-code" | "env";

/** Everything needed to give a session an allowlist of claude.ai connector tools (see BenbotConfig.connectors). */
function connectorKit(connectors: Record<string, string[]>, auth?: Auth, exe?: string) {
  const keys = Object.keys(connectors).filter((k) => connectors[k]?.length);
  const allowed = new Set(keys.flatMap((k) => connectors[k].filter((t) => t !== "*").map((t) => `${mcpPrefix(`claude.ai ${k}`)}${t}`)));
  const whole = keys.filter((k) => connectors[k].includes("*")).map((k) => mcpPrefix(`claude.ai ${k}`));
  const allows = (tool: string) => allowed.has(tool) || whole.some((p) => tool.startsWith(p));
  const wanted = (server: string) => keys.some((k) => isConnectorName(server, k));
  return {
    keys, allows, use: keys.length > 0,
    /** Everything the session must not see: other connectors whole, and the non-allowed tools of allowed ones. */
    async denyList(): Promise<string[]> {
      const list = await connectorCatalog(envFor(auth), exe).catch(() => [] as Connector[]);
      return list.flatMap((c) => wanted(c.name)
        ? c.tools.map((t) => mcpPrefix(c.name) + t).filter((t) => !allows(t))
        : [mcpPrefix(c.name).slice(0, -2)]);
    },
    /** Wait for the connectors to connect; "" when they're up, else a note for the model saying which isn't. */
    ready(q: Query, signal?: AbortSignal, who = "benbot"): Promise<string> {
      return settle(q, (s) => wanted(s.name), 20_000, signal)
        .then((st) => keys.map((k) => {
          const s = st.find((x) => isConnectorName(x.name, k));
          return s?.status === "connected" ? "" : `[${who} note] The claude.ai ${k} connector is ${s?.status ?? "not connected"}, so its tools aren't available `
            + `this turn. If the user asks for ${k}, tell them to check it's connected in claude.ai (Settings › Connectors).`;
        }).filter(Boolean).join("\n"))
        .catch((e) => { console.error("[benbot] connectors", e); return ""; });
    },
  };
}

/**
 * With connectors on, Read exists only to page through results Claude Code saved to a file. Hooks run even where Claude
 * Code would auto-allow a read (inside cwd), so this is the guard that keeps it off everything else.
 */
const spillReadGuard = {
  matcher: "Read",
  hooks: [async (i: { hook_event_name: string; tool_input?: unknown }) => {
    if (i.hook_event_name !== "PreToolUse") return {};
    const file = String((i.tool_input as { file_path?: unknown })?.file_path ?? "");
    return isSpilledResult(file) ? {} : {
      hookSpecificOutput: {
        hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const,
        permissionDecisionReason: "Read can only open tool results that were saved to a file because they were too big.",
      },
    };
  }],
};

/**
 * Options for a headless session (no prompt of its own) that may use only the listed claude.ai connector tools, plus
 * Read for oversized results. Merge into your own options; send the prompt after `ready(q)` resolves (the string is a
 * note to append when a connector isn't up). For background jobs such as fetching titles.
 */
export async function connectorSession(connectors: Record<string, string[]>, o: { auth?: Auth; pathToClaudeCodeExecutable?: string } = {}) {
  const kit = connectorKit(connectors, o.auth, o.pathToClaudeCodeExecutable);
  const options: Options = {
    tools: ["Read"], settingSources: [], strictMcpConfig: false, mcpServers: {}, permissionMode: "default", persistSession: false,
    disallowedTools: await kit.denyList(),
    canUseTool: async (tool, input) => kit.allows(tool) || tool === "Read"
      ? { behavior: "allow", updatedInput: input }
      : { behavior: "deny", message: "Only the listed read tools are available." },
    hooks: { PreToolUse: [spillReadGuard] },
    env: { ...envFor(o.auth), ENABLE_TOOL_SEARCH: "false" },
    ...(o.pathToClaudeCodeExecutable && { pathToClaudeCodeExecutable: o.pathToClaudeCodeExecutable }),
  };
  return { options, ready: (q: Query, signal?: AbortSignal) => kit.ready(q, signal, "note") };
}

/** Mark every tool of an in-process MCP server (an @modelcontextprotocol/sdk McpServer) as never deferred by tool search. */
function alwaysLoadTools(server: unknown) {
  type T = { _meta?: Record<string, unknown>; update?: (u: { _meta: Record<string, unknown> }) => void };
  const tools = (server as { _registeredTools?: Record<string, T> })?._registeredTools;
  for (const t of Object.values(tools ?? {})) t.update?.({ _meta: { ...t._meta, "anthropic/alwaysLoad": true } });
}

/** Files Claude Code saved because a tool result was too big for the context (…/projects/<project>/<session>/tool-results/…). */
function isSpilledResult(file: string) {
  const projects = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects") + path.sep;
  const f = path.resolve(file);
  return f.startsWith(projects) && f.includes(`${path.sep}tool-results${path.sep}`);
}

function envFor(auth: BenbotConfig["auth"]) {
  const env: Record<string, string | undefined> = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "benbot/0.1" };
  if (auth !== "env") { delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN; }
  return env;
}

const BASE_PROMPT = (name: string, components: string[]) => `You are ${name}, an assistant embedded in a sidebar inside the user's app.
Be concise and direct. Use Markdown (headings sparingly, lists, tables, fenced code with a language).

Rich components: you can render cards with the ${UI_SERVER} tools (${components.join(", ")}).
- Prefer a component over prose when it fits: stats for numbers, tickets for issues, event for meetings, context for sources you used, files for file excerpts, image/video/gallery for media.
- Keep a short sentence of prose with a component; don't repeat everything the card already shows.
- ask_choices and ask_form are interactive: after calling one, END YOUR TURN and wait. The user's answer arrives as the next message.
- Never invent URLs for media or links.`;

const SPILL_PROMPT = `When a tool result is too big to show, it's saved to a file and you get its path. Read that file with Read in pages
(offset/limit) until you've read all of it. Never treat a partial read as the whole document; if you stop early, say how far you got.`;

const TOOL_SEARCH_PROMPT = `Some tools (the connectors') are deferred: you see their names, but must load them with ToolSearch before calling them
(query "select:<name>,<name>" for known names, or keywords to find one). Never tell the user a tool is unavailable without searching first.`;

export function createBenbot(cfg: BenbotConfig) {
  const name = cfg.name ?? "benbot";
  const base = (cfg.basePath ?? "/api/benbot").replace(/\/$/, "");
  const store = new ChatStore(cfg.storeDir);
  const models = cfg.models ?? DEFAULT_MODELS;
  const defaultModel = cfg.defaultModel ?? models[0].id;
  const reg = ((G.__benbot ??= {})[name] ??= { running: new Map(), pending: new Map() });
  const needsApproval = cfg.requireApproval ?? ((t: string) => DESTRUCTIVE.test(t.split("__").pop() ?? t));

  // ---- claude.ai connectors (an allowlist; see BenbotConfig.connectors) ----
  const kit = connectorKit(cfg.inheritMcpServers ? {} : cfg.connectors ?? {}, cfg.auth, cfg.pathToClaudeCodeExecutable);
  const useConnectors = kit.use;
  if (useConnectors) void kit.denyList(); // warm the catalog so the first turn doesn't wait for it

  // ---- components → tools ----
  const defs: Record<string, ComponentDef> = { ...BUILTIN_COMPONENTS, ...cfg.components };
  for (const k of cfg.disableComponents ?? []) delete defs[k];
  const byTool = new Map(Object.entries(defs).map(([kind, d]) => [`mcp__${UI_SERVER}__${toolName(kind, d)}`, { kind, def: d }]));
  const toolSearch = !!cfg.toolSearch;
  const uiServer = () => createSdkMcpServer({
    name: UI_SERVER, version: "1.0.0", alwaysLoad: toolSearch,
    tools: Object.entries(defs).map(([kind, d]) => tool(toolName(kind, d), d.description, d.input, async () => ({
      content: [{
        type: "text" as const,
        text: d.interactive
          ? "Shown to the user. Stop here and end your turn; their answer will arrive as the next user message."
          : "Displayed to the user.",
      }],
    }))),
  });

  const info: BenbotInfo = { name, models, defaultModel, components: Object.keys(defs) };

  // ---- one turn ----
  async function turn(req: Request, body: TurnRequest): Promise<Response> {
    const text = String(body.text ?? "").slice(0, 100_000);
    if (!text.trim() && !body.attachments?.length && !body.respond) return json({ error: "Empty message" }, 400);
    const model = models.some((m) => m.id === body.model) ? body.model! : defaultModel;

    let chat: Chat | null = body.chatId ? await store.get(body.chatId) : null;
    if (body.chatId && !chat) return json({ error: "Chat not found" }, 404);
    if (chat && reg.running.has(chat.id)) return json({ error: "This chat is already answering" }, 409);
    const now = Date.now();
    chat ??= { id: randomUUID(), title: titleFrom(text), created: now, updated: now, messages: [] };
    chat.model = model;

    // Attachments → stored files + content blocks for the model.
    const attachments: Attachment[] = [];
    const blocks: Record<string, unknown>[] = [];
    for (const a of body.attachments ?? []) {
      const data = Buffer.from(a.data, "base64");
      if (data.length > MAX_ATTACHMENT) return json({ error: `${a.name} is over 8 MB` }, 413);
      const mime = a.mime || "application/octet-stream";
      const kind = /^image\/(png|jpeg|gif|webp)$/.test(mime) ? "image" : mime === "application/pdf" ? "pdf" : "text";
      const id = randomUUID();
      await store.putFile(id, data, mime);
      attachments.push({ id, name: a.name.slice(0, 200), mime, size: data.length, kind, url: `${base}/files/${id}` });
      if (kind === "image") blocks.push({ type: "image", source: { type: "base64", media_type: mime as "image/png", data: a.data } });
      else if (kind === "pdf") blocks.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: a.data }, title: a.name });
      else blocks.push({ type: "text", text: `<attached_file name="${a.name.replace(/"/g, "'")}">\n${data.toString("utf8").slice(0, 200_000)}\n</attached_file>` });
    }

    // Answering an interactive component: record the answer on the card.
    let answers: Message["answers"];
    let answerText = "";
    if (body.respond) {
      const part = chat.messages.flatMap((m) => m.parts).find((p) => p.id === body.respond!.partId);
      if (part?.type === "ui") {
        part.response = body.respond.value;
        answers = { partId: part.id, kind: part.kind };
        answerText = `[The user answered your ${part.kind} card (${part.id})]\n${JSON.stringify(body.respond.value, null, 1)}`;
      }
    }

    // Context: resolve refs at the requested level, then send only what changed since this session last saw it, within budget.
    const level: AugmentLevel = isAugmentLevel(body.augment) ? body.augment : DEFAULT_AUGMENT;
    const raw = (body.context ?? []).slice(0, 16).map(cleanContext);
    const resolved = cfg.resolveContext ? await Promise.resolve(cfg.resolveContext(raw, { level, text, req })).catch((e) => { console.error("[benbot] resolveContext", e); return raw; }) : raw;
    const { text: ctxText, sent, items: ctx } = renderContext(resolved, level, chat.ctxSent ?? {});
    chat.ctxSent = sent;
    const promptText = ctxText + [answerText, text].filter(Boolean).join("\n\n");
    blocks.unshift({ type: "text", text: promptText || "(see attachments)" });

    const user: Message = {
      id: randomUUID(), role: "user", ts: now, parts: text ? [{ type: "text", id: randomUUID(), text }] : [],
      ...(attachments.length && { attachments }), ...(ctx.length && { context: ctx }), ...(answers && { answers }),
    };
    const assistant: Message = { id: randomUUID(), role: "assistant", ts: now, parts: [], meta: { model } };
    chat.messages.push(user);
    chat.updated = now;
    await store.save(chat);

    const ac = new AbortController();
    reg.running.set(chat.id, ac);
    const instructions = typeof cfg.instructions === "function" ? await cfg.instructions(req) : cfg.instructions ?? "";
    const appServers = (await cfg.mcpServers?.()) ?? {};
    if (toolSearch) for (const s of Object.values(appServers)) if (s.type === "sdk") alwaysLoadTools(s.instance);
    const connectorDeny = useConnectors ? await kit.denyList() : [];
    const c = chat;

    const stream = new ReadableStream<Uint8Array>({
      start: async (ctl) => {
        const enc = new TextEncoder();
        let closed = false;
        const emit = (e: StreamEvent) => { if (!closed) try { ctl.enqueue(enc.encode(JSON.stringify(e) + "\n")); } catch { closed = true; } };
        emit({ t: "start", chatId: c.id, user, assistantId: assistant.id, title: c.title });

        const parts = assistant.parts;
        const find = (id: string) => parts.find((p) => p.id === id);
        const streamed = new Map<string, Set<string>>(); // message id → block types already streamed
        let curMsg = "";
        const blockIds = new Map<number, string>();
        let finished!: () => void;
        const done = new Promise<void>((r) => (finished = r));

        const setTool = (id: string, status: ToolStatus, extra: { output?: string; images?: string[] } = {}) => {
          const p = find(id);
          if (p?.type !== "tool") return;
          Object.assign(p, { status, ...extra });
          emit({ t: "tool", id, status, ...extra });
        };

        const canUseTool: CanUseTool = async (toolName, input, opts) => {
          const allow = { behavior: "allow" as const, updatedInput: input };
          if (useConnectors && toolName.startsWith("mcp__claude_ai_")) {
            if (!kit.allows(toolName)) return { behavior: "deny", message: "That connector tool isn't enabled in this app." };
            // Enabled connector tools run without asking; only irreversible ones get the approval card below.
            if (!CONNECTOR_DESTRUCTIVE.test(toolName.split("__").pop() ?? "")) return allow;
          } else if (useConnectors && toolName === "Read") return allow; // path checked by the PreToolUse hook
          else if (byTool.has(toolName) || !needsApproval(toolName, input)) return allow;
          if (c.alwaysAllow?.includes(toolName)) return allow;
          const id = randomUUID();
          const pr: PermissionRequest = { id, toolUseId: opts.toolUseID, tool: toolName, title: opts.title, description: opts.description, input };
          if (opts.toolUseID) setTool(opts.toolUseID, "awaiting");
          emit({ t: "permission", req: pr });
          const decision = await new Promise<"allow" | "always" | "deny">((resolve) => {
            reg.pending.set(id, { resolve, chatId: c.id, req: pr });
            const abort = () => resolve("deny");
            setTimeout(abort, 15 * 60_000); // nobody answered
            opts.signal.addEventListener("abort", abort, { once: true });
            ac.signal.addEventListener("abort", abort, { once: true });
          });
          reg.pending.delete(id);
          emit({ t: "permission_done", id });
          if (decision === "always") c.alwaysAllow = [...new Set([...(c.alwaysAllow ?? []), toolName])];
          if (decision === "deny") {
            if (opts.toolUseID) setTool(opts.toolUseID, "denied");
            return { behavior: "deny", message: "The user declined this action. Ask before trying something else." };
          }
          if (opts.toolUseID) setTool(opts.toolUseID, "running");
          return { behavior: "allow", updatedInput: input };
        };

        // Connectors connect in the background after the session starts; a prompt sent before that reaches the model without
        // their tools. Hold it until they're up (a few seconds), or add a note saying which one isn't.
        let openGate!: (note: string) => void;
        const gate = new Promise<string>((r) => (openGate = r));
        if (!useConnectors) openGate("");

        async function* prompt(): AsyncGenerator<SDKUserMessage> {
          const note = await gate;
          if (note) blocks.push({ type: "text", text: note });
          yield { type: "user", parent_tool_use_id: null, message: { role: "user", content: blocks as unknown as Exclude<SDKUserMessage["message"]["content"], string> } };
          await done; // keep input open until the turn finishes (permission prompts need it)
        }

        const options: Options = {
          model, cwd: cfg.cwd, abortController: ac, includePartialMessages: true, settingSources: [],
          systemPrompt: [BASE_PROMPT(name, Object.entries(defs).map(([k, d]) => toolName(k, d))), useConnectors && SPILL_PROMPT, toolSearch && TOOL_SEARCH_PROMPT, instructions, `Today is ${new Date().toDateString()}.`].filter(Boolean).join("\n\n"),
          tools: [...new Set([...(cfg.builtinTools ?? ["WebSearch", "WebFetch"]), ...(useConnectors ? ["Read"] : []), ...(toolSearch ? ["ToolSearch"] : [])])],
          ...(connectorDeny.length && { disallowedTools: connectorDeny }),
          mcpServers: { ...appServers, [UI_SERVER]: uiServer() },
          canUseTool, permissionMode: "default", maxTurns: cfg.maxTurns ?? 40,
          hooks: {
            // Once per chat: workspace-level context that would bust the prompt cache if it lived in the system prompt.
            ...(cfg.sessionContext && {
              SessionStart: [{
                hooks: [async (i) => {
                  if (i.hook_event_name !== "SessionStart" || i.source !== "startup") return {};
                  const extra = await cfg.sessionContext!({ level, req });
                  return extra ? { hookSpecificOutput: { hookEventName: "SessionStart" as const, additionalContext: extra } } : {};
                }],
              }],
            }),
            // With connectors on, Read exists only to page through results Claude Code saved to a file. Hooks run even where
            // Claude Code would auto-allow a read (inside cwd), so this is the guard that keeps it off the app's own files.
            ...(useConnectors && !(cfg.builtinTools ?? []).includes("Read") && { PreToolUse: [spillReadGuard] }),
            // Steer the retry so one failure doesn't turn into several guessed calls.
            PostToolUseFailure: [{
              hooks: [async (i) => {
                if (i.hook_event_name !== "PostToolUseFailure" || i.is_interrupt) return {};
                const hint = cfg.toolFailureHint ? cfg.toolFailureHint(i.tool_name, i.error) : FAILURE_HINT;
                return hint ? { hookSpecificOutput: { hookEventName: "PostToolUseFailure" as const, additionalContext: hint } } : {};
              }],
            }],
            // Compaction summarizes earlier context away: forget what was sent so the next message re-sends it in full.
            PostCompact: [{ hooks: [async () => { c.ctxSent = {}; return {}; }] }],
          },
          // Without this, Claude Code also loads the user's own MCP servers and claude.ai connectors mid-turn
          // (hundreds of tools, ~100k+ tokens per call, and access the app never asked for).
          // `connectors` needs it off too (claude.ai connectors only load without it), but disallowedTools trims them to the
          // allowlist, and settingSources stays [] so the user's own MCP servers, hooks and rules still don't load.
          strictMcpConfig: !cfg.inheritMcpServers && !useConnectors,
          ...(cfg.effort && { effort: cfg.effort }),
          ...(c.sessionId && { resume: c.sessionId }),
          ...(cfg.pathToClaudeCodeExecutable && { pathToClaudeCodeExecutable: cfg.pathToClaudeCodeExecutable }),
          env: { ...envFor(cfg.auth), ENABLE_TOOL_SEARCH: toolSearch ? "true" : "false", ...(!cfg.inheritMcpServers && !useConnectors && { ENABLE_CLAUDEAI_MCP_SERVERS: "false" }) },
          title: `${name}: ${c.title}`,
        };

        const handle = (m: SDKMessage) => {
          if (m.type === "system" && m.subtype === "init") { c.sessionId = m.session_id; return; }
          if (m.type === "system" && m.subtype === "api_retry") { emit({ t: "status", text: `Retrying (attempt ${m.attempt} of ${m.max_retries})…` }); return; }
          if ("parent_tool_use_id" in m && m.parent_tool_use_id) return; // subagent traffic

          if (m.type === "stream_event") {
            const ev = m.event;
            if (ev.type === "message_start") { curMsg = ev.message.id; blockIds.clear(); }
            else if (ev.type === "content_block_start" && (ev.content_block.type === "text" || ev.content_block.type === "thinking")) {
              const kind = ev.content_block.type;
              const id = `${curMsg}-${ev.index}`;
              blockIds.set(ev.index, id);
              (streamed.get(curMsg) ?? streamed.set(curMsg, new Set()).get(curMsg)!).add(kind);
              const part: Part = { type: kind, id, text: "" };
              parts.push(part);
              emit({ t: "part", part });
            } else if (ev.type === "content_block_delta") {
              const id = blockIds.get(ev.index);
              const p = id ? find(id) : undefined;
              const d = ev.delta.type === "text_delta" ? ev.delta.text : ev.delta.type === "thinking_delta" ? ev.delta.thinking : "";
              if (p && (p.type === "text" || p.type === "thinking") && d) { p.text += d; emit({ t: "delta", id: p.id, text: d }); }
            }
            return;
          }

          if (m.type === "assistant") {
            if (m.error && m.error !== "unknown") { /* surfaced via result */ }
            const seen = streamed.get(m.message.id);
            m.message.content.forEach((b, i) => {
              if ((b.type === "text" || b.type === "thinking") && !seen?.has(b.type)) {
                const t = b.type === "text" ? b.text : b.thinking;
                if (!t.trim()) return;
                const part: Part = { type: b.type, id: `${m.message.id}-full-${i}`, text: t };
                parts.push(part);
                emit({ t: "part", part });
              } else if (b.type === "tool_use" || b.type === "mcp_tool_use" as string) {
                const tb = b as { id: string; name: string; input: unknown };
                if (find(tb.id)) return;
                const ui = byTool.get(tb.name);
                const part: Part = ui
                  ? { type: "ui", id: tb.id, kind: ui.kind, data: (tb.input ?? {}) as Record<string, unknown>, ...(ui.def.interactive && { interactive: true }) }
                  : { type: "tool", id: tb.id, name: tb.name, input: tb.input, status: "running" };
                parts.push(part);
                emit({ t: "part", part });
              }
            });
            return;
          }

          if (m.type === "user") {
            const content = m.message.content;
            if (typeof content === "string") return;
            for (const b of content) {
              if (b.type !== "tool_result") continue;
              const p = find(b.tool_use_id);
              if (p?.type !== "tool" || p.status === "denied") continue;
              const { text, images } = flatten(b.content);
              setTool(p.id, b.is_error ? "error" : "done", { output: text.slice(0, MAX_OUTPUT), ...(images.length && { images }) });
            }
            return;
          }

          if (m.type === "result") {
            if (process.env.BENBOT_DEBUG) console.error("[benbot] usage", m.num_turns, JSON.stringify(m.modelUsage));
            const meta: TurnMeta = {
              model, durationMs: m.duration_ms, costUsd: m.total_cost_usd,
              inputTokens: (m.usage.input_tokens ?? 0) + (m.usage.cache_read_input_tokens ?? 0) + (m.usage.cache_creation_input_tokens ?? 0),
              outputTokens: m.usage.output_tokens,
            };
            assistant.meta = meta;
            if (m.subtype !== "success" && !ac.signal.aborted) {
              const why = m.subtype === "error_max_turns" ? "Stopped: hit the turn limit." : m.errors?.join("\n") || "Something went wrong.";
              const part: Part = { type: "error", id: randomUUID(), text: why };
              parts.push(part); emit({ t: "part", part });
            }
            finished();
          }
        };

        try {
          const q = query({ prompt: prompt(), options });
          if (useConnectors) {
            emit({ t: "status", text: `Connecting to ${kit.keys.join(", ")}…` });
            kit.ready(q, ac.signal, name).then(openGate);
          }
          for await (const m of q) {
            handle(m);
            if (m.type === "result") break;
          }
        } catch (e) {
          if (!ac.signal.aborted) {
            const part: Part = { type: "error", id: randomUUID(), text: explain(e) };
            parts.push(part); emit({ t: "part", part });
          }
        } finally {
          finished();
          for (const p of parts) if (p.type === "tool" && (p.status === "running" || p.status === "awaiting")) p.status = ac.signal.aborted ? "denied" : "error";
          if (ac.signal.aborted) assistant.meta = { ...assistant.meta, stopped: true };
          for (const [id, p] of reg.pending) if (p.chatId === c.id) { p.resolve("deny"); reg.pending.delete(id); }
          reg.running.delete(c.id);
          c.messages.push(assistant);
          c.updated = Date.now();
          await store.save(c).catch(() => {});
          emit({ t: "done", meta: assistant.meta ?? {} });
          closed = true;
          try { ctl.close(); } catch {}
        }
      },
      // Closing the tab doesn't stop the turn: it finishes and saves. Stop is explicit (POST /stop).
    });
    return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
  }

  // ---- router ----
  async function handler(req: Request): Promise<Response> {
    if (cfg.authorize && !(await cfg.authorize(req))) return json({ error: "Not allowed" }, 403);
    const url = new URL(req.url);
    const seg = url.pathname.startsWith(base) ? url.pathname.slice(base.length).split("/").filter(Boolean) : [];
    const M = req.method;
    try {
      if (M === "GET" && seg[0] === "info") return json(info);
      if (M === "GET" && seg[0] === "chats" && !seg[1]) return json(await store.list());
      if (seg[0] === "chats" && seg[1]) {
        if (M === "GET") { const c = await store.get(seg[1]); return c ? json({ ...c, running: reg.running.has(c.id), pending: [...reg.pending.values()].filter((p) => p.chatId === c.id).map((p) => p.req) }) : json({ error: "Not found" }, 404); }
        if (M === "DELETE") { reg.running.get(seg[1])?.abort(); await store.remove(seg[1]); return json({ ok: true }); }
        if (M === "PATCH") {
          const c = await store.get(seg[1]); if (!c) return json({ error: "Not found" }, 404);
          const b = await req.json().catch(() => ({})) as { title?: string };
          if (b.title?.trim()) c.title = b.title.trim().slice(0, 120);
          await store.save(c); return json({ ok: true });
        }
      }
      if (M === "GET" && seg[0] === "files" && seg[1]) {
        const f = await store.getFile(seg[1]);
        if (!f) return json({ error: "Not found" }, 404);
        const safe = /^image\/(png|jpeg|gif|webp)$|^application\/pdf$/.test(f.mime) ? f.mime : "text/plain; charset=utf-8";
        return new Response(new Uint8Array(f.data), { headers: { "content-type": safe, "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff", "content-security-policy": "sandbox" } });
      }
      if (M === "POST" && seg[0] === "chat") return await turn(req, await req.json());
      if (M === "POST" && seg[0] === "stop") {
        const { chatId } = await req.json() as { chatId: string };
        reg.running.get(chatId)?.abort();
        return json({ ok: true });
      }
      if (M === "POST" && seg[0] === "permission") {
        const { id, decision } = await req.json() as { id: string; decision: "allow" | "always" | "deny" };
        const p = reg.pending.get(id);
        if (!p) return json({ error: "That request is no longer waiting" }, 404);
        p.resolve(decision === "allow" || decision === "always" ? decision : "deny");
        return json({ ok: true });
      }
      return json({ error: "Not found" }, 404);
    } catch (e) {
      return json({ error: explain(e) }, 500);
    }
  }

  return { handler, GET: handler, POST: handler, PATCH: handler, DELETE: handler, store, info };
}

// ---------- one-shot structured calls (no API key needed) ----------

export type StructuredOptions<T extends z.ZodType> = {
  system: string;
  prompt: string;
  schema: T;
  model?: string;
  effort?: EffortLevel;
  auth?: BenbotConfig["auth"];
  pathToClaudeCodeExecutable?: string;
  /** Keep a Claude Code process warm for the next call with the same model (cuts ~3s off each call). */
  warm?: boolean;
};

const warmPool = new Map<string, Promise<WarmQuery>>();

/** Ask Claude for JSON matching `schema`, through Claude Code. */
export async function structured<T extends z.ZodType>(o: StructuredOptions<T>): Promise<z.infer<T>> {
  const model = o.model ?? "claude-haiku-5-5";
  const options: Options = {
    model, tools: [], settingSources: [], persistSession: false, maxTurns: 4, strictMcpConfig: true, mcpServers: {},
    systemPrompt: o.system, effort: o.effort ?? "low",
    outputFormat: { type: "json_schema", schema: z.toJSONSchema(o.schema, { target: "draft-7" }) as Record<string, unknown> }, // the CLI's validator only knows draft-07
    env: { ...envFor(o.auth), ENABLE_CLAUDEAI_MCP_SERVERS: "false" },
    ...(o.pathToClaudeCodeExecutable && { pathToClaudeCodeExecutable: o.pathToClaudeCodeExecutable }),
  };
  const key = JSON.stringify([model, o.system, options.outputFormat, o.effort, o.auth]);
  let q: ReturnType<typeof query>;
  const warm = o.warm ? warmPool.get(key) : undefined;
  if (warm) {
    warmPool.delete(key);
    q = (await warm.catch(() => null))?.query(o.prompt) ?? query({ prompt: o.prompt, options });
  } else q = query({ prompt: o.prompt, options });
  if (o.warm) warmPool.set(key, startup({ options }).catch((e) => { warmPool.delete(key); throw e; }));

  for await (const m of q) {
    if (m.type !== "result") continue;
    if (m.subtype !== "success") throw new Error(m.errors?.join("; ") || `Claude stopped (${m.subtype})`);
    if (m.is_error) throw new Error(m.result || "Claude returned an error");
    const parsed = o.schema.safeParse(m.structured_output ?? safeJson(m.result));
    if (!parsed.success) throw new Error("Claude returned an unexpected answer");
    return parsed.data;
  }
  throw new Error("Claude ended without an answer");
}

// ---------- helpers ----------

const FAILURE_HINT = "That tool call failed. Read the error: if a name or id wasn't found, look it up with a list/get tool instead of guessing, and don't repeat the same input.";

function cleanContext(c: ContextItem): ContextItem {
  const r = c.ref;
  return {
    id: String(c.id).slice(0, 120), label: String(c.label).slice(0, 200),
    ...(c.kind && { kind: String(c.kind).slice(0, 40) }),
    ...(c.detail && { detail: String(c.detail).slice(0, 20_000) }),
    ...(c.pinned && { pinned: true }),
    ...(r && typeof r === "object" && {
      ref: {
        type: String(r.type).slice(0, 40),
        ...(r.id && { id: String(r.id).slice(0, 120) }),
        ...(Array.isArray(r.ids) && { ids: r.ids.slice(0, 200).map((x) => String(x).slice(0, 120)) }),
        ...(r.text && { text: String(r.text).slice(0, 20_000) }),
      },
    }),
  };
}

const fingerprint = (c: ContextItem) => createHash("sha1").update(`${c.kind}\u0000${c.label}\u0000${c.detail ?? ""}`).digest("base64url").slice(0, 16);

/**
 * Render context for the prompt. Pinned items go first. An item whose detail this session already saw is sent as a
 * one-line reminder; the rest are sent in full while the level's budget lasts, then as labels only.
 */
function renderContext(items: ContextItem[], level: AugmentLevel, prev: Record<string, string>) {
  const ordered = [...items.filter((c) => c.pinned), ...items.filter((c) => !c.pinned)];
  let budget = AUGMENT_BUDGET[level];
  const sent: Record<string, string> = { ...prev };
  const lines: string[] = [];
  for (const c of ordered) {
    const head = `- ${c.kind ? c.kind + ": " : ""}${c.label}${c.pinned ? " [attached]" : ""}`;
    if (!c.detail) { lines.push(head); continue; }
    const fp = fingerprint(c);
    if (prev[c.id] === fp) { lines.push(`${head} (unchanged; details earlier in this chat)`); continue; }
    const body = `\n  ${c.detail.replace(/\n/g, "\n  ")}`;
    if (body.length <= budget) { lines.push(head + body); budget -= body.length; sent[c.id] = fp; }
    else if (c.pinned && budget > 400) { lines.push(head + body.slice(0, budget) + "\n  …(truncated)"); budget = 0; delete sent[c.id]; }
    else { lines.push(`${head} (details left out to save space; look it up with tools if you need it)`); delete sent[c.id]; }
  }
  const text = lines.length
    ? `<app_context note="What the user is looking at or pointed you to in the app. Use it when relevant.">\n${lines.join("\n")}\n</app_context>\n\n`
    : "";
  // Keep the resolved detail on the stored message (shows what the model saw), but not the raw refs.
  return { text, sent, items: ordered.map(({ ref: _ref, ...c }) => c) };
}

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });
const safeJson = (s: string) => { try { return JSON.parse(s); } catch { return undefined; } };
const titleFrom = (t: string) => { const s = t.replace(/\s+/g, " ").trim(); return s ? (s.length > 60 ? s.slice(0, 57) + "…" : s) : "New chat"; };

function flatten(content: unknown): { text: string; images: string[] } {
  if (typeof content === "string") return { text: content, images: [] };
  const out: string[] = [], images: string[] = [];
  for (const b of Array.isArray(content) ? content : []) {
    if (b?.type === "text") out.push(b.text);
    else if (b?.type === "image" && b.source?.type === "base64" && b.source.data.length < 2_000_000) images.push(`data:${b.source.media_type};base64,${b.source.data}`);
  }
  return { text: out.join("\n"), images };
}

/** A user-readable message for a failed Claude Code call. */
export function explain(e: unknown): string {
  const m = (e as Error)?.message ?? String(e);
  if (/ENOENT|spawn/i.test(m)) return "Couldn't start Claude Code. Is it installed (`claude --version`)?";
  if (/login|log in|authenticat|oauth|credential|api key|401/i.test(m)) return "Claude Code isn't logged in on this machine: run `claude` and log in, then try again.";
  if (/rate|429|usage limit|hit your/i.test(m)) return "Claude usage limit reached. Try again later.";
  return m.length > 400 ? m.slice(0, 400) + "…" : m;
}
