"use client";
// Shared right-click menus for tasks, so every surface that shows a task (list rows, calendar chips,
// subtasks, Today focus, benbot cards) offers the same actions.
import { createContext, useContext, type MouseEvent, type ReactNode } from "react";
import {
  Calendar, CalendarCheck, CalendarClock, CalendarOff, CalendarPlus, Circle, CircleCheck, CircleDashed, Copy, Flag, FolderClosed, Gauge,
  Link2, ListPlus, PanelRightOpen, Trash2,
} from "lucide-react";
import { copy, useContextMenu, type MenuItem } from "./interact";
import { askItems, ctxItem, useAsk, type Ask } from "./ask";
import { dialog } from "./Feedback";
import { LOE, LOE_SIZES, addDays, type State, type Task } from "@/lib/model";

export type TaskActions = {
  S: State;
  open: (id: string) => void;
  patch: (id: string, p: Partial<Task>) => void;
  remove: (id: string) => void;
  /** Past meeting that never happened: delete it and keep the calendar sync from re-creating it. */
  cancelMeeting?: (id: string) => void;
  addSubtask: (parent: Task, text: string) => void;
  /** Tasks Claude is filing right now ("filing"), or just finished ("filed", for the reveal). */
  filing?: Record<string, "filing" | "filed">;
};
const Ctx = createContext<TaskActions | null>(null);
export const TaskActionsProvider = Ctx.Provider;

export const taskLink = (id: string) => `${location.origin}${location.pathname}#${new URLSearchParams({ v: "all", t: id })}`;
const flag = (p: number) => <Flag size={14} fill={p < 4 ? "currentColor" : "none"} style={{ color: `var(--p${p})` }} />;

export function taskItems(t: Task, a: TaskActions, ask: Ask | null = null): MenuItem[] {
  const today = addDays(0), tomorrow = addDays(1), week = addDays(7);
  const kids = a.S.tasks.filter((x) => x.parentId === t.id).length;
  const due = (label: string, d: string | null, icon: ReactNode): MenuItem =>
    ({ label, icon, checked: t.due === d ? true : undefined, onSelect: () => a.patch(t.id, { due: d }) });
  return [
    { heading: t.title.length > 48 ? t.title.slice(0, 47) + "…" : t.title },
    { label: "Open", icon: <PanelRightOpen size={14} />, kbd: "↵", onSelect: () => a.open(t.id) },
    t.done
      ? { label: "Mark incomplete", icon: <Circle size={14} />, onSelect: () => a.patch(t.id, { done: false }) }
      : { label: "Complete", icon: <CircleCheck size={14} />, onSelect: () => a.patch(t.id, { done: true }) },
    ...askItems(ask, ctxItem.task(t)),
    "sep",
    {
      label: "Priority", icon: flag(t.pri),
      items: [1, 2, 3, 4].map((p) => ({ label: `P${p}${p === 1 ? " · urgent" : p === 4 ? " · none" : ""}`, icon: flag(p), checked: t.pri === p ? true : undefined, onSelect: () => a.patch(t.id, { pri: p }) })),
    },
    // Effort (LOE) for to-dos; meetings use their calendar time.
    ...(!t.meeting ? [{
      label: t.loe ? `Effort · ${LOE[t.loe].label}` : "Effort", icon: <Gauge size={14} />,
      // A task with sized subtasks takes its size from them (lib/capacity.ts withRollup).
      items: a.S.tasks.some((k) => k.parentId === t.id && k.loe) ? [{ label: "Rolled up from its subtasks: size them instead", disabled: true, onSelect: () => {} }] : [
        ...LOE_SIZES.map((l) => ({ label: `${LOE[l].label} · ${LOE[l].range}`, checked: t.loe === l ? true : undefined, onSelect: () => a.patch(t.id, { loe: l }) })),
        "sep" as const,
        { label: "Not sized", icon: <CircleDashed size={14} />, disabled: !t.loe, onSelect: () => a.patch(t.id, { loe: undefined }) },
      ],
    } satisfies MenuItem] : []),
    {
      label: "Due date", icon: <Calendar size={14} />,
      items: [
        due("Today", today, <CalendarCheck size={14} />), due("Tomorrow", tomorrow, <CalendarPlus size={14} />),
        due("Next week", week, <CalendarClock size={14} />),
        // Top-level tasks always have a due date (see withDue); only subtasks can be undated.
        ...(t.parentId ? ["sep" as const, { label: "No date", icon: <CalendarOff size={14} />, disabled: !t.due, onSelect: () => a.patch(t.id, { due: null }) }] : []),
      ],
    },
    ...(!t.parentId ? [{
      label: "Move to project", icon: <FolderClosed size={14} />,
      items: [
        { label: "No project", checked: !t.projId ? true : undefined, onSelect: () => a.patch(t.id, { projId: null, initId: null }) },
        ...(a.S.projects.length ? ["sep" as const] : []),
        ...a.S.projects.map((p) => ({
          label: p.name, icon: <span className="dot" style={{ background: p.color }} />, checked: t.projId === p.id ? true : undefined,
          onSelect: () => a.patch(t.id, { projId: p.id, initId: t.projId === p.id ? t.initId : null }),
        })),
      ],
    } satisfies MenuItem] : []),
    {
      label: "Add subtask…", icon: <ListPlus size={14} />,
      onSelect: async () => { const text = await dialog.prompt("New subtask", { body: t.title, placeholder: "Subtask — supports tomorrow, p1…", okLabel: "Add" }); if (text) a.addSubtask(t, text); },
    },
    "sep",
    { label: "Copy title", icon: <Copy size={14} />, onSelect: () => copy(t.title) },
    { label: "Copy link", icon: <Link2 size={14} />, onSelect: () => copy(taskLink(t.id)) },
    "sep",
    {
      label: kids ? `Delete with ${kids} subtask${kids > 1 ? "s" : ""}` : "Delete", icon: <Trash2 size={14} />, danger: true,
      // Deleting is undoable (App toasts an Undo), so only ask when subtasks go with it.
      onSelect: async () => {
        if (!kids || await dialog.confirm(`Delete “${t.title}”?`, { body: `Its ${kids} subtask${kids > 1 ? "s are" : " is"} deleted too.`, okLabel: "Delete", danger: true })) a.remove(t.id);
      },
    },
  ];
}

export const useFilingState = (id: string) => useContext(Ctx)?.filing?.[id];
export const useTaskActions = () => useContext(Ctx);

/** `onContextMenu={(e) => taskMenu(e, task)}`. No-ops outside the provider (keeps components reusable). */
export function useTaskMenu() {
  const a = useContext(Ctx);
  const open = useContextMenu();
  const ask = useAsk();
  return (e: MouseEvent, t: Task, extra: MenuItem[] = []) => { if (a) open(e, [...taskItems(t, a, ask), ...(extra.length ? ["sep" as const, ...extra] : [])]); };
}
