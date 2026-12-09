"use client";
// Analysis: the saved write-ups from /investigate-ticket and /dx-analyst runs (MCP save_analysis), in their own section on a
// task or ticket. On a task, its linked tickets' analyses are listed with its own, newest first; the latest one starts open.
// Each can be reopened in a new benbot chat for follow-ups. DX terms, people, accounts, tasks, tickets, docs and links in
// it show hover cards (lib/mentions.ts, components/HoverCards.tsx).
import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Copy, SearchCheck, Trash2 } from "lucide-react";
import { BenbotIcon } from "benbot/react";
import { IconButton } from "./ui";
import { ctxItem, useAsk } from "./ask";
import { dialog } from "./Feedback";
import { copy } from "./interact";
import { useHoverCards } from "./HoverCards";
import { untrustedMdToHtml } from "@/lib/markdown";
import { tagMentions } from "@/lib/mentions";
import { DX_GLOSSARY } from "@/lib/dxGlossary";
import { useAutoGloss } from "@/lib/useAutoGloss";
import { plain, type Analysis, type State, type Task, type Ticket } from "@/lib/model";

type Upd = (fn: (s: State) => State, label?: string | false) => void;
type Row = { a: Analysis; ticket?: Ticket };

const stamp = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export default function Analyses({ S, upd, task, ticket, autoGloss = false }: { S: State; upd: Upd; task?: Task; ticket?: Ticket; autoGloss?: boolean }) {
  const tickets = ticket ? [ticket] : (task?.tickets ?? []).map((id) => S.tickets.find((x) => x.id === id)).filter((x): x is Ticket => !!x);
  const rows: Row[] = [
    ...(task?.analyses ?? []).map((a) => ({ a })),
    ...tickets.flatMap((t) => (t.analyses ?? []).map((a) => ({ a, ticket: t }))),
  ].sort((x, y) => y.a.at - x.a.at);
  const ask = useAsk();
  const hover = useHoverCards(S);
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
                  {ask && <IconButton label="Ask benbot about this" onClick={() => ask(ctxItem.analysis(r.a), undefined, { fresh: true })}><BenbotIcon size={13} /></IconButton>}
                  <IconButton label="Copy as Markdown" onClick={() => copy(r.a.md)}><Copy size={13} /></IconButton>
                  <IconButton label="Delete analysis" className="danger" onClick={() => del(r)}><Trash2 size={13} /></IconButton>
                </span>
              </div>
              {isOpen && <AnalysisBody md={r.a.md} S={S} autoGloss={autoGloss} handlers={hover.handlers} />}
            </li>
          );
        })}
      </ol>
      {hover.card}
    </section>
  );
}

/** Its own component so useAutoGloss (a hook) can be called once per open analysis, not inside the rows.map above. */
function AnalysisBody({ md, S, autoGloss, handlers }: { md: string; S: State; autoGloss: boolean; handlers: ReturnType<typeof useHoverCards>["handlers"] }) {
  const base = useMemo(() => untrustedMdToHtml(md), [md]);
  const text = useMemo(() => plain(base), [base]);
  const extra = useAutoGloss(text, autoGloss);
  const html = useMemo(() => tagMentions(base, S, extra.length ? [...DX_GLOSSARY, ...extra] : DX_GLOSSARY), [base, S, extra]);
  return <article className="doc-render analysis-body" {...handlers} dangerouslySetInnerHTML={{ __html: html }} />;
}
