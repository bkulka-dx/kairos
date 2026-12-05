"use client";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from "react";
import { Building2, Calendar, CalendarClock, ChevronDown, ChevronsDownUp, ChevronsUpDown, CornerDownRight, ListTree, MessageSquare, Repeat, Sparkles, Target, UserRound, Video } from "lucide-react";
import { Checkbox, Dot } from "./ui";
import { RuleChips } from "./Rules";
import { useContextMenu } from "./interact";
import { useFilingState, useTaskActions, useTaskMenu } from "./menus";
import { LoadMeter, LoeChip } from "./Capacity";
import { fmtMin, indexTasks, loadByDay, meetingSpan, remainingOf, type Index } from "@/lib/capacity";
import { dateLabel, dropPatch, groupCount, isRecurring, meetingPassed, plain, recurLabel, rowDrop, taskRef, type Group, type SortKey, type State, type Task } from "@/lib/model";

type Props = {
  groups: Group[]; S: State; today: string; selected: string | null; hideProject: boolean; hideInit: boolean; hideAcct?: boolean;
  onOpen: (id: string) => void; onToggle: (t: Task) => void;
  /** Drag and drop: dropping a task into a group applies the group's `drop` fields (lib/model.ts dropPatch). */
  onMove?: (t: Task, patch: Partial<Task>) => void;
  /** The groups to show while dragging, with empty drop targets kept (groupTasks keepEmpty). */
  dragGroups?: () => Group[];
  /** Ungrouped list's sort: when it's priority or due date, dropping onto a task takes its priority or date. */
  rowSort?: SortKey;
};

/** Drag state shared with rows: the dragged task, the hovered target ("g:<key>" or "r:<id>"), and handlers. */
type Dnd = {
  dragId: string | null; over: string | null;
  start: (e: DragEvent, t: Task) => void; end: () => void;
  rowOver: (e: DragEvent, t: Task) => void; rowDrop: (e: DragEvent, t: Task) => void;
};

export default function TaskList(p: Props) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = (k: string) => setCollapsed((c) => { const n = new Set(c); n.has(k) ? n.delete(k) : n.add(k); return n; });
  const menu = useContextMenu();
  const keys = (gs: Group[]): string[] => gs.flatMap((g) => [g.key, ...keys(g.children ?? [])]);
  const ix = useMemo(() => indexTasks(p.S.tasks), [p.S.tasks]);
  // Ticks each minute so meetings pick up their checkbox and Cancelled button as they end.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const iv = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(iv); }, []);
  // ---- drag and drop ----
  const [drag, setDrag] = useState<{ t: Task; groups: Group[] } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const end = () => { clearTimeout(pending.current); setDrag(null); setOver(null); };
  const accept = (e: DragEvent, key: string, patch: Partial<Task> | null) => {
    e.stopPropagation();
    if (!patch) return setOver(null); // its own group: swallow, so an outer group doesn't take it
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (over !== key) setOver(key);
  };
  const apply = (e: DragEvent, patch: Partial<Task> | null) => {
    e.preventDefault(); e.stopPropagation();
    if (drag && patch) p.onMove?.(drag.t, patch);
    end();
  };
  const dnd: Dnd = {
    dragId: drag?.t.id ?? null, over, end,
    start: (e, t) => {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", t.num ? `${taskRef(t)} ${t.title}` : t.title);
      // Swap in the drop-target groups after the browser has taken its drag image (changing the DOM in dragstart cancels it).
      const groups = p.dragGroups?.() ?? p.groups;
      pending.current = setTimeout(() => setDrag({ t, groups }), 0);
    },
    rowOver: (e, t) => {
      if (!drag || !p.rowSort || t.id === drag.t.id) return;
      accept(e, "r:" + t.id, dropPatch(drag.t, rowDrop(t, p.rowSort, p.today)));
    },
    rowDrop: (e, t) => { if (drag && p.rowSort) apply(e, dropPatch(drag.t, rowDrop(t, p.rowSort, p.today))); },
  };
  const groups = drag ? drag.groups : p.groups;
  let ri = 0; // running position, drives the row intro stagger
  /** Header load: a day's booked time vs capacity; elsewhere, the open effort left in the group (lib/capacity.ts). */
  const load = (g: Group) => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(g.key) && g.key >= p.today) {
      const L = loadByDay(p.S, g.key, g.key, p.today, ix).get(g.key);
      return L && <LoadMeter L={L} today={p.today} />;
    }
    const all = (x: Group): Task[] => [...x.tasks, ...(x.children ?? []).flatMap(all)];
    if (g.kind === "meetings") {
      const m = g.tasks.reduce((n, t) => { const sp = meetingSpan(t); return n + (sp ? (sp[1] - sp[0]) / 60000 : 0); }, 0);
      return m > 0 && <span className="group-left" data-tip="Meeting time">{fmtMin(m)}</span>;
    }
    const left = remainingOf(all(g).filter((t) => !t.meeting), ix);
    return left > 0 && <span className="group-left" data-tip={g.key === "overdue" ? "Sized effort still open; it's carried into today" : "Sized effort still open"}>{fmtMin(left)}{g.key === "overdue" ? " → today" : " left"}</span>;
  };

  const section = (g: Group, depth: number) => {
    const shut = collapsed.has(g.key);
    // Groups without a `drop` (meetings, Overdue) let the drag fall through to the group around them.
    const target = drag && g.drop ? {
      onDragOver: (e: DragEvent) => accept(e, "g:" + g.key, dropPatch(drag.t, g.drop)),
      onDrop: (e: DragEvent) => apply(e, dropPatch(drag.t, g.drop)),
    } : {};
    const empty = !g.tasks.length && !g.children?.length;
    return (
      <section key={g.key} className={`group depth-${depth} ${g.kind === "meetings" ? "is-meetings" : ""} ${over === "g:" + g.key ? "is-drop" : ""}`}
        style={g.color ? ({ "--dc": g.color } as CSSProperties) : undefined} {...target}>
        {g.label && (
          <button type="button" className={`group-head ${g.tone || ""} ${g.color ? "has-color" : ""}`} aria-expanded={!shut} onClick={() => toggle(g.key)}
            style={{ "--ri": ri++ } as CSSProperties}
            onContextMenu={(e) => menu(e, [
              { heading: `${g.label} · ${groupCount(g)}` },
              { label: shut ? "Expand" : "Collapse", icon: shut ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />, onSelect: () => toggle(g.key) },
              "sep",
              { label: "Collapse all", icon: <ChevronsDownUp size={14} />, onSelect: () => setCollapsed(new Set(keys(groups))) },
              { label: "Expand all", icon: <ChevronsUpDown size={14} />, disabled: !collapsed.size, onSelect: () => setCollapsed(new Set()) },
            ])}>
            <ChevronDown size={14} className={`chev ${shut ? "is-shut" : ""}`} />
            {g.kind === "meetings" ? <CalendarClock size={13} className="muted" /> : g.init || depth > 0 ? <Target size={13} className="muted" /> : g.color && <Dot color={g.color} />}
            <span>{g.label}</span>
            <span className="count">{groupCount(g)}</span>
            {load(g)}
          </button>
        )}
        {!shut && <>
          {drag && empty && <div className="drop-empty">Drop here</div>}
          {g.tasks.map((t) => <Row key={t.id} t={t} i={ri++} ix={ix} now={now} dnd={dnd} {...p} />)}
          {g.children?.map((c) => section(c, depth + 1))}
        </>}
      </section>
    );
  };
  return (
    <div className={`list ${drag ? "is-dragging" : ""}`}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); }}>
      {groups.map((g) => section(g, 0))}
    </div>
  );
}

