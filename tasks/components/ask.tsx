"use client";
// Right-click → Ask benbot (in a new chat): one submenu shape for every surface, and builders for the context items it attaches.
// Items carry a `ref` only; the server resolves it at the chosen augmentation strength (lib/benbotContext.ts).
import { createContext, useContext, type ReactNode } from "react";
import { MessageSquareText, SearchCheck } from "lucide-react";
import { BenbotIcon, type ContextItem } from "benbot/react";
import type { MenuItem } from "./interact";
import type { Account, Analysis, Person, Project, Suggestion, Task } from "@/lib/model";
import { docLabel, displayTitle, type Doc } from "@/lib/docs";

/** With a prompt: send it now with the item attached. Without: attach the item and focus the composer. `fresh`: in a new chat. */
export type Ask = (item: ContextItem, prompt?: string, opts?: { fresh?: boolean; skill?: string }) => void;
const Ctx = createContext<Ask | null>(null);
export const AskProvider = Ctx.Provider;
export const useAsk = () => useContext(Ctx);

const PRESETS: Record<string, string[]> = {
  task: ["Summarize this task", "Break this into subtasks", "Draft a follow-up note", "What's blocking this?", "When should I do this?"],
  project: ["Summarize where this stands", "What's overdue or at risk?", "Plan the next steps"],
  initiative: ["Summarize where this stands", "What's overdue or at risk?", "Plan the next steps"],
  account: ["Brief me on this account", "What needs my attention here?", "Draft a check-in message"],
  person: ["Brief me on this person", "What do I owe them?", "Draft a message to them"],
  doc: ["Summarize this doc", "What are the action items?", "What does this mean for its linked tasks?", "Draft a follow-up from this", "What's missing or unclear?"],
  tag: ["Summarize these tasks", "Which of these matter most?"],
  day: ["Plan this day", "Is this day overloaded?"],
  view: ["What's on this page?", "What should I focus on here?"],
  selection: ["Explain this", "Turn this into tasks", "Draft a reply to this"],
  comment: ["Turn this into tasks", "Draft a reply to this"],
  element: ["Explain this"],
};

// Actions that run a skill (tasks/.claude/skills, allowed in lib/benbot.ts BOT_SKILLS) on the item, in a new chat.
const SKILL_ACTIONS: Record<string, { label: string; prompt: string; skill: string; icon: ReactNode }[]> = {
  task: [{ label: "Investigate task", prompt: "Investigate this task", skill: "investigate-ticket", icon: <SearchCheck size={14} /> }],
};

export function askItems(ask: Ask | null, item: ContextItem): MenuItem[] {
  if (!ask) return [];
  const presets = PRESETS[item.ref?.type ?? ""] ?? [];
  const actions = SKILL_ACTIONS[item.ref?.type ?? ""] ?? [];
  return [{
    label: "Ask benbot", icon: <BenbotIcon size={14} />,
    items: [
      { label: "Ask about this…", icon: <MessageSquareText size={14} />, onSelect: () => ask(item, undefined, { fresh: true }) },
      ...actions.map((x) => ({ label: x.label, icon: x.icon, onSelect: () => ask(item, x.prompt, { fresh: true, skill: x.skill }) })),
      ...(presets.length ? ["sep" as const, ...presets.map((p) => ({ label: p, onSelect: () => ask(item, p, { fresh: true }) }))] : []),
    ],
  }];
}

const short = (s: string, n = 48) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
export const ctxItem = {
  task: (t: Task): ContextItem => ({ id: "task:" + t.id, kind: "Task", label: t.title, ref: { type: "task", id: t.id } }),
  project: (p: Project): ContextItem => ({ id: "project:" + p.id, kind: "Project", label: p.name, ref: { type: "project", id: p.id } }),
  initiative: (p: Project, initId: string): ContextItem => ({
    id: "initiative:" + initId, kind: "Initiative", label: `${p.name} › ${p.initiatives.find((i) => i.id === initId)?.name ?? ""}`, ref: { type: "initiative", id: initId },
  }),
  account: (a: Account): ContextItem => ({ id: "account:" + a.id, kind: "Account", label: a.name, ref: { type: "account", id: a.id } }),
  person: (p: Person): ContextItem => ({ id: "person:" + p.id, kind: "Person", label: p.name, ref: { type: "person", id: p.id } }),
  doc: (d: Doc): ContextItem => ({ id: "doc:" + d.id, kind: docLabel(d), label: displayTitle(d), ref: { type: "doc", id: d.id } }),
  tag: (g: string): ContextItem => ({ id: "tag:" + g, kind: "Tag", label: "#" + g, ref: { type: "tag", id: g } }),
  /** A saved analysis (save_analysis), to ask follow-ups about: resolved in full with the task or ticket it's on. */
  analysis: (a: Analysis): ContextItem => ({ id: "analysis:" + a.id, kind: "Analysis", label: short(a.title), ref: { type: "analysis", id: a.id } }),
  suggestion: (g: Suggestion): ContextItem => ({ id: "suggestion:" + g.id, kind: "Ghost task", label: g.title, ref: { type: "suggestion", id: g.id } }),
  day: (d: string, label: string): ContextItem => ({ id: "day:" + d, kind: "Day", label, ref: { type: "day", id: d } }),
  text: (type: "selection" | "comment" | "element", text: string, from?: string): ContextItem => ({
    id: `${type}:${hash(text)}`, kind: type === "selection" ? "Selection" : type === "comment" ? "Comment" : "Element",
    label: `“${short(text.replace(/\s+/g, " ").trim(), 40)}”`, ref: { type, text, ...(from && { id: from }) },
  }),
};

function hash(s: string) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }

/**
 * `data-bb` on any element makes it askable from the generic right-click menu. Either JSON
 * (`{"type":"account","id":"…","kind":"Account","label":"Acme"}`) or plain text (asked about as-is).
 */
export function fromDataBb(el: Element): ContextItem | null {
  const raw = el.getAttribute("data-bb");
  if (raw === null) return null;
  try {
    const j = JSON.parse(raw) as { type?: string; id?: string; kind?: string; label?: string };
    if (j && typeof j === "object" && j.type) return { id: `${j.type}:${j.id ?? hash(raw)}`, kind: j.kind ?? j.type, label: j.label ?? j.type, ref: { type: j.type, id: j.id } };
  } catch { /* plain text */ }
  const text = raw || (el as HTMLElement).innerText || "";
  return text.trim() ? ctxItem.text("element", text.slice(0, 8000)) : null;
}
