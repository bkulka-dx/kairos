// Context augmentation levels: shared by the server (budgets, hook gating) and the client (settings UI).
import type { AugmentLevel } from "./protocol";

export const AUGMENT_LEVELS: { id: AugmentLevel; label: string; hint: string }[] = [
  { id: "low", label: "Low", hint: "Labels and ids only; benbot looks things up with tools when it needs to" },
  { id: "medium", label: "Medium", hint: "Short summaries of what you're looking at, plus time and filters" },
  { id: "high", label: "High", hint: "Full records, nearby items, recent activity and notes" },
  { id: "xhigh", label: "Extra High", hint: "Everything in High, plus related tasks found by search and full linked tickets" },
];

const ORDER: AugmentLevel[] = ["low", "medium", "high", "xhigh"];
export const DEFAULT_AUGMENT: AugmentLevel = "medium";
export const isAugmentLevel = (v: unknown): v is AugmentLevel => ORDER.includes(v as AugmentLevel);
/** True when `level` is at or above `min`. */
export const atLeast = (level: AugmentLevel, min: AugmentLevel) => ORDER.indexOf(level) >= ORDER.indexOf(min);
/** Pick a value per level: `tier(level, { low: 0, high: 30 })` falls back to the nearest lower level that's set. */
export function tier<T>(level: AugmentLevel, values: Partial<Record<AugmentLevel, T>>, fallback: T): T {
  for (let i = ORDER.indexOf(level); i >= 0; i--) { const v = values[ORDER[i]]; if (v !== undefined) return v; }
  return fallback;
}

/** Character budget for the whole <app_context> block per message (~4 chars per token). */
export const AUGMENT_BUDGET: Record<AugmentLevel, number> = { low: 2_000, medium: 8_000, high: 24_000, xhigh: 60_000 };
