"use client";
// Task search, reusable anywhere a task needs choosing:
//   <TaskSearch S tasks onPick />  — a search box over tasks with a keyboard-navigable result list.
//   pickTask(S, opts)              — the same in a modal; resolves to the chosen task, or null if cancelled.
// <TaskPickerHost /> (mounted once in App, next to <Feedback />) renders the modal.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ChevronRight, CornerDownRight, Search } from "lucide-react";
import { dateLabel, taskRef, type State, type Task } from "@/lib/model";
import { searchTasks } from "@/lib/taskSearch";

type SearchProps = {
  S: State;
  /** Candidates, in the order to show them before anything is typed. */
  tasks: Task[];
  onPick: (t: Task) => void;
  onCancel?: () => void;
  placeholder?: string;
  autoFocus?: boolean;
  /** Extra text on a row, e.g. "current parent". */
  note?: (t: Task) => string | undefined;
};

export function TaskSearch({ S, tasks, onPick, onCancel, placeholder = "Search tasks by title, project or T-42…", autoFocus = true, note }: SearchProps) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => searchTasks(S, tasks, q), [S, tasks, q]);
  useEffect(() => setActive(0), [q]);
  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active]);

  const key = (e: ReactKeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(shown.length - 1, i + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); if (shown[active]) onPick(shown[active]); }
    else if (e.key === "Escape" && onCancel) { e.preventDefault(); e.stopPropagation(); onCancel(); }
  };

  return (
    <div className="tsearch">
      <label className="tsearch-box">
        <Search size={15} />
        <input autoFocus={autoFocus} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={key} placeholder={placeholder}
          role="combobox" aria-expanded aria-controls="tsearch-list" aria-activedescendant={shown[active] ? `tsearch-${shown[active].id}` : undefined} autoComplete="off" />
      </label>
      <div className="tsearch-list" id="tsearch-list" role="listbox" ref={list}>
        {!shown.length && <div className="tsearch-empty">{q.trim() ? "No tasks match" : "No tasks to choose from"}</div>}
        {shown.map((t, i) => {
          const proj = S.projects.find((p) => p.id === t.projId);
          const init = proj?.initiatives.find((x) => x.id === t.initId);
          const parent = t.parentId ? S.tasks.find((x) => x.id === t.parentId) : undefined;
          const extra = note?.(t);
          return (
            <div key={t.id} id={`tsearch-${t.id}`} data-i={i} role="option" aria-selected={i === active}
              className={`tsearch-row ${i === active ? "is-active" : ""} ${t.done ? "is-done" : ""}`}
              onMouseMove={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(t)}>
              <span className={`tsearch-pri pri-${t.pri}`} aria-hidden />
              <span className="tsearch-main">
                <span className="tsearch-title">{t.title}</span>
                <span className="tsearch-meta">
                  {t.num && <span className="task-ref">{taskRef(t)}</span>}
                  {proj && <span style={{ "--dc": proj.color } as CSSProperties} className="tsearch-proj"><span className="dot" style={{ background: proj.color }} />{proj.name}{init && <><ChevronRight size={11} />{init.name}</>}</span>}
                  {parent && <span><CornerDownRight size={11} />{parent.title}</span>}
                  {t.due && <span>{dateLabel(t.due)}</span>}
                  {extra && <span className="tsearch-note">{extra}</span>}
                </span>
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---- modal ----
type PickOpts = Omit<SearchProps, "S" | "onPick" | "onCancel" | "autoFocus"> & { title: string; body?: string };
type Req = PickOpts & { id: number; S: State; resolve: (t: Task | null) => void };
let req: Req | null = null;
let seq = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** Open the task search modal. Resolves to the picked task, or null if cancelled. */
export function pickTask(S: State, o: PickOpts): Promise<Task | null> {
  req?.resolve(null); // one at a time
  return new Promise((resolve) => { req = { ...o, S, id: ++seq, resolve }; emit(); });
}
const finish = (t: Task | null) => { const r = req; req = null; emit(); r?.resolve(t); };

export function TaskPickerHost() {
  const r = useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => req, () => null);
  useEffect(() => {
    if (!r) return;
    const prev = document.activeElement as HTMLElement | null;
    // Capture phase, so the app's own Escape (close the detail panel) doesn't also fire.
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(null); } };
    document.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("keydown", esc, true); if (prev?.isConnected) prev.focus({ preventScroll: true }); };
  }, [r]);
  if (!r) return null;
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="tpick-title">
      <div className="modal-scrim" onMouseDown={() => finish(null)} />
      <div className="modal-card is-picker" key={r.id}>
        <h3 id="tpick-title">{r.title}</h3>
        {r.body && <p className="modal-body">{r.body}</p>}
        <TaskSearch S={r.S} tasks={r.tasks} note={r.note} placeholder={r.placeholder} onPick={finish} onCancel={() => finish(null)} />
        <div className="tsearch-hint"><kbd>↑</kbd><kbd>↓</kbd> to move · <kbd>↵</kbd> to choose · <kbd>esc</kbd> to cancel</div>
      </div>
    </div>
  );
}
