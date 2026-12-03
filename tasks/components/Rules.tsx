"use client";
// Standing rules (lib/rules.ts): the Rules page, the "active rules" strip on Today, and the R-chip on task rows.
import { useState, type CSSProperties } from "react";
import { CircleCheckBig, Pause, Pencil, Play, Plus, ShieldCheck, Trash2, TriangleAlert } from "lucide-react";
import { IconButton } from "./ui";
import { dialog } from "./Feedback";
import { addDays, dateLabel, normTag, taskRef, type Rule, type State, type Task } from "@/lib/model";
import { CSM_AE_ROLES, addRule, deleteRule, describeRule, isActive, patchRule, retireRule, ruleRef, ruleStatus } from "@/lib/rules";

type Upd = (fn: (s: State) => State, label?: string | false) => void;

/** Rule chips on a task row: which rules shaped it. Red when a subtask a rule added is due and not done. */
export function RuleChips({ S, t, today }: { S: State; t: Task; today: string }) {
  const ids = [...(t.rules ?? []), ...(t.fromRule ? [t.fromRule] : [])];
  if (!ids.length) return null;
  return <>{[...new Set(ids)].map((id) => {
    const r = S.rules?.find((x) => x.id === id);
    if (!r) return null;
    const late = S.tasks.some((k) => k.parentId === t.id && k.fromRule === id && !k.done && !!k.due && k.due <= today)
      || (t.fromRule === id && !t.done && !!t.due && t.due <= today);
    return (
      <span key={id} className={`meta rule-chip ${late ? "danger" : ""}`} data-tip={`${r.title}${late ? " · rule step not done" : ""}`}>
        {late ? <TriangleAlert size={11} /> : <ShieldCheck size={11} />}{ruleRef(r)}
      </span>
    );
  })}</>;
}

