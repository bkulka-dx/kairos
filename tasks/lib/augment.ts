// Context augmentation for benbot: which technique and hook runs at which strength.
// One table, read by the server resolver (lib/benbotContext.ts) and shown in the settings UI. Cheapest levels first:
// everything at "low" costs ~nothing, and each step up adds the techniques with the best value per token.
import { atLeast, type AugmentLevel } from "benbot";

export type Technique = {
  id: string;
  label: string;
  /** Lowest level it runs at. "never" = classified, not built yet. */
  min: AugmentLevel | "never";
  /** Where it's provided: client (captured in the browser), server (resolved per turn), hook (Agent SDK), ui (no tokens). */
  where: "client" | "server" | "hook" | "ui";
  /** Rough added cost per message when it applies. */
  cost: string;
};

export const TECHNIQUES: Technique[] = [
  // Always on: free (UI) or they save tokens.
  { id: "ask-menu", label: "Right-click → Ask benbot, with preset questions", min: "low", where: "ui", cost: "0" },
  { id: "askable", label: "Any element marked data-bb is askable", min: "low", where: "ui", cost: "0" },
  { id: "refs", label: "Client sends ids; server looks up fresh data", min: "low", where: "server", cost: "saves" },
  { id: "delta", label: "Unchanged context isn't re-sent in the same chat", min: "low", where: "server", cost: "saves" },
  { id: "budget", label: "Per-level budget; attached items first, the rest trimmed to labels", min: "low", where: "server", cost: "caps" },
  { id: "persist", label: "Resolved context saved on the message (history shows what was sent)", min: "low", where: "server", cost: "0" },
  { id: "selection", label: "Selected text / comment attached as quoted context", min: "low", where: "client", cost: "≤250 tok (low) … 2k (high)" },
  { id: "clicked", label: "Right-clicked item: one-line ref (low) → summary (medium) → full record (high)", min: "low", where: "server", cost: "20 → 150 → 1–3k tok" },
  { id: "claude-context", label: "Claude context on open and attached items: notes Claude saved, plus recent changes and why (from medium up)", min: "low", where: "server", cost: "≤150 tok (low) … 3k (extra high)" },
  // Medium (default): short summaries of what's on screen.
  { id: "page", label: "Visible tasks on the page (15 / 30 / 50 by level)", min: "medium", where: "server", cost: "300–1.5k tok" },
  { id: "time", label: "Local time, timezone and active filters", min: "medium", where: "client", cost: "~40 tok" },
  { id: "workspace", label: "Workspace index (projects, initiatives, accounts, tags) once per chat", min: "medium", where: "hook", cost: "200–800 tok, once" },
  // High: full records and what surrounds them.
  { id: "nearby", label: "Nearby items: parent, project/initiative, sibling tasks", min: "high", where: "server", cost: "300–1k tok" },
  { id: "notes", label: "Account and person notes (preview at high, full at extra high)", min: "high", where: "server", cost: "200–2k tok" },
  { id: "activity", label: "Recent activity (your last 5 / 10 edits)", min: "high", where: "client", cost: "~60 tok" },
  { id: "workload", label: "Workload: overdue and due-today counts, today's meetings", min: "high", where: "server", cost: "~80 tok" },
  // Extra high: search and the long tail.
  { id: "related", label: "Related tasks found by keyword search on your message", min: "xhigh", where: "server", cost: "≤1k tok" },
  { id: "tickets", label: "Linked tickets in full (summary, context, notes)", min: "xhigh", where: "server", cost: "≤3k tok" },
  // Classified, not built.
  { id: "screenshot", label: "Screenshot of the clicked region", min: "never", where: "client", cost: "~1.5k tok/image" },
  { id: "memory", label: "Summaries of past chats about the same account/person", min: "never", where: "server", cost: "≤1k tok" },
  { id: "live-tickets", label: "Live Jira/CE status for linked tickets", min: "never", where: "server", cost: "≤1k tok + latency" },
];

export type HookUse = { hook: string; min: AugmentLevel | "never"; use: string };

export const HOOKS: HookUse[] = [
  { hook: "PostToolUseFailure", min: "low", use: "One-line recovery hint so a failed call isn't retried with guesses (saves turns)" },
  { hook: "PostCompact", min: "low", use: "Forget what context was sent, so it's re-sent after the summary drops it" },
  { hook: "SessionStart", min: "medium", use: "Workspace index once per chat (kept out of the system prompt so the cache holds)" },
  { hook: "PostToolUse (write echo)", min: "never", use: "Skipped: the tasks tools already return the updated record" },
  { hook: "Stop (self-check)", min: "never", use: "Would cost an extra model round per turn; revisit if answers skip show_tasks" },
  { hook: "PreToolUse (input defaults)", min: "never", use: "Not needed yet: tools resolve names and return helpful errors" },
];

/** Is technique `id` on at `level`? */
export const on = (id: string, level: AugmentLevel) => {
  const t = TECHNIQUES.find((x) => x.id === id);
  return !!t && t.min !== "never" && atLeast(level, t.min);
};
