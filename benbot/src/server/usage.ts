// AI usage instrumentation: the one place every Agent SDK query and direct API call reports its token usage.
// The host app registers a sink (setUsageSink) that prices and stores the events; benbot, the app's syncs and sibling
// packages wrap their queries with trackQuery (or call recordUsage for a direct Messages API call).
// Token counts come from the SDK's result message (`modelUsage`, falling back to `usage`), never estimated.
import type { SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";

export type TaskAction = "created" | "updated" | "completed" | "deleted" | "rescheduled" | "sized";
export type TaskTouch = { id: string; action: TaskAction };

export type Tokens = {
  input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number;
  /** The part of cache_write_tokens written with a 1-hour lifetime (priced higher), when the SDK reports it. */
  cache_write_1h_tokens?: number;
};

/** One code change benbot applied or was refused (feature "benbot-code", kind "code_change"). */
export type CodeChange = {
  tool: string; files: string[]; added: number; removed: number;
  approval: "approved" | "rejected" | "reverted" | "snapshot"; note?: string;
};

/** What a caller reports. The sink adds id, cost and the tasks the run touched. */
export type UsageEvent = Tokens & {
  ts: number;
  feature: string;
  model: string;
  duration_ms: number;
  ok: boolean;
  error?: string;
  session_id?: string;
  /** Groups everything one job or chat turn did (several calls, task changes). */
  run?: string;
  kind?: "call" | "code_change";
  /** Per-model tokens when a call used more than one model (Claude Code can use a small model on the side). */
  by_model?: Record<string, Tokens>;
  /** What the SDK itself priced the call at, kept as a cross-check for the app's own price table. */
  sdk_cost_usd?: number;
  tasks_touched?: TaskTouch[];
  code?: CodeChange;
  /** API calls this record stands for (default 1). Imported Claude Code sessions are one record per session-day. */
  calls?: number;
  /** Where the call came from, when not the app itself (e.g. "claude-vscode", "cli" for Claude Code sessions). */
  client?: string;
};

export type UsageSink = (e: UsageEvent) => void;

// Next bundles this module once per route, so the sink lives on globalThis.
const G = globalThis as unknown as { __benbotUsageSink?: UsageSink };

/** Register where usage events go (the host app's usage log). */
export function setUsageSink(sink: UsageSink) { G.__benbotUsageSink = sink; }

/** Report one event (a direct API call, or a code change). Never throws. */
export function recordUsage(e: UsageEvent) {
  try { G.__benbotUsageSink?.(e); } catch (err) { console.error("[usage] sink failed", err); }
}

const ZERO: Tokens = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 };
const add = (a: Tokens, b: Tokens): Tokens => ({
  input_tokens: a.input_tokens + b.input_tokens, output_tokens: a.output_tokens + b.output_tokens,
  cache_read_tokens: a.cache_read_tokens + b.cache_read_tokens, cache_write_tokens: a.cache_write_tokens + b.cache_write_tokens,
  ...((a.cache_write_1h_tokens || b.cache_write_1h_tokens) && { cache_write_1h_tokens: (a.cache_write_1h_tokens ?? 0) + (b.cache_write_1h_tokens ?? 0) }),
});

/** Tokens from an SDK result message: per model from modelUsage, or the turn's usage when modelUsage is empty. */
export function tokensOf(m: SDKResultMessage, fallbackModel: string): { total: Tokens; byModel: Record<string, Tokens>; main: string } {
  const byModel: Record<string, Tokens> = {};
  for (const [model, u] of Object.entries(m.modelUsage ?? {})) {
    byModel[model] = {
      input_tokens: u.inputTokens ?? 0, output_tokens: u.outputTokens ?? 0,
      cache_read_tokens: u.cacheReadInputTokens ?? 0, cache_write_tokens: u.cacheCreationInputTokens ?? 0,
      ...(u.cacheCreationEphemeral1hInputTokens && { cache_write_1h_tokens: u.cacheCreationEphemeral1hInputTokens }),
    };
  }
  if (!Object.keys(byModel).length && m.usage) {
    byModel[fallbackModel] = {
      input_tokens: m.usage.input_tokens ?? 0, output_tokens: m.usage.output_tokens ?? 0,
      cache_read_tokens: m.usage.cache_read_input_tokens ?? 0, cache_write_tokens: m.usage.cache_creation_input_tokens ?? 0,
    };
  }
  const total = Object.values(byModel).reduce(add, ZERO);
  // The call's model: the one asked for if it ran, else whichever wrote the most.
  const main = byModel[fallbackModel] ? fallbackModel
    : Object.entries(byModel).sort((a, b) => b[1].output_tokens - a[1].output_tokens)[0]?.[0] ?? fallbackModel;
  return { total, byModel, main };
}

export type TrackOptions = { model?: string; run?: string; kind?: UsageEvent["kind"] };

/**
 * Report a query's usage when it finishes (its result message), fails, or is closed early. Returns the same query, so the
 * caller keeps using it (mcpServerStatus, close…). Reports exactly once per query.
 */
export function trackQuery<Q extends AsyncIterable<SDKMessage>>(feature: string, q: Q, o: TrackOptions = {}): Q {
  const started = Date.now();
  let done = false, session: string | undefined;
  const report = (m?: SDKResultMessage, err?: unknown) => {
    if (done) return;
    done = true;
    const model = o.model ?? "unknown";
    const t = m ? tokensOf(m, model) : { total: ZERO, byModel: {}, main: model };
    const failed = !m || m.subtype !== "success" || m.is_error;
    const why = err ? (err as Error)?.message ?? String(err)
      : !m ? "Ended without a result"
      : m.subtype !== "success" ? (m.errors?.join("; ") || m.subtype)
      : m.is_error ? (m.result || "Claude returned an error").slice(0, 300) : undefined;
    recordUsage({
      ts: started, feature, model: t.main, ...t.total, duration_ms: m?.duration_ms ?? Date.now() - started,
      ok: !failed, ...(why && { error: why.slice(0, 500) }), session_id: m?.session_id ?? session,
      ...(o.run && { run: o.run }), ...(o.kind && { kind: o.kind }),
      ...(Object.keys(t.byModel).length > 1 && { by_model: t.byModel }),
      ...(m?.total_cost_usd !== undefined && { sdk_cost_usd: m.total_cost_usd }),
    });
  };
  const orig = q[Symbol.asyncIterator].bind(q);
  // The SDK's Query is its own iterator; intercept the iterator `for await` gets.
  (q as { [Symbol.asyncIterator]: () => AsyncIterator<SDKMessage> })[Symbol.asyncIterator] = () => {
    const it = orig();
    const wrapped: AsyncIterator<SDKMessage> & AsyncIterable<SDKMessage> = {
      async next() {
        try {
          const r = await it.next();
          if (r.done) report();
          else if (r.value.type === "system" && r.value.subtype === "init") session = r.value.session_id;
          else if (r.value.type === "result") report(r.value);
          return r;
        } catch (e) { report(undefined, e); throw e; }
      },
      async return(v?: unknown) { report(undefined, new Error("Closed before a result")); return it.return ? it.return(v as never) : { done: true, value: v as never }; },
      async throw(e?: unknown) { report(undefined, e); if (it.throw) return it.throw(e); throw e; },
      [Symbol.asyncIterator]() { return wrapped; },
    };
    return wrapped;
  };
  return q;
}
