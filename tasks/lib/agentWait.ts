// Helpers for headless Claude sessions that need MCP servers (server only).
//
// claude.ai connectors connect in the background after a session starts. A prompt sent straight away can reach the model
// before they're up, so it sees no Slack/Calendar tools and fails (or, worse, answers without reading anything).
// Hold the prompt with heldPrompt(), wait with waitForServers(), then release.
import type { Query, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

/** A one-message prompt that isn't sent until `release()` is called. */
export function heldPrompt(text: string) {
  let release!: () => void;
  const ready = new Promise<void>((r) => (release = r));
  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    await ready;
    yield { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null };
  }
  return { prompt: prompt(), release };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Wait until every server matching `need` is connected. Servers matching `want` get a short grace period too, but aren't required.
 * Returns "" when ready, or why not (a needed server failed, needs auth, or didn't connect in time).
 */
export async function waitForServers(q: Query, need: RegExp[], want: RegExp[] = [], ms = 60_000): Promise<string> {
  const start = Date.now();
  let needReadyAt = 0;
  while (Date.now() - start < ms) {
    const st = await q.mcpServerStatus();
    const find = (re: RegExp) => st.find((x) => re.test(x.name));
    for (const re of need) {
      const s = find(re);
      if (s && s.status !== "pending" && s.status !== "connected") return `The ${s.name} connector is ${s.status}.`;
    }
    if (need.every((re) => find(re)?.status === "connected")) {
      needReadyAt ||= Date.now();
      const settled = want.every((re) => { const s = find(re); return s && s.status !== "pending"; });
      if (settled || Date.now() - needReadyAt > 15_000) return "";
    }
    await sleep(1000);
  }
  return `${need.map((re) => re.source).join(", ")} didn't connect within ${Math.round(ms / 1000)} seconds.`;
}
