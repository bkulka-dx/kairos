"use client";
import { useMemo, useState, type CSSProperties } from "react";
import { Activity, ArrowUp, Building2, Calendar, Check, ChevronDown, Gauge, Mail, MessageSquareText, NotebookPen, Sparkles, X } from "lucide-react";
import { acceptSuggestion, declineSuggestion } from "@/lib/ops";
import { BenbotIcon, SmartLinkChip } from "benbot/react";
import RichEditor from "./RichEditor";
import { ctxItem, useAsk } from "./ask";
import { LOE, dateLabel, taskRef, type State, type Suggestion } from "@/lib/model";
import { fmtMin, indexTasks, roomPlan, type RoomPlan } from "@/lib/capacity";

type Props = {
  S: State; today: string;
  upd: (fn: (s: State) => State, label: string) => void;
  open: (taskId: string) => void; // open the task an accepted ghost became
  undoable: (text: string) => void;
};

/**
 * Ghost tasks: tasks proposed from new email (lib/gmail.ts) and from action items in Confluence notes (lib/notes.ts) that wait for you. Accept makes a real task (and opens it so you
 * can adjust it); Decline dismisses it for good. Both can be undone. Other opens an input on the card: what you type goes to benbot with the
 * ghost task attached (split it, draft a reply, file it somewhere…), and benbot does it with the tasks tools.
 * When accepting one would put its day over capacity, the card shows a "make room" checkbox (on by default) with the plan from
 * lib/capacity.ts roomPlan: move lower-priority to-dos to days with room, or schedule it on the nearest day with room. Accept applies it.
 */