/** Today: one line per active rule, with what it still needs from you. */
export function RulesStrip({ S, today, go, open }: { S: State; today: string; go: (v: string) => void; open: (id: string) => void }) {
  const rules = (S.rules ?? []).filter((r) => isActive(r, today));
  if (!rules.length) return null;
  return (
    <div className="rules-strip" role="region" aria-label="Active rules">
      {rules.map((r) => {
        const st = ruleStatus(S, r, today);
        const next = st.overdue[0] ?? st.pending[0];
        return (
          <div key={r.id} className={`rule-line ${st.overdue.length ? "is-late" : ""}`}>
            <button type="button" className="rule-line-main" onClick={() => go("rules")} data-tip="Open rules">
              <ShieldCheck size={14} /><span className="task-ref">{ruleRef(r)}</span><strong>{r.title}</strong>
              <span className="muted">· {r.hits ?? 0} applied{st.pending.length ? ` · ${st.pending.length} step${st.pending.length > 1 ? "s" : ""} to do` : " · all caught up"}</span>
            </button>
            {next && (
              <button type="button" className="rule-line-next" onClick={() => open(next.id)}>
                {st.overdue.length ? <TriangleAlert size={13} /> : null}{next.title}
                <span className="muted"> · {parentTitle(S, next)}</span>
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
const parentTitle = (S: State, t: Task) => S.tasks.find((x) => x.id === t.parentId)?.title ?? "";

/** The Rules page: every rule as a card (what it matches, what it does, what it's done), plus the editor. */
export default function RulesPage({ S, upd, open }: { S: State; upd: Upd; open: (id: string) => void }) {
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const today = addDays(0);
  const rules = S.rules ?? [];
  const live = rules.filter((r) => r.status !== "retired"), retired = rules.filter((r) => r.status === "retired");
  return (
    <div className="rules-page">
      <div className="toolbar">
        <span className="muted" style={{ fontSize: 13 }}>
          Rules apply automatically, on every save, to open tasks due today or later — including meetings from the calendar sync.
        </span>
        <button type="button" className="btn-primary" style={{ marginLeft: "auto" }} onClick={() => setEditing("new")}><Plus size={14} />New rule</button>
      </div>
      {editing === "new" && <RuleForm S={S} onCancel={() => setEditing(null)} onSave={(r, checkIn) => { upd((s) => addRule(s, r, checkIn), "Add rule"); setEditing(null); }} />}
      {!live.length && editing !== "new" && (
        <div className="empty"><ShieldCheck size={28} /><p>No rules yet. A rule is a standing requirement, like “invite my onboarding buddy to every CSM/AE call”.</p></div>
      )}
      {live.map((r) => editing === r.id
        ? <RuleForm key={r.id} S={S} rule={r} onCancel={() => setEditing(null)} onSave={(p) => { upd((s) => patchRule(s, r.id, { ...p, until: p.until }), "Edit rule"); setEditing(null); }} />
        : <RuleCard key={r.id} S={S} r={r} today={today} upd={upd} open={open} edit={() => setEditing(r.id)} />)}
      {retired.length > 0 && (
        <details className="rules-retired">
          <summary>Cleared ({retired.length})</summary>
          {retired.map((r) => <RuleCard key={r.id} S={S} r={r} today={today} upd={upd} open={open} edit={() => setEditing(r.id)} />)}
        </details>
      )}
    </div>
  );
}

function RuleCard({ S, r, today, upd, open, edit }: { S: State; r: Rule; today: string; upd: Upd; open: (id: string) => void; edit: () => void }) {
  const d = describeRule(S, r), st = ruleStatus(S, r, today);
  const checkIn = r.checkInId ? S.tasks.find((t) => t.id === r.checkInId) : undefined;
  const on = isActive(r, today);
  const state = r.status === "retired" ? "Cleared" : r.status === "paused" ? "Paused" : on ? "Active" : "Ended";
  return (
    <section className={`card rule-card is-${r.status}`} style={{ "--rc": on ? "var(--ok)" : "var(--fg-3)" } as CSSProperties}>
      <header>
        <h3><span className="task-ref">{ruleRef(r)}</span> {r.title} <span className="rule-state">{state}</span></h3>
        <span className="rule-actions">
          {r.status !== "retired" && <IconButton label="Edit rule" onClick={edit}><Pencil size={14} /></IconButton>}
          {r.status === "active" && <IconButton label="Pause" onClick={() => upd((s) => patchRule(s, r.id, { status: "paused" }), "Pause rule")}><Pause size={14} /></IconButton>}
          {r.status === "paused" && <IconButton label="Resume" onClick={() => upd((s) => patchRule(s, r.id, { status: "active" }), "Resume rule")}><Play size={14} /></IconButton>}
          {r.status !== "retired" && (
            <IconButton label="Mark cleared (stop applying)" onClick={async () => {
              if (await dialog.confirm(`Mark “${r.title}” cleared?`, { body: "It stops applying to new tasks. What it already added stays." + (checkIn ? " Its check-in task is removed." : ""), okLabel: "Mark cleared" }))
                upd((s) => retireRule(s, r.id), "Clear rule");
            }}><CircleCheckBig size={14} /></IconButton>
          )}
          <IconButton label="Delete rule" className="danger" onClick={async () => {
            if (await dialog.confirm(`Delete “${r.title}”?`, { body: "Tasks keep the subtasks and links it added.", okLabel: "Delete", danger: true }))
              upd((s) => deleteRule(s, r.id), "Delete rule");
          }}><Trash2 size={14} /></IconButton>
        </span>
      </header>
      {r.note && <p className="muted rule-note">{r.note}</p>}
      <dl className="rule-dl">
        <dt>When</dt><dd>{d.when}</dd>
        <dt>Then</dt><dd>{d.then}</dd>
        <dt>Until</dt><dd>{d.until}{checkIn && <> · check-in <button type="button" className="link-btn" onClick={() => open(checkIn.id)}>{taskRef(checkIn)} {checkIn.title}</button> ({dateLabel(checkIn.due ?? today)})</>}</dd>
        <dt>Applied</dt><dd>{r.hits ?? 0} task{r.hits === 1 ? "" : "s"}{st.pending.length ? ` · ${st.pending.length} step${st.pending.length > 1 ? "s" : ""} to do` : ""}</dd>
      </dl>
      {st.pending.length > 0 && (
        <ul className="rule-tasks">
          {st.pending.slice(0, 8).map((t) => (
            <li key={t.id}><button type="button" className={`link-btn ${t.due && t.due <= today ? "danger" : ""}`} onClick={() => open(t.id)}>
              <span className="task-ref">{taskRef(t)}</span> {t.title} <span className="muted">· {parentTitle(S, t)} · {t.due ? dateLabel(t.due) : ""}</span>
            </button></li>
          ))}
        </ul>
      )}
      {!st.pending.length && st.upcoming.length > 0 && (
        <p className="muted rule-note">Next: {st.upcoming.slice(0, 3).map((t) => `${taskRef(t)} ${t.title} (${dateLabel(t.due!)})`).join(" · ")}</p>
      )}
    </section>
  );
}

type Draft = Omit<Rule, "id" | "created" | "status">;
const list = (v: string) => v.split(",").map((x) => x.trim()).filter(Boolean);

function RuleForm({ S, rule, onSave, onCancel }: { S: State; rule?: Rule; onSave: (r: Draft, checkIn?: string) => void; onCancel: () => void }) {
  const w = rule?.when, t = rule?.then;
  const csm = !!w?.roles?.length && CSM_AE_ROLES.every((x) => w.roles!.includes(x));
  const [title, setTitle] = useState(rule?.title ?? "");
  const [note, setNote] = useState(rule?.note ?? "");
  const [kind, setKind] = useState<Rule["when"]["kind"]>(w?.kind ?? "meeting");
  const [csmAe, setCsmAe] = useState(csm || !rule);
  const [roles, setRoles] = useState((w?.roles ?? []).filter((x) => !csm || !CSM_AE_ROLES.includes(x)).join(", "));
  const [withPerson, setWithPerson] = useState(w?.people?.[0] ?? "");
  const [tags, setTags] = useState((w?.tags ?? []).join(", "));
  const [titleHas, setTitleHas] = useState(w?.title ?? "");
  const [invite, setInvite] = useState(t?.invite ?? "");
  const [subs, setSubs] = useState((t?.subtasks ?? []).join("\n"));
  const [addTags, setAddTags] = useState((t?.tags ?? []).join(", "));
  const [untilDate, setUntilDate] = useState(rule?.until?.date ?? "");
  const [untilCount, setUntilCount] = useState(rule?.until?.count ? String(rule.until.count) : "");
  const [checkIn, setCheckIn] = useState("");
  const people = [...S.people].sort((a, b) => a.name.localeCompare(b.name));
  const allRoles = [...(csmAe ? CSM_AE_ROLES : []), ...list(roles)];
  const draft: Draft = {
    title: title.trim(), ...(note.trim() && { note: note.trim() }), num: rule?.num,
    when: {
      kind, ...(allRoles.length && { roles: allRoles }), ...(withPerson && { people: [withPerson] }),
      ...(list(tags).length && { tags: list(tags).map(normTag) }), ...(titleHas.trim() && { title: titleHas.trim() }),
    },
    then: {
      ...(invite && { invite }), ...(subs.trim() && { subtasks: subs.split("\n").map((x) => x.trim()).filter(Boolean) }),
      ...(list(addTags).length && { tags: list(addTags).map(normTag) }),
    },
    ...((untilDate || +untilCount > 0) && { until: { ...(untilDate && { date: untilDate }), ...(+untilCount > 0 && { count: +untilCount }) } }),
  };
  const hasCond = allRoles.length || withPerson || list(tags).length || titleHas.trim() || kind !== "any";
  const hasAct = invite || subs.trim() || list(addTags).length;
  const preview = hasCond ? S.tasks.filter((x) => !x.done && !x.parentId && x.due && x.due >= addDays(0) && (kind !== "meeting" || x.meeting) && (kind !== "todo" || !x.meeting)).length : 0;
  return (
    <form className="card rule-form" onSubmit={(e) => { e.preventDefault(); if (draft.title && hasCond && hasAct) onSave(draft, checkIn); }}>
      <header><h3>{rule ? `Edit ${ruleRef(rule)}` : "New rule"}</h3></header>
      <div className="acct-fields">
        <label htmlFor="rule-title">Name</label>
        <input id="rule-title" className="text-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Onboarding buddy on CSM/AE calls" autoFocus />
        <label htmlFor="rule-note">Why</label>
        <input id="rule-note" className="text-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional: the requirement in your words" />

        <span className="rule-sec">When</span><span />
        <label>Applies to</label>
        <div className="seg" role="radiogroup" aria-label="Applies to">
          {(["meeting", "todo", "any"] as const).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? "is-on" : ""} onClick={() => setKind(k)}>
              {k === "meeting" ? "Meetings" : k === "todo" ? "To-dos" : "Anything"}
            </button>
          ))}
        </div>
        <label>Who's on it</label>
        <div className="field-inline">
          <label className="rule-check"><input type="checkbox" checked={csmAe} onChange={(e) => setCsmAe(e.target.checked)} /> a CSM / AE</label>
          <input className="text-input" value={roles} onChange={(e) => setRoles(e.target.value)} placeholder="or other roles, comma-separated" aria-label="Other roles" />
        </div>
        <label htmlFor="rule-with">With person</label>
        <select id="rule-with" value={withPerson} onChange={(e) => setWithPerson(e.target.value)}>
          <option value="">Anyone</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <label htmlFor="rule-tags">Tagged</label>
        <input id="rule-tags" className="text-input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="any of these tags (optional)" />
        <label htmlFor="rule-titlehas">Title has</label>
        <input id="rule-titlehas" className="text-input" value={titleHas} onChange={(e) => setTitleHas(e.target.value)} placeholder="text in the title (optional)" />

        <span className="rule-sec">Then</span><span />
        <label htmlFor="rule-invite">Invite</label>
        <div className="field-inline">
          <select id="rule-invite" value={invite} onChange={(e) => setInvite(e.target.value)}>
            <option value="">Nobody</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <small className="muted">adds “Invite … to this call” unless they're on it, and links them</small>
        </div>
        <label htmlFor="rule-subs">Subtasks</label>
        <textarea id="rule-subs" className="text-input" rows={2} value={subs} onChange={(e) => setSubs(e.target.value)} placeholder="one per line (optional)" />
        <label htmlFor="rule-addtags">Add tags</label>
        <input id="rule-addtags" className="text-input" value={addTags} onChange={(e) => setAddTags(e.target.value)} placeholder="optional" />

        <span className="rule-sec">Until</span><span />
        <label>Ends</label>
        <div className="field-inline">
          <span className="muted">when you mark it cleared, or</span>
          <input type="date" className="text-input" style={{ flex: "none", width: 150 }} value={untilDate} onChange={(e) => setUntilDate(e.target.value)} aria-label="Until date" />
          <input type="number" min={1} className="text-input" style={{ flex: "none", width: 80 }} value={untilCount} onChange={(e) => setUntilCount(e.target.value)} placeholder="# tasks" aria-label="Until count" />
        </div>
        {!rule && <>
          <label htmlFor="rule-checkin">Check-in</label>
          <input id="rule-checkin" className="text-input" value={checkIn} onChange={(e) => setCheckIn(e.target.value)} placeholder="optional weekly to-do, e.g. Ask Taylor if I'm cleared to run calls solo" />
        </>}
      </div>
      <div className="rule-foot">
        <span className="muted">{!hasCond ? "Add a condition." : !hasAct ? "Add something for it to do." : `Checks ${preview} open ${kind === "meeting" ? "meeting" : "task"}${preview === 1 ? "" : "s"} now, and new ones as they appear.`}</span>
        <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn-primary" disabled={!draft.title || !hasCond || !hasAct}>{rule ? "Save" : "Create rule"}</button>
      </div>
    </form>
  );
}
