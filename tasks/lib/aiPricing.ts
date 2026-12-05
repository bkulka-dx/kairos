// Model prices for the AI usage tab: USD per million tokens. The one place to update when prices change.
// Cache writes: 5-minute entries at 1.25× input, 1-hour entries at 2× input. Claude Code mostly writes 1-hour entries and
// reports them separately (cache_write_1h_tokens); writes it doesn't split are priced at the 5-minute rate.
// Source: Anthropic list prices (first-party API), checked 2026-12-03.
import type { Tokens } from "benbot/server";

export type Price = { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h: number };

export const PRICES: Record<string, Price> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10, cacheWrite1h: 16 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, cacheWrite1h: 0.2 },
};

/** The price row for a model id, also matching dated or suffixed ids ("claude-sonnet-5-5[1m]"). */
export function priceOf(model: string): Price | undefined {
  if (PRICES[model]) return PRICES[model];
  const key = Object.keys(PRICES).find((k) => model.startsWith(k));
  return key ? PRICES[key] : undefined;
}

/** Tokens × price. Unknown models cost 0 here (the record keeps the SDK's own figure in sdk_cost_usd). */
export function costOf(model: string, t: Tokens): number {
  const p = priceOf(model);
  if (!p) return 0;
  const w1h = Math.min(t.cache_write_1h_tokens ?? 0, t.cache_write_tokens);
  return (t.input_tokens * p.input + t.output_tokens * p.output + t.cache_read_tokens * p.cacheRead
    + (t.cache_write_tokens - w1h) * p.cacheWrite + w1h * p.cacheWrite1h) / 1_000_000;
}
