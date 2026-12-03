"use client";
import { useState } from "react";
import { ArrowDown, ArrowUp, ChevronRight, Copy, ListTodo, Pencil, Search, Tag, Trash2 } from "lucide-react";
import { copy, useContextMenu } from "./interact";
import { askItems, ctxItem, useAsk } from "./ask";
import { IconButton, Tile } from "./ui";
import { dialog } from "./Feedback";
import { allTags, normTag, type State } from "@/lib/model";

type Props = {
  S: State; open: (tag: string) => void;
  rename: (from: string, to: string) => void; remove: (tag: string) => void;
};
type Col = "name" | "open" | "total" | "people" | "projects" | "last";
type Row = { tag: string; open: number; total: number; people: number; projects: string[]; last: number };

const COLS: [Col, string][] = [["name", "Tag"], ["open", "Open"], ["total", "Tasks"], ["people", "People"], ["projects", "Project defaults"], ["last", "Last used"]];

/** Data browser for tags: usage counts per tag, rename/merge in place, delete everywhere. */
export default function TagsManager({ S, open, rename, remove }: Props) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ col: Col; desc: boolean }>({ col: "open", desc: true });
  const menu = useContextMenu();
  const ask = useAsk();

  const tags = [...new Set([...allTags(S), ...S.projects.flatMap((p) => p.tags ?? [])])];
  const rows: Row[] = tags.map((tag) => {
    const ts = S.tasks.filter((t) => t.tags?.includes(tag));
    return {
      tag, open: ts.filter((t) => !t.done).length, total: ts.length,
      people: S.people.filter((p) => p.tags?.includes(tag)).length,
      projects: S.projects.filter((p) => p.tags?.includes(tag)).map((p) => p.name),
      last: Math.max(0, ...ts.map((t) => Math.max(t.created ?? 0, t.doneAt ?? 0))),
    };
  });
  const ql = q.trim().toLowerCase().replace(/^[#+]/, "");
  const val = (r: Row, c: Col) => (c === "name" ? r.tag : c === "projects" ? r.projects.length : r[c]);
  const list = rows.filter((r) => !ql || r.tag.includes(ql)).sort((a, b) => {
    const x = val(a, sort.col), y = val(b, sort.col);
    const d = typeof x === "string" ? x.localeCompare(y as string) : x - (y as number);
    return (sort.desc ? -d : d) || a.tag.localeCompare(b.tag);
  });

  const doRename = (from: string, raw: string) => {
    const to = normTag(raw);
    if (!to || to === from) return false;
    if (tags.includes(to)) {
      dialog.confirm(`Merge #${from} into #${to}?`, { body: `Everything tagged #${from} will be tagged #${to} instead.`, okLabel: "Merge" })
        .then((ok) => ok && rename(from, to));
      return false; // keep the old name in the cell until confirmed
    }
    rename(from, to);
    return true;
  };
  const promptRename = async (tag: string) => {
    const v = await dialog.prompt(`Rename #${tag}`, { value: tag, okLabel: "Rename" });
    if (v) doRename(tag, v);
  };
  const del = async (r: Row) => {
    const where = [r.total && `${r.total} task${r.total > 1 ? "s" : ""}`, r.people && `${r.people} ${r.people > 1 ? "people" : "person"}`, r.projects.length && `${r.projects.length} project default${r.projects.length > 1 ? "s" : ""}`].filter(Boolean).join(", ");
    if (await dialog.confirm(`Delete #${r.tag}?`, { body: where ? `It will be removed from ${where}.` : undefined, okLabel: "Delete", danger: true })) remove(r.tag);
  };
  const when = (ms: number) => (ms ? new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—");

  return (
    <div className="accounts tags-page">
      <div className="toolbar">
        <label className="search"><Search size={14} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tags…" aria-label="Search tags" /></label>
        <span className="muted" style={{ marginLeft: "auto", fontSize: 13 }}>{list.length} of {rows.length}</span>
      </div>

      {list.length ? (
        <div className="acct-table" role="table" aria-label="Tags">
          <div className="acct-row tags-row acct-th" role="row">
            {COLS.map(([c, l]) => (
              <button key={c} type="button" className={`th-sort ${sort.col === c ? "is-on" : ""}`} aria-sort={sort.col === c ? (sort.desc ? "descending" : "ascending") : undefined}
                onClick={() => setSort((s) => ({ col: c, desc: s.col === c ? !s.desc : c !== "name" }))}>
                {l}{sort.col === c && (sort.desc ? <ArrowDown size={11} /> : <ArrowUp size={11} />)}
              </button>
            ))}
            <span />
          </div>
          {list.map((r) => (
            <div key={r.tag} className="acct-row tags-row" role="row" onContextMenu={(e) => menu(e, [
              { heading: `#${r.tag} · ${r.open} open` },
              { label: "View tasks", icon: <ListTodo size={14} />, onSelect: () => open(r.tag) },
              ...askItems(ask, ctxItem.tag(r.tag)),
              { label: "Rename…", icon: <Pencil size={14} />, onSelect: () => promptRename(r.tag) },
              { label: "Copy tag", icon: <Copy size={14} />, onSelect: () => copy("#" + r.tag) },
              "sep",
              { label: "Delete tag", icon: <Trash2 size={14} />, danger: true, onSelect: () => del(r) },
            ])}>
              <span className="acct-name"><Tag size={13} className="muted" />
                <input key={r.tag} defaultValue={r.tag} aria-label={`Rename #${r.tag}`} className="cell cell-name"
                  onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.currentTarget.value = r.tag; e.currentTarget.blur(); } }}
                  onBlur={(e) => { if (!doRename(r.tag, e.target.value)) e.target.value = r.tag; }} />
              </span>
              <span className="num">{r.open || <span className="muted">0</span>}</span>
              <span className="num">{r.total || <span className="muted">0</span>}</span>
              <span className="num">{r.people || <span className="muted">0</span>}</span>
              <span className="tags-projects" data-tip={r.projects.join(" · ") || undefined}>{r.projects.join(", ") || <span className="muted">—</span>}</span>
              <span className="muted">{when(r.last)}</span>
              <span className="tags-actions">
                <button type="button" className="tbtn people-tasks" onClick={() => open(r.tag)} data-tip="View tasks"><ChevronRight size={13} /></button>
                <IconButton label={`Delete #${r.tag}`} className="danger" onClick={() => del(r)}><Trash2 size={13} /></IconButton>
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty"><Tile color="#9f8fef" size={52}><Tag size={24} /></Tile>
          <p>{rows.length ? "No tags match." : <>No tags yet. Type <kbd>+tag</kbd> when adding a task to create one.</>}</p>
        </div>
      )}
    </div>
  );
}
