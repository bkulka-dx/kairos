"use client";
import { useEffect, useMemo, useState, type CSSProperties, type FormEvent } from "react";
import {
  AlignLeft, Calendar, ChevronRight, CornerLeftUp, Flag, FolderClosed, ListTree, MessageSquare,
  Pencil, Plus, Repeat, FileText, RefreshCw, CircleCheck, CircleAlert, Clock, Target, Trash2, UserRound, Users, X, Building2, Tag, Copy, ShieldCheck,
  Ellipsis, Gauge, Scissors, CircleDashed,
} from "lucide-react";
import { LoadMeter, LoePicker } from "./Capacity";
import { dayLoad, fmtMin, indexTasks, meetingSpan, sizeInfo, type Index } from "@/lib/capacity";
import { ruleRef } from "@/lib/rules";
import { copy, useContextMenu, useDropdown } from "./interact";
import { askItems, ctxItem, useAsk } from "./ask";
import { taskItems, useTaskActions, useTaskMenu } from "./menus";
import RichEditor from "./RichEditor";
import Tickets from "./Tickets";
import LinkedDocs, { SubLinks } from "./LinkedDocs";
import Analyses from "./Analyses";
import ClaudeContext from "./ClaudeContext";
import { TaskPeople } from "./People";
import { InspectNav } from "./inspect";
import { nameFromEmail } from "./PersonChip";
import { Checkbox, Dot, IconButton } from "./ui";
import { useHoverCards } from "./HoverCards";
import { DX_GLOSSARY } from "@/lib/dxGlossary";
import { useAutoGloss } from "@/lib/useAutoGloss";
import { LOE, LOE_SIZES, addDays, allTags, dateLabel, firstDue, normTag, plain, recurLabel, sortTasks, taskRef, uid, type Comment, type Recur, type State, type Task } from "@/lib/model";
import { dialog, toast } from "./Feedback";

type Props = {
  task: Task; S: State;
  patch: (id: string, p: Partial<Task>) => void;
  addSubtask: (text: string) => void;
  addInitiative: (projId: string, name: string, id: string) => void;
  remove: (id: string) => void; open: (id: string | null) => void; onClose: () => void;
  createPerson: (name: string) => string;
  upd: (fn: (s: State) => State, label?: string | false) => void;
  /** Settings > Claude > "Auto tooltips & links": Haiku-learned tooltips on top of the always-on static ones (lib/mentions.ts, lib/dxGlossary.ts). */
  autoGloss?: boolean;
};