export default function GhostTasks({ S, today, upd, open, undoable }: Props) {
  const pending = (S.suggestions ?? []).filter((g) => g.status === "pending").sort((a, b) => b.created - a.created);
  const [shut, setShut] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null); // the ghost whose Other input is open
  const [draft, setDraft] = useState("");
  const [keep, setKeep] = useState<Set<string>>(new Set()); // ghosts whose make-room box was unticked
  const ask = useAsk();
  const ix = useMemo(() => indexTasks(S.tasks), [S.tasks]);
  if (!pending.length) return null;
  const planFor = (g: Suggestion): RoomPlan => roomPlan(S, { date: g.due ?? today, minutes: g.loe ? LOE[g.loe].plan : 0, pri: g.pri, flexible: !g.due }, today, ix);
  const sources = new Set(pending.map((g) => g.source));
  const [HeadIcon, head] = sources.size > 1 ? [Sparkles, "Suggested for you"] : sources.has("notes") ? [NotebookPen, "From your notes"] : [Mail, "From your email"];

  const accept = (g: Suggestion) => {
    const out: { taskId?: string } = {};
    // Make room (if ticked): re-plan against the latest state, so it moves exactly what the card said unless something changed.
    const plan = keep.has(g.id) ? null : planFor(g);
    const moves = plan?.kind === "make-room" ? plan.moves.map((m) => ({ id: m.task.id, due: m.to })) : [];
    upd((s) => acceptSuggestion(s, g.id, plan?.kind === "move-it" ? { due: plan.to } : {}, out, moves), "Accept ghost task");
    undoable(`Added “${g.title}”` + (moves.length ? ` · moved ${moves.length} task${moves.length > 1 ? "s" : ""} to make room` : plan?.kind === "move-it" ? ` for ${dateLabel(plan.to)}, the nearest day with room` : ""));
    if (out.taskId) open(out.taskId);
  };
  /** The make-room line on a card: what accepting would do to its day, and the shuffle that fixes it. */
  const room = (g: Suggestion) => {
    const p = planFor(g);
    if (p.kind === "fits") return null;
    const day = dateLabel(p.date), on = !keep.has(g.id);
    if (p.kind === "no-room") return <div className="ghost-room is-full"><Gauge size={13} />{day} would be over capacity by {fmtMin(p.over)}, and no workday in the next four weeks has room.</div>;
    const toggle = () => setKeep((k) => { const n = new Set(k); if (n.has(g.id)) n.delete(g.id); else n.add(g.id); return n; });
    return (
      <label className={`ghost-room ${on ? "is-on" : ""}`} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <input type="checkbox" checked={on} onChange={toggle} />
        <span>
          {p.kind === "make-room"
            ? <>Make room on {day} (over by {fmtMin(p.over)}): move {p.moves.map((m, i) => <span key={m.task.id}>{i > 0 && ", "}<b>{taskRef(m.task) || m.task.title}</b> {m.task.title.length > 34 ? m.task.title.slice(0, 33) + "…" : m.task.title} ({fmtMin(m.minutes)}) → {dateLabel(m.to)}</span>)}</>
            : <>{day} is full (over by {fmtMin(p.over)}): schedule it for <b>{dateLabel(p.to)}</b> instead, the nearest workday with room</>}
        </span>
      </label>
    );
  };
  const decline = (g: Suggestion) => {
    upd((s) => declineSuggestion(s, g.id), "Decline ghost task");
    undoable(`Declined “${g.title}”`);
  };
  const toggleOther = (g: Suggestion) => { setAsking((x) => (x === g.id ? null : g.id)); setDraft(""); };
  const sendOther = (g: Suggestion) => {
    const text = draft.trim();
    if (!text || !ask) return;
    ask(ctxItem.suggestion(g), text); // opens benbot and sends (or puts it in the composer if benbot is mid-reply)
    setAsking(null);
    setDraft("");
  };

  return (
    <section className="ghosts" aria-label="Ghost tasks">
      <button type="button" className="ghosts-head" onClick={() => setShut((x) => !x)} aria-expanded={!shut}>
        <ChevronDown size={14} className={shut ? "is-shut" : ""} />
        <HeadIcon size={14} />{head}
        <span className="ghosts-count">{pending.length} waiting for you</span>
      </button>
      {!shut && pending.map((g) => {
        const acct = g.accountId ? S.accounts.find((a) => a.id === g.accountId) : undefined;
        const tone = g.due ? (g.due < today ? "danger" : g.due === today ? "ok" : "") : "";
        const isOpen = expanded === g.id;
        return (
          <div key={g.id} className={`row ghost ${isOpen ? "is-open" : ""}`} role="button" tabIndex={0}
            onClick={() => setExpanded(isOpen ? null : g.id)} onKeyDown={(e) => { if (e.key === "Enter") setExpanded(isOpen ? null : g.id); }}>
            <span className={`ghost-check pri-${g.pri}`} aria-hidden />
            <div className="row-body">
              <div className="row-title">{g.title}</div>
              {g.why && <div className="row-desc">{g.why}</div>}
              <div className="row-meta">
                <span className="meta ghost-tag">Suggested</span>
                {g.loe && <span className={`meta loe loe-${g.loe}`} data-tip={`Estimated effort ${LOE[g.loe].label} · ${LOE[g.loe].range}`}>{LOE[g.loe].label}</span>}
                {g.due && <span className={`meta ${tone}`}><Calendar size={12} />{dateLabel(g.due)}</span>}
                {g.from && <span className="meta" data-tip={g.subject}>{g.source === "notes" ? <NotebookPen size={12} /> : g.source === "dx" ? <Activity size={12} /> : <Mail size={12} />}{g.from}</span>}
                {acct && <span className="meta tag" style={{ "--dc": acct.color } as CSSProperties}><Building2 size={11} />{acct.name}</span>}
                {g.url && <SmartLinkChip href={g.url}>{g.source === "notes" ? "Open note" : g.source === "dx" ? "Staff Tools" : "Open email"}</SmartLinkChip>}
              </div>
              {room(g)}
              {/* desc is built server-side from escaped text (lib/gmail.ts, lib/notes.ts, lib/dx.ts), never raw email or page HTML */}
              {isOpen && <div className="ghost-desc" onClick={(e) => e.stopPropagation()}><RichEditor value={g.desc} variant="view" /></div>}
              {asking === g.id && (
                <form className="ghost-ask" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}
                  onSubmit={(e) => { e.preventDefault(); sendOther(g); }}>
                  <BenbotIcon size={16} />
                  <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={`Tell Claude what to do with “${g.title}”`}
                    placeholder="Tell Claude what to do with this — split it, draft a reply, file it under a project…"
                    onKeyDown={(e) => { if (e.key === "Escape") setAsking(null); }} />
                  <button type="submit" className="ghost-btn send" disabled={!draft.trim()} data-tip="Send to benbot" data-tip-kbd="↵" aria-label="Send to benbot"><ArrowUp size={14} /></button>
                </form>
              )}
            </div>
            <div className="ghost-actions" onClick={(e) => e.stopPropagation()}>
              <button type="button" className="ghost-btn accept" onClick={() => accept(g)} data-tip="Make it a task"><Check size={14} />Accept</button>
              <button type="button" className="ghost-btn decline" onClick={() => decline(g)} data-tip="Dismiss; it won't be suggested again"><X size={14} />Decline</button>
              {ask && <button type="button" className={`ghost-btn other ${asking === g.id ? "is-on" : ""}`} onClick={() => toggleOther(g)}
                aria-expanded={asking === g.id} data-tip="Ask Claude to do something else with it"><MessageSquareText size={14} />Other</button>}
            </div>
          </div>
        );
      })}
    </section>
  );
}
