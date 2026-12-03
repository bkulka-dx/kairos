// Running a headless, tool-restricted Claude session through this machine's Claude Code login (server only).
import { query, type CanUseTool, type HookCallback, type Query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

/** A one-message prompt that isn't sent until `release()` is called (claude.ai connectors connect in the background). */
function heldPrompt(text: string) {
  let release!: () => void;
  const ready = new Promise<void>((r) => (release = r));
  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    await ready;
    yield { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null };
  }
  return { prompt: prompt(), release };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait until every server matching `need` is connected. Returns "" when ready, or why not. */
async function waitForServers(q: Query, need: RegExp[], ms = 60_000): Promise<string> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const st = await q.mcpServerStatus();
    for (const re of need) {
      const s = st.find((x) => re.test(x.name));
      if (s && s.status !== "pending" && s.status !== "connected") return `The ${s.name} connector is ${s.status}.`;
    }
    if (need.every((re) => st.find((x) => re.test(x.name))?.status === "connected")) return "";
    await sleep(1000);
  }
  return `${need.map((re) => re.source).join(", ")} didn't connect within ${Math.round(ms / 1000)} seconds.`;
}

/** Readable error text for the usual Claude Code failures. */
export function explain(e: unknown): string {
  const m = (e as Error)?.message ?? String(e);
  if (/ENOENT|spawn/i.test(m)) return "Couldn't start Claude Code. Is it installed (`claude --version`)?";
  if (/login|log in|authenticat|oauth|credential|api key|401/i.test(m)) return "Claude Code isn't logged in on this machine: run `claude` and log in, then try again.";
  if (/rate|429|usage limit|hit your/i.test(m)) return "Claude usage limit reached. Try again later.";
  return m.length > 400 ? m.slice(0, 400) + "…" : m;
}

export type Agent<T> = {
  app: string; // client app id, e.g. "notes-mirror/0.1"
  model: string; system: string; prompt: string; maxTurns: number;
  schema: z.ZodType<T>;
  /** Connectors that must connect before the prompt is sent (regexes against server names). */
  need: RegExp[];
  /** Decide each tool call: "" allows it, anything else is the reason it's refused. */
  check: (tool: string, input: Record<string, unknown>) => string;
  /** Sees every successful tool result (to capture what the tools really returned). */
  onResult?: (tool: string, input: unknown, output: unknown) => void;
  /** What to say when a needed connector didn't connect. */
  connectHint: string;
};

/** Run one structured-output session with claude.ai connectors only. Throws with a readable message. */
export async function runAgent<T>(a: Agent<T>): Promise<{ answer: T; costUsd?: number; turns?: number }> {
  const capture: HookCallback = async (h) => {
    if (h.hook_event_name === "PostToolUse") a.onResult?.(h.tool_name, h.tool_input, h.tool_response);
    return {};
  };
  // Checked twice: in a PreToolUse hook (runs even when the user's own settings would auto-allow a call) and in canUseTool.
  // ToolSearch (loading deferred tools) and StructuredOutput (how the answer is returned) are always allowed.
  const always = (name: string) => name === "ToolSearch" || name === "StructuredOutput";
  const guard: HookCallback = async (h) => {
    if (h.hook_event_name !== "PreToolUse") return {};
    const why = always(h.tool_name) ? "" : a.check(h.tool_name, (h.tool_input ?? {}) as Record<string, unknown>);
    return why ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } } : {};
  };
  const canUseTool: CanUseTool = async (name, input) => {
    const why = always(name) ? "" : a.check(name, input);
    return why ? { behavior: "deny", message: why } : { behavior: "allow", updatedInput: input };
  };

  const env: Record<string, string | undefined> = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: a.app };
  delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN; // claude.ai connectors need the Claude Code login

  const held = heldPrompt(a.prompt);
  let connectErr = "";
  const q = query({
    prompt: held.prompt,
    options: {
      model: a.model, systemPrompt: a.system, effort: "medium", maxTurns: a.maxTurns, persistSession: false,
      tools: ["ToolSearch"], settingSources: [], strictMcpConfig: false, mcpServers: {}, // claude.ai connectors only
      canUseTool, permissionMode: "default", env,
      hooks: { PreToolUse: [{ hooks: [guard] }], PostToolUse: [{ hooks: [capture] }] },
      outputFormat: { type: "json_schema", schema: z.toJSONSchema(a.schema, { target: "draft-7" }) as Record<string, unknown> },
    },
  });
  waitForServers(q, a.need).catch(explain).then((err) => { if (err) { connectErr = err; q.close(); } }).finally(held.release);

  try {
    for await (const m of q) {
      if (m.type !== "result") continue;
      if (m.subtype !== "success") throw new Error(m.errors?.join("; ") || `Claude stopped (${m.subtype})`);
      if (m.is_error) throw new Error(m.result || "Claude returned an error");
      let raw: unknown = m.structured_output;
      if (raw === undefined) try { raw = JSON.parse(m.result); } catch {}
      const parsed = a.schema.safeParse(raw);
      if (!parsed.success) {
        const why = parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "(answer)"}: ${i.message}`).join("; ");
        throw new Error(`Claude returned an unexpected answer (${why})${raw === undefined && m.result ? `: “${m.result.slice(0, 300)}”` : ""}`);
      }
      return { answer: parsed.data, costUsd: m.total_cost_usd, turns: m.num_turns };
    }
  } catch (e) { if (!connectErr) throw new Error(explain(e)); }
  throw new Error(connectErr ? `${connectErr} ${a.connectHint}` : "Claude ended without an answer");
}

/** Walk a tool result (MCP content, JSON strings, nested objects) and call `visit` on every object. */
export function walk(r: unknown, visit: (o: Record<string, unknown>, parent?: Record<string, unknown>) => void, depth = 0, parent?: Record<string, unknown>) {
  if (depth > 9 || r == null) return;
  if (typeof r === "string") { if (/^\s*[[{]/.test(r)) try { walk(JSON.parse(r), visit, depth + 1, parent); } catch {} return; }
  if (Array.isArray(r)) { for (const x of r) walk(x, visit, depth + 1, parent); return; }
  if (typeof r !== "object") return;
  const o = r as Record<string, unknown>;
  visit(o, parent);
  for (const v of Object.values(o)) if (v && (typeof v === "object" || typeof v === "string")) walk(v, visit, depth + 1, o);
}