const stamp = (n: number) => new Date(n).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export default function TaskDetail({ task: t, S, patch, addSubtask, addInitiative, remove, open, onClose, createPerson, upd, autoGloss = false }: Props) {
  const [title, setTitle] = useState(t.title);
  useEffect(() => setTitle(t.title), [t.id, t.title]);
  const set = (p: Partial<Task>) => patch(t.id, p);

  // The description is edited in place, so a click on a mention just places the cursor; its card still has an "Open" button.
  const descHover = useHoverCards(S, { activateOnClick: false });
  const descText = useMemo(() => plain(t.desc), [t.desc]);
  const descExtra = useAutoGloss(descText, autoGloss);
  const descGlossary = useMemo(() => (descExtra.length ? [...DX_GLOSSARY, ...descExtra] : DX_GLOSSARY), [descExtra]);

  const proj = S.projects.find((p) => p.id === t.projId);
  const init = proj?.initiatives.find((i) => i.id === t.initId);
  const parent = t.parentId ? S.tasks.find((x) => x.id === t.parentId) : undefined;
  const today = addDays(0);
  const dropdown = useDropdown();

  // "More options": everything the task's right-click menu offers (components/menus.tsx), minus Open.
  const actions = useTaskActions();
  const ask = useAsk();
  const moreItems = () => (actions ? taskItems(t, actions, ask, { inspector: true }) : []);

  const onInit = async (v: string) => {
    if (v !== "__new") return set({ initId: v || null });
    const name = await dialog.prompt("New initiative", { placeholder: "Initiative name", okLabel: "Create" });
    if (!name || !proj) return;
    const id = uid();
    addInitiative(proj.id, name, id);
    set({ initId: id });
  };

  return (
    <aside className="detail" aria-label="Task details" style={{ "--dc": proj?.color ?? "var(--accent)" } as CSSProperties}>
      <header className="detail-head">
        <InspectNav />
        <div className="crumb">
          {proj ? <><Dot color={proj.color} /><span>{proj.name}</span>{init && <><ChevronRight size={14} /><span>{init.name}</span></>}</>
            : <><FolderClosed size={14} /><span>No project</span></>}
          {t.num && <button type="button" className="task-ref as-btn" data-tip="Copy task ID" onClick={() => copy(taskRef(t))}>{taskRef(t)}</button>}
        </div>
        <div className="detail-actions">
          <button type="button" className="icon-btn" data-tip="More options" aria-label="More options" aria-haspopup="menu"
            onClick={(e) => { e.stopPropagation(); dropdown(e.currentTarget, moreItems()); }}><Ellipsis size={18} /></button>
          <IconButton label="Delete task" className="danger" onClick={async () => {
            const n = S.tasks.filter((x) => x.parentId === t.id).length;
            if (await dialog.confirm(`Delete “${t.title}”?`, { body: n ? `Its ${n} subtask${n > 1 ? "s are" : " is"} deleted too.` : undefined, okLabel: "Delete task", danger: true })) { remove(t.id); open(t.parentId ?? null); }
          }}><Trash2 size={16} /></IconButton>
          <IconButton label="Close (Esc)" onClick={onClose}><X size={18} /></IconButton>
        </div>
      </header>

      <div className="detail-body" key={t.id}>
        {parent && (
          <button type="button" className="parent-link" onClick={() => open(parent.id)}>
            <CornerLeftUp size={14} />Subtask of <strong>{parent.title}</strong>
          </button>
        )}
        {[...new Set([...(t.rules ?? []), ...(t.fromRule ? [t.fromRule] : [])])].map((id) => S.rules?.find((r) => r.id === id)).filter(Boolean).map((r) => (
          <div key={r!.id} className="rule-applied"><ShieldCheck size={14} />{t.fromRule === r!.id ? "Added by" : "Rule applied:"} <span className="task-ref">{ruleRef(r!)}</span> {r!.title}</div>
        ))}
        <div className="detail-title">
          <Checkbox done={t.done} pri={t.pri} size={22} onToggle={() => set({ done: !t.done })} />
          <textarea value={title} rows={1} aria-label="Task title" className={t.done ? "is-done" : ""}
            onChange={(e) => { setTitle(e.target.value); if (e.target.value.trim()) set({ title: e.target.value.trim() }); }}
            onBlur={() => { if (!title.trim()) setTitle(t.title); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} />
        </div>

        <dl className="props">
          <dt><Calendar size={15} />Due date</dt>
          <dd>
            <input type="date" value={t.due || ""} required={!t.parentId} onChange={(e) => { if (e.target.value || t.parentId) set({ due: e.target.value || null }); }} />
            {t.due && <span className={`hint-chip ${t.due < today && !t.done ? "danger" : ""}`}>{dateLabel(t.due)}</span>}
            {/* That day's capacity, so you can see whether it fits before settling on a date. */}
            {t.due && !t.done && t.due >= today && <LoadMeter L={dayLoad(S, t.due, today)} today={today} />}
            <div className="quick">
              <button type="button" onClick={() => set({ due: today })}>Today</button>
              <button type="button" onClick={() => set({ due: addDays(1) })}>Tomorrow</button>
              <button type="button" onClick={() => set({ due: addDays(7) })}>Next week</button>
              {t.due && t.parentId && <button type="button" onClick={() => set({ due: null })}>Clear</button>}
            </div>
          </dd>

          <dt><Repeat size={15} />Repeat</dt>
          <dd><RepeatEditor t={t} set={set} /></dd>

          <dt><Flag size={15} />Priority</dt>
          <dd>
            <div className="seg" role="radiogroup" aria-label="Priority">
              {[1, 2, 3, 4].map((p) => (
                <button key={p} type="button" role="radio" aria-checked={t.pri === p}
                  className={`pri-${p} ${t.pri === p ? "is-on" : ""}`} onClick={() => set({ pri: p })}>
                  <Flag size={13} fill={p < 4 ? "currentColor" : "none"} />P{p}
                </button>
              ))}
            </div>
          </dd>

          <dt><Gauge size={15} />Effort</dt>
          <dd><EffortEditor t={t} S={S} set={set} /></dd>

          {!parent && <>
            <dt><FolderClosed size={15} />Project</dt>
            <dd>
              <select value={t.projId || ""} onChange={(e) => set({ projId: e.target.value || null, initId: null })}>
                <option value="">No project</option>
                {S.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </dd>

            <dt><Target size={15} />Initiative</dt>
            <dd>
              <select value={t.initId || ""} disabled={!proj} onChange={(e) => onInit(e.target.value)}>
                <option value="">{proj ? "None" : "Pick a project first"}</option>
                {proj?.initiatives.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                {proj && <option value="__new">+ New initiative…</option>}
              </select>
            </dd>
          </>}

          {!parent && <>
            <dt><Building2 size={15} />Account</dt>
            <dd>
              <select value={t.accountId || ""} onChange={(e) => set({ accountId: e.target.value || null })}>
                <option value="">None</option>
                {S.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </dd>
          </>}

          <dt><Tag size={15} />Tags</dt>
          <dd><TagEditor tags={t.tags ?? []} all={allTags(S)} set={(tags) => set({ tags: tags.length ? tags : undefined })} /></dd>

          <dt><Users size={15} />People</dt>
          <dd><TaskPeople t={t} S={S} create={createPerson} set={(people) => set({ people: people.length ? people : undefined })}
            addGuest={(email) => upd((s) => ({ ...s, people: [...s.people, { id: uid(), name: nameFromEmail(email), email, created: Date.now() }] }), "Add person")} /></dd>
        </dl>

        <section className="section">
          <h3><AlignLeft size={15} />Description</h3>
          <div {...descHover.handlers}>
            <RichEditor value={t.desc} onChange={(desc) => set({ desc })} tag={{ S, glossary: descGlossary }} />
          </div>
          {descHover.card}
        </section>

        {t.meeting && <Transcription t={t} />}
        <LinkedDocs S={S} upd={upd} type="task" id={t.id} />
        <SubLinks S={S} task={t} open={open} />
        <Tickets t={t} S={S} upd={upd} />
        <Analyses S={S} upd={upd} task={t} autoGloss={autoGloss} />
        <Subtasks t={t} S={S} patch={patch} addSubtask={addSubtask} remove={remove} open={open} today={today} />
        <Comments t={t} S={S} set={set} autoGloss={autoGloss} />
        <ClaudeContext type="task" id={t.id} S={S} autoGloss={autoGloss} />

        <p className="stamp">
          Created {stamp(t.created)}{t.done && t.doneAt && <> · Completed {stamp(t.doneAt)}</>}
        </p>
      </div>
    </aside>
  );
}

/** "Add Transcription" on meetings: paste Granola notes. Claude suggests the user's action items as ghost tasks, and a notes sync files
 *  the notes into Confluence. While either is in progress the section shows live status (GET /api/notes?transcript=<taskId>). */
type TranscriptStatus = {
  startedAt: number; analyzing: boolean;
  result?: { suggested: number; titles: string[]; error?: string };
  filing: { state: "waiting" | "filed" | "skipped" | "unknown"; syncing: boolean };
};
function Transcription({ t }: { t: Task }) {
  const [busy, setBusy] = useState(false);
  const [st, setSt] = useState<TranscriptStatus | null>(null);
  const [tick, setTick] = useState(0);
  const pending = busy || !!st?.analyzing || st?.filing.state === "waiting";

  useEffect(() => {
    let live = true;
    const get = () => fetch(`/api/notes?transcript=${encodeURIComponent(t.id)}`, { cache: "no-store" })
      .then((r) => r.json()).then((j) => { if (live) setSt(j.transcript ?? null); }).catch(() => {});
    get();
    // Poll quickly while Claude is reading it or a sync is filing it; slowly while it waits for the next sync.
    const iv = pending ? setInterval(get, st?.analyzing || st?.filing.syncing || busy ? 2000 : 15000) : undefined;
    return () => { live = false; if (iv) clearInterval(iv); };
  }, [t.id, pending, st?.analyzing, st?.filing.syncing, busy, tick]);

  const add = async () => {
    const text = await dialog.prompt(`Add transcription · ${t.title}`, {
      body: "Paste your Granola notes or transcript (in Granola: Copy, then paste here). Claude reads them for your action items and suggests them as tasks, and they're filed into Confluence 📓 Notes on this meeting's page.",
      placeholder: "Paste notes…", okLabel: "Add transcription", multiline: true,
    });
    if (!text) return;
    setBusy(true);
    try {
      const r = await fetch("/api/notes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "transcript", taskId: t.id, text }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) { toast(j.error || `Couldn't save it (HTTP ${r.status}).`, { tone: "bad", ms: 8000 }); return; }
      window.dispatchEvent(new Event("tasks:jobs"));
      setTick((n) => n + 1);
    } catch { toast("Couldn't reach the server.", { tone: "bad" }); }
    finally { setBusy(false); }
  };

  const res = st?.result, f = st?.filing;
  return (
    <section className={`section transcript ${pending ? "is-busy" : ""}`} aria-busy={pending}>
      <h3><FileText size={15} />Transcription
        <button type="button" className="tbtn h3-action" disabled={busy || !!st?.analyzing} onClick={add}
          data-tip={st?.analyzing ? "Wait for Claude to finish this one" : undefined}>
          {busy ? <><RefreshCw size={13} className="spin" />Saving…</> : <><Plus size={13} />{st ? "Add another" : "Add Transcription"}</>}
        </button>
      </h3>
      {st && (
        <ul className="transcript-steps" aria-live="polite">
          <li className={st.analyzing ? "is-running" : res?.error ? "is-bad" : "is-ok"}>
            {st.analyzing ? <RefreshCw size={13} className="spin" /> : res?.error ? <CircleAlert size={13} /> : <CircleCheck size={13} />}
            <span>
              {st.analyzing ? <>Claude is reading it for your action items… <Elapsed since={st.startedAt} /></>
                : res?.error ? <>Couldn&apos;t look for action items: {res.error}</>
                : res?.suggested ? <>{res.suggested} suggested task{res.suggested > 1 ? "s" : ""} added. Review {res.suggested > 1 ? "them" : "it"} under <strong>From your notes</strong>.</>
                : <>No action items for you in these notes.</>}
              {!st.analyzing && !!res?.titles.length && <span className="transcript-items">{res.titles.slice(0, 4).map((x) => <span key={x}>{x}</span>)}</span>}
            </span>
          </li>
          {f && f.state !== "unknown" && (
            <li className={f.state === "filed" ? "is-ok" : f.state === "skipped" ? "is-bad" : f.syncing ? "is-running" : "is-wait"}>
              {f.state === "filed" ? <CircleCheck size={13} /> : f.state === "skipped" ? <CircleAlert size={13} /> : f.syncing ? <RefreshCw size={13} className="spin" /> : <Clock size={13} />}
              <span>{f.state === "filed" ? "Filed into Confluence. The note shows up below."
                : f.state === "skipped" ? "The notes sync didn't file it (it didn't look like meeting notes)."
                : f.syncing ? "Filing into Confluence…" : "Waiting to be filed into Confluence on the next notes sync."}</span>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const iv = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(iv); }, []);
  const s = Math.max(0, Math.round((now - since) / 1000));
  return <span className="muted">{s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`}</span>;
}

export function TagEditor({ tags, all, set }: { tags: string[]; all: string[]; set: (t: string[]) => void }) {
  const [v, setV] = useState("");
  const add = (raw: string) => { const g = normTag(raw); if (g && !tags.includes(g)) set([...tags, g]); setV(""); };
  return (
    <div className="tag-editor">
      {tags.map((g) => (
        <span key={g} className="tag-pill">#{g}<button type="button" aria-label={`Remove ${g}`} onClick={() => set(tags.filter((x) => x !== g))}><X size={11} /></button></span>
      ))}
      <input value={v} list="all-tags" placeholder={tags.length ? "Add…" : "Add a tag…"} aria-label="Add tag"
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === "," || e.key === " ") && v.trim()) { e.preventDefault(); add(v); }
          if (e.key === "Backspace" && !v && tags.length) set(tags.slice(0, -1));
        }}
        onBlur={() => v.trim() && add(v)} />
      <datalist id="all-tags">{all.filter((g) => !tags.includes(g)).map((g) => <option key={g} value={g} />)}</datalist>
    </div>
  );
}

const WEEK = ["S", "M", "T", "W", "T", "F", "S"];
function RepeatEditor({ t, set }: { t: Task; set: (p: Partial<Task>) => void }) {
  const r = t.recur;
  const put = (n: Recur | null) => set({ recur: n, ...(n && !t.due && { due: firstDue(n) }) });
  return (
    <>
      <span className="repeat">
        {r && <><span className="muted">Every</span>
          <input type="number" min={1} max={99} value={r.every} aria-label="Interval"
            onChange={(e) => put({ ...r, every: Math.max(1, +e.target.value || 1) })} /></>}
        <select value={r?.unit ?? ""} aria-label="Repeat unit"
          onChange={(e) => put(e.target.value ? { every: r?.every ?? 1, unit: e.target.value as Recur["unit"] } : null)}>
          <option value="">Doesn't repeat</option>
          {(["day", "week", "month", "year"] as const).map((u) => <option key={u} value={u}>{r ? (r.every > 1 ? u + "s" : u) : "Every " + u}</option>)}
        </select>
      </span>
      {r?.unit === "week" && (
        <div className="weekdays" role="group" aria-label="Days of week">
          {WEEK.map((l, i) => {
            const on = !!r.days?.includes(i);
            return <button key={i} type="button" className={on ? "is-on" : ""} aria-pressed={on}
              onClick={() => { const days = on ? r.days!.filter((d) => d !== i) : [...(r.days ?? []), i].sort(); put({ ...r, days: days.length ? days : undefined }); }}>{l}</button>;
          })}
        </div>
      )}
      {r && <span className="hint-chip">{recurLabel(r)}{t.completions ? ` · done ${t.completions}×` : ""}</span>}
    </>
  );
}

/**
 * Effort (LOE): the size picker, what it means and what's left, and the planning rules: an Epic must be broken into
 * subtasks (at least two, each XL or smaller), and subtasks that add up to more than the task's size suggest sizing it up.
 */
function EffortEditor({ t, S, set }: { t: Task; S: State; set: (p: Partial<Task>) => void }) {
  const ix = useMemo(() => indexTasks(S.tasks), [S.tasks]);
  const ask = useAsk();
  if (t.meeting) {
    const sp = meetingSpan(t);
    return <span className="hint-chip">{sp ? `${fmtMin((sp[1] - sp[0]) / 60000)} from the calendar` : "From the calendar"} · meetings count their calendar time</span>;
  }
  const i = sizeInfo(t, ix);
  const breakDown = () => ask?.(ctxItem.task(t), "Break this Epic into subtasks of XL or smaller (ideally L and M), each with an effort size, and add them as subtasks.");
  return (
    <>
      {/* A task with sized subtasks takes its size from them (withRollup); otherwise you pick it. */}
      {i.rolled
        ? <span className="loe-rolled" data-tip="Rolled up from its subtasks: size them to change it">
            {t.loe && <span className={`meta loe loe-${t.loe}`}>{LOE[t.loe].label}</span>}From subtasks</span>
        : <LoePicker value={t.loe} onChange={(l) => set({ loe: l ?? undefined })} />}
      <span className="hint-chip">
        {i.rolled ? `${fmtMin(i.kidsMin)} across ${i.kidsSized}/${i.kids} sized subtasks`
          : t.loe ? (i.needsBreakdown ? LOE[t.loe].range : LOE[t.loe].range.replace(/;.*/, "")) : "Not sized: pick how long it takes you"}
        {!t.done && i.left > 0 && ` · ${fmtMin(i.left)} left`}
      </span>
      {i.rolled && i.kidsSized < i.kids && <div className="loe-note muted">{i.kids - i.kidsSized} subtask{i.kids - i.kidsSized > 1 ? "s aren't" : " isn't"} sized yet, so this may be bigger.</div>}
      {i.needsBreakdown && (
        <div className="loe-note is-warn"><Scissors size={13} />
          <span>Epics must be broken down: add at least two subtasks of XL or smaller (L and M are ideal), each sized.</span>
          {ask && <button type="button" className="tbtn" onClick={breakDown}>Break it down</button>}
        </div>
      )}
      {i.tooBig.length > 0 && (
        <div className="loe-note is-warn"><Scissors size={13} />
          <span>{i.tooBig.length > 1 ? `${i.tooBig.length} subtasks are` : "A subtask is"} sized Epic. Subtasks should be XL or smaller: break {i.tooBig.length > 1 ? "them" : "it"} down too.</span>
        </div>
      )}
      {i.overflow && (
        <div className="loe-note is-warn"><Scissors size={13} />
          <span>Its subtasks add up to {fmtMin(i.kidsMin)}, more than fits in a day (8h). Split it into separate tasks.</span>
        </div>
      )}
      {t.loe === "xl" && !i.kids && <div className="loe-note muted">XL work is easier to plan as L and M subtasks.</div>}
    </>
  );
}

/** The size on a subtask row: a chip that opens the size menu ("Size" when not sized). */
function SubLoe({ s, ix, patch }: { s: Task; ix: Index; patch: (id: string, p: Partial<Task>) => void }) {
  const dropdown = useDropdown();
  const warn = s.loe === "epic" && (ix.kids.get(s.id)?.length ?? 0) < 2;
  return (
    <button type="button" className={`meta loe sub-loe ${s.loe ? `loe-${s.loe}` : "is-empty"} ${warn ? "is-warn" : ""}`}
      data-tip={s.loe ? `Effort ${LOE[s.loe].label} · ${LOE[s.loe].range}${warn ? " · break it down" : ""}` : "Set effort"}
      onClick={(e) => dropdown(e.currentTarget, [
        { heading: "Effort" },
        ...LOE_SIZES.map((l) => ({ label: `${LOE[l].label} · ${LOE[l].range}`, checked: s.loe === l ? true : undefined, onSelect: () => patch(s.id, { loe: l }) })),
        "sep" as const,
        { label: "Not sized", icon: <CircleDashed size={14} />, disabled: !s.loe, onSelect: () => patch(s.id, { loe: undefined }) },
      ])}>
      {s.loe ? LOE[s.loe].label : "Size"}
    </button>
  );
}

function Subtasks({ t, S, patch, addSubtask, remove, open, today }: Pick<Props, "S" | "patch" | "addSubtask" | "remove" | "open"> & { t: Task; today: string }) {
  const [draft, setDraft] = useState("");
  const ix = useMemo(() => indexTasks(S.tasks), [S.tasks]);
  const subs = sortTasks(S.tasks.filter((x) => x.parentId === t.id), "created", "asc");
  const taskMenu = useTaskMenu();
  const done = subs.filter((x) => x.done).length;
  const add = (e: FormEvent) => { e.preventDefault(); if (draft.trim()) { addSubtask(draft.trim()); setDraft(""); } };

  return (
    <section className="section">
      <h3>
        <ListTree size={15} />Subtasks
        {subs.length > 0 && <span className="count">{done}/{subs.length}</span>}
        {subs.length > 0 && <span className="progress" aria-hidden><span style={{ width: `${(done / subs.length) * 100}%` }} /></span>}
      </h3>
      {subs.length > 0 && (
        <div className="subs">
          {subs.map((s) => {
            const kids = S.tasks.filter((x) => x.parentId === s.id);
            return (
              <div key={s.id} className={`sub ${s.done ? "is-done" : ""}`} onContextMenu={(e) => taskMenu(e, s)}>
                <Checkbox done={s.done} pri={s.pri} size={16} onToggle={() => patch(s.id, { done: !s.done })} />
                <input className="sub-title" defaultValue={s.title} key={s.title} aria-label="Subtask title"
                  onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== s.title) patch(s.id, { title: v }); else e.target.value = s.title; }}
                  onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
                <SubLoe s={s} ix={ix} patch={patch} />
                {kids.length > 0 && <span className="meta"><ListTree size={12} />{kids.filter((k) => k.done).length}/{kids.length}</span>}
                {(s.comments?.length ?? 0) > 0 && <span className="meta"><MessageSquare size={12} />{s.comments!.length}</span>}
                {s.due && <span className={`meta ${s.due < today && !s.done ? "danger" : ""}`}><Calendar size={12} />{dateLabel(s.due)}</span>}
                <span className="sub-tools">
                  <IconButton label="Open subtask" onClick={() => open(s.id)}><ChevronRight size={15} /></IconButton>
                  <IconButton label="Delete subtask" className="danger" onClick={() => remove(s.id)}><Trash2 size={13} /></IconButton>
                </span>
              </div>
            );
          })}
        </div>
      )}
      <form className="sub-add" onSubmit={add}>
        <Plus size={15} />
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Add a subtask — supports ~m (effort), tomorrow, p1…" aria-label="New subtask" />
      </form>
    </section>
  );
}

function Comments({ t, S, set, autoGloss = false }: { t: Task; S: State; set: (p: Partial<Task>) => void; autoGloss?: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const list = t.comments ?? [];
  const menu = useContextMenu();
  const ask = useAsk();
  const hover = useHoverCards(S);
  const del = async (id: string) => { if (await dialog.confirm("Delete this comment?", { okLabel: "Delete", danger: true })) save(list.filter((x) => x.id !== id)); };
  const save = (next: Comment[]) => set({ comments: next });

  return (
    <section className="section">
      <h3><MessageSquare size={15} />Comments{list.length > 0 && <span className="count">{list.length}</span>}</h3>
      {list.length > 0 && (
        <ol className="comments" {...hover.handlers}>
          {list.map((c) => (
            <li key={c.id} className="comment" onContextMenu={(e) => editing !== c.id && menu(e, [
              { heading: `Comment · ${stamp(c.at)}` },
              { label: "Edit", icon: <Pencil size={14} />, onSelect: () => setEditing(c.id) },
              ...askItems(ask, ctxItem.text("comment", (() => { const d = document.createElement("div"); d.innerHTML = c.html; return d.innerText.trim(); })(), `comment on task “${t.title}”`)),
              { label: "Copy text", icon: <Copy size={14} />, onSelect: () => { const d = document.createElement("div"); d.innerHTML = c.html; copy(d.innerText.trim()); } },
              "sep",
              { label: "Delete", icon: <Trash2 size={14} />, danger: true, onSelect: () => del(c.id) },
            ])}>
              <span className="avatar" aria-hidden><UserRound size={14} /></span>
              <div className="comment-main">
                <div className="comment-head">
                  <strong>You</strong>
                  <time dateTime={new Date(c.at).toISOString()}>{stamp(c.at)}</time>
                  {c.edited && <span className="muted">· edited</span>}
                  {editing !== c.id && (
                    <span className="comment-tools">
                      <IconButton label="Edit comment" onClick={() => setEditing(c.id)}><Pencil size={13} /></IconButton>
                      <IconButton label="Delete comment" className="danger" onClick={() => del(c.id)}><Trash2 size={13} /></IconButton>
                    </span>
                  )}
                </div>
                {editing === c.id
                  ? <CommentBox initial={c.html} cta="Save" onCancel={() => setEditing(null)}
                      onSave={(html) => { save(list.map((x) => (x.id === c.id ? { ...x, html, edited: Date.now() } : x))); setEditing(null); }} />
                  : <div className="comment-body"><CommentView key={c.edited ?? c.at} html={c.html} S={S} autoGloss={autoGloss} /></div>}
              </div>
            </li>
          ))}
        </ol>
      )}
      {hover.card}
      <CommentBox key={t.id} cta="Comment" onSave={(html) => save([...list, { id: uid(), html, at: Date.now() }])} />
    </section>
  );
}

/** A posted comment's body: static mentions/glossary always on, plus this comment's own Haiku-learned terms when autoGloss is on. */
function CommentView({ html, S, autoGloss }: { html: string; S: State; autoGloss: boolean }) {
  const text = useMemo(() => plain(html), [html]);
  const extra = useAutoGloss(text, autoGloss);
  const glossary = useMemo(() => (extra.length ? [...DX_GLOSSARY, ...extra] : DX_GLOSSARY), [extra]);
  return <RichEditor value={html} variant="view" tag={{ S, glossary }} />;
}

function CommentBox({ initial = "", cta, onSave, onCancel }: { initial?: string; cta: string; onSave: (html: string) => void; onCancel?: () => void }) {
  const [html, setHtml] = useState(initial);
  const [k, setK] = useState(0);
  const submit = () => {
    if (!html) return;
    onSave(html);
    if (!onCancel) { setHtml(""); setK((n) => n + 1); } // reset the composer after posting
  };
  return (
    <div className="comment-box">
      <RichEditor key={k} value={initial} variant="compact" placeholder="Write a comment…" autoFocus={!!onCancel} emoji
        onChange={setHtml} onSubmit={submit} />
      <div className="comment-actions">
        <span className="muted"><kbd>⌘</kbd> <kbd>↵</kbd> to {cta.toLowerCase()}</span>
        {onCancel && <button type="button" className="tbtn" onClick={onCancel}>Cancel</button>}
        <button type="button" className="btn-primary" disabled={!html} onClick={submit}>{cta}</button>
      </div>
    </div>
  );
}
