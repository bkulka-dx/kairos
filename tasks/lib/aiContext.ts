// Which AI run (a sync job, a benbot turn) the current code is working for, so the store can stamp new tasks with their
// origin and record what each run did to tasks (lib/aiUsage.ts diffTasks). Server only; no dependencies, so
// lib/serverStore.ts can use it. Kept on globalThis because Next bundles modules once per route.
import { AsyncLocalStorage } from "node:async_hooks";
import type { TaskTouch } from "benbot/server";
import type { TaskOrigin } from "./model";

/** `op`: the MCP write tool being run, and why (its `why` argument); the store logs its changes in Claude's context (lib/entityContext.ts). */
export type AiContext = { run?: string; origin?: TaskOrigin; feature?: string; model?: string; op?: { tool: string; why?: string } };

const G = globalThis as unknown as { __aiAls?: AsyncLocalStorage<AiContext>; __aiTouches?: Map<string, TaskTouch[]> };
const als = (G.__aiAls ??= new AsyncLocalStorage<AiContext>());
const touches: Map<string, TaskTouch[]> = (G.__aiTouches ??= new Map());

export const currentAi = (): AiContext | undefined => als.getStore();
export const withAi = <T,>(ctx: AiContext, fn: () => T): T => als.run(ctx, fn);

export function noteTouches(run: string, t: TaskTouch[]) {
  if (!t.length) return;
  const cur = touches.get(run) ?? [];
  cur.push(...t);
  touches.set(run, cur.slice(-500)); // a runaway run can't grow this without bound
}

/** The run's task changes so far, de-duplicated (same task + action once), and forget them. */
export function takeTouches(run: string): TaskTouch[] {
  const t = touches.get(run) ?? [];
  touches.delete(run);
  const seen = new Set<string>();
  return t.filter((x) => { const k = x.id + ":" + x.action; if (seen.has(k)) return false; seen.add(k); return true; });
}

export const ORIGIN_IDS: TaskOrigin[] = ["manual", "claude", "benbot", "mcp", "daily-sync", "ce-import", "ghost-gmail", "ghost-notes", "ghost-dx", "gcal", "rule"];
export const isOrigin = (x: unknown): x is TaskOrigin => typeof x === "string" && (ORIGIN_IDS as string[]).includes(x);
