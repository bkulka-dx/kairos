"use client";
// Analysis: the saved write-ups from /investigate-ticket and /dx-analyst runs (MCP save_analysis), in their own section on a
// task or ticket. On a task, its linked tickets' analyses are listed with its own, newest first; the latest one starts open.
import { useState } from "react";
import { ChevronDown, ChevronRight, Copy, SearchCheck, Trash2 } from "lucide-react";
import { IconButton } from "./ui";
import { dialog } from "./Feedback";
import { copy } from "./interact";
import { untrustedMdToHtml } from "@/lib/markdown";
import type { Analysis, State, Task, Ticket } from "@/lib/model";

type Upd = (fn: (s: State) => State, label?: string | false) => void;
type Row = { a: Analysis; ticket?: Ticket };

const stamp = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export default function Analyses({ S, upd, task, ticket }: { S: State; upd: Upd; task?: Task; ticket?: Ticket }) {
  const tickets = ticket ? [ticket] : (task?.tickets ?? []).map((id) => S.tickets.find((x) => x.id === id)).filter((x): x is Ticket => !!x);
  const rows: Row[] = [
    ...(task?.analyses ?? []).map((a) => ({ a })),
    ...tickets.flatMap((t) => (t.analyses ?? []).map((a) => ({ a, ticket: t }))),
  ].sort((x, y) => y.a.at - x.a.at);
  const [open, setOpen] = useState<Set<string>>(() => new Set(rows[0] ? [rows[0].a.id] : []));
  if (!rows.length) return null;

  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const del = async ({ a, ticket: tk }: Row) => {
    if (!(await dialog.confirm(`Delete the analysis “${a.title}”?`, { okLabel: "Delete", danger: true }))) return;
    const drop = (xs?: Analysis[]) => { const n = (xs ?? []).filter((x) => x.id !== a.id); return n.length ? n : undefined; };
    upd((s) => tk
      ? { ...s, tickets: s.tickets.map((x) => (x.id === tk.id ? { ...x, analyses: drop(x.analyses) } : x)) }
      : { ...s, tasks: s.tasks.map((x) => (x.id === task?.id ? { ...x, analyses: drop(x.analyses) } : x)) }, "Delete analysis");
  };

  return (
    <section className="section analyses">
      <h3><SearchCheck size={15} />Analysis<span className="count">{rows.length}</span></h3>
      <ol className="analysis-list">
        {rows.map((r) => {
          const isOpen = open.has(r.a.id);
          return (
            <li key={r.a.id} className="analysis">
              <div className="analysis-head">
                <button type="button" className="analysis-toggle" onClick={() => toggle(r.a.id)} aria-expanded={isOpen}>
                  {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <strong>{r.a.title}</strong>
                </button>
                <span className="analysis-meta">
                  {stamp(r.a.at)}
                  {r.a.confidence && <> · {r.a.confidence[0].toUpperCase() + r.a.confidence.slice(1)} confidence</>}
                  {!ticket && r.ticket && <> · on ticket</>}
                </span>
                <span className="comment-tools">
                  <IconButton label="Copy as Markdown" onClick={() => copy(r.a.md)}><Copy size={13} /></IconButton>
                  <IconButton label="Delete analysis" className="danger" onClick={() => del(r)}><Trash2 size={13} /></IconButton>
                </span>
              </div>
              {isOpen && <article className="doc-render analysis-body" dangerouslySetInnerHTML={{ __html: untrustedMdToHtml(r.a.md) }} />}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