const FILING_STEPS = ["Reading your task…", "Choosing a project…", "Setting priority and due date…", "Adding tags and people…", "Almost done…"];

/** Loading row while Claude files a new task: spinner in place of the checkbox, rotating step text, skeleton meta. */
function FilingRow({ t, i }: { t: Task; i: number }) {
  const [step, setStep] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const iv = setInterval(() => setStep((n) => Math.min(n + 1, FILING_STEPS.length - 1)), 1100);
    return () => clearInterval(iv);
  }, []);
  return (
    <div ref={ref} className="row is-filing" role="status" aria-busy="true" aria-label={`Claude is filing ${t.title}`}
      style={{ "--ri": i } as CSSProperties} data-tip="Claude is filing this task">
      <span className="filing-spin" aria-hidden><Sparkles size={11} /></span>
      <div className="row-body">
        <div className="row-title filing-title">{t.title}</div>
        <div className="row-meta filing-meta">
          <span className="filing-step" key={step}>{FILING_STEPS[step]}</span>
          <span className="skel" style={{ width: 64 }} /><span className="skel" style={{ width: 38 }} /><span className="skel" style={{ width: 52 }} />
        </div>
      </div>
    </div>
  );
}

const meetTime = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const meetLength = (a: string, b: string) => {
  const m = Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60000);
  return m < 60 ? `${m}m` : m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`;
};

/** Meetings show their start time and length where to-dos show a checkbox. */
function MeetingTime({ t }: { t: Task }) {
  const m = t.meeting!;
  return (
    <div className="meet-time" aria-label={`${meetTime(m.start)} to ${meetTime(m.end)}`}>
      <span className="meet-start">{meetTime(m.start)}</span>
      <span className="meet-len">{meetLength(m.start, m.end)}</span>
    </div>
  );
}

function Row(p: Props & { t: Task; i: number; ix: Index; now: number; dnd: Dnd }) {
  const filing = useFilingState(p.t.id);
  return filing === "filing" ? <FilingRow t={p.t} i={p.i} /> : <TaskRow {...p} filed={filing === "filed"} />;
}

function TaskRow({ t, i, ix, now, S, today, selected, hideProject, hideInit, hideAcct, onOpen, onToggle, onMove, filed, dnd }: Props & { t: Task; i: number; ix: Index; now: number; filed: boolean; dnd: Dnd }) {
  const taskMenu = useTaskMenu();
  const actions = useTaskActions();
  const proj = S.projects.find((x) => x.id === t.projId);
  const kids = S.tasks.filter((x) => x.parentId === t.id);
  const parent = t.parentId ? S.tasks.find((x) => x.id === t.parentId) : undefined;
  const nComments = t.comments?.length ?? 0;
  const acct = t.accountId && !hideAcct ? S.accounts.find((x) => x.id === t.accountId) : undefined;
  const init = proj?.initiatives.find((i) => i.id === t.initId);
  const people = (t.people ?? []).map((id) => S.people.find((x) => x.id === id)?.name).filter(Boolean);
  const preview = t.desc ? plain(t.desc) : "";
  const dueTone = t.due && !t.done ? (t.due < today ? "danger" : t.due === today ? "ok" : "") : "";
  const mtg = !!t.meeting, repeats = isRecurring(t);
  const past = mtg && meetingPassed(t, now); // once it's over: tick it off, or mark it Cancelled (deletes the task)
  const repeatLabel = t.recur ? recurLabel(t.recur) : "Recurring";
  return (
    <div role="button" tabIndex={0} className={`row ${mtg ? "is-meeting" : "is-todo"} ${past ? "is-past" : ""} ${t.done ? "is-done" : ""} ${selected === t.id ? "is-selected" : ""} ${filed ? "is-filed" : ""} ${dnd.dragId === t.id ? "is-dragged" : ""} ${dnd.over === "r:" + t.id ? "is-drop" : ""}`}
      draggable={!!onMove} onDragStart={(e) => dnd.start(e, t)} onDragEnd={dnd.end}
      onDragOver={(e) => dnd.rowOver(e, t)} onDrop={(e) => dnd.rowDrop(e, t)}
      onClick={() => onOpen(t.id)} onKeyDown={(e) => { if (e.key === "Enter") onOpen(t.id); }}
      onContextMenu={(e) => taskMenu(e, t)} style={{ "--ri": i } as CSSProperties}>
      {(!mtg || past) && <Checkbox done={t.done} pri={t.pri} onToggle={() => onToggle(t)} />}
      {mtg && <MeetingTime t={t} />}
      <div className="row-body">
        <div className="row-title">{t.title}</div>
        {preview && <div className="row-desc">{preview}</div>}
        {(t.num || t.loe || t.rules?.length || t.fromRule || t.due || repeats || (!hideProject && proj) || init || kids.length > 0 || nComments > 0 || parent || acct || t.tags?.length || people.length) && (
          <div className="row-meta">
            {t.num && <span className="meta task-ref" data-tip="Task ID">{taskRef(t)}</span>}
            <LoeChip t={t} ix={ix} />
            <RuleChips S={S} t={t} today={today} />
            {t.due && <span className={`meta ${mtg ? "" : dueTone}`} data-tip={`${mtg ? "On" : "Due"} ${new Date(t.due + "T00:00").toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}`}><Calendar size={12} />{dateLabel(t.due)}</span>}
            {repeats && <span className="meta repeats" data-tip={t.recur ? `Repeats ${recurLabel(t.recur).toLowerCase()}` : "Repeating calendar event"}><Repeat size={11} />{repeatLabel}</span>}
            {t.meeting?.join && !t.done && <a className="meta" href={t.meeting.join} target="_blank" rel="noreferrer" data-tip={`Join · ${meetTime(t.meeting.start)}–${meetTime(t.meeting.end)}`} onClick={(e) => e.stopPropagation()}><Video size={12} />Join</a>}
            {kids.length > 0 && <span className="meta" data-tip="Subtasks done"><ListTree size={12} />{kids.filter((k) => k.done).length}/{kids.length}</span>}
            {nComments > 0 && <span className="meta" data-tip="Comments"><MessageSquare size={12} />{nComments}</span>}
            {parent && <span className="meta"><CornerDownRight size={12} />{parent.title}</span>}
            {!hideProject && proj && <span className="meta tag" style={{ "--dc": proj.color } as CSSProperties}><Dot color={proj.color} />{proj.name}{init && <> / {init.name}</>}</span>}
            {acct && <span className="meta tag" style={{ "--dc": acct.color } as CSSProperties}><Building2 size={11} />{acct.name}</span>}
            {people.length > 0 && <span className="meta" data-tip={people.join(", ")}><UserRound size={12} />{people.length > 2 ? `${people[0]} +${people.length - 1}` : people.join(", ")}</span>}
            {t.tags?.map((g) => <span key={g} className="meta hashtag">#{g}</span>)}
            {hideProject && !hideInit && init && <span className="meta"><Target size={12} />{init.name}</span>}
          </div>
        )}
      </div>
      {past && !t.done && actions?.cancelMeeting && (
        <button type="button" className="meet-cancel" data-tip="It didn't happen: remove it from your list"
          onClick={(e) => { e.stopPropagation(); actions.cancelMeeting!(t.id); }}>Cancelled</button>
      )}
    </div>
  );
}
