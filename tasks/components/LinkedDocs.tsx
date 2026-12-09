"use client";
// "Linked docs" on a task, ticket, account or person: the docs (and Slack channels) linked to it (lib/docs.ts), newest first. Click one to open it in the
// Docs pane; link another by pasting a link or searching the library; unlink with ×. Links are stored on the doc, so this is the
// same link the doc pane shows.
import { useMemo, useState } from "react";
import { ArrowUpRight, Files, Link2, Plus, X } from "lucide-react";
import { DocIcon, addDocByUrl, docMenu, edited, openDoc } from "./docUi";
import { useContextMenu } from "./interact";
import { useAsk } from "./ask";
import { dateLabel, taskRef, type State, type Task } from "@/lib/model";
import { docByUrl, docLabel, docText, docsFor, displayTitle, link, parseDocUrl, subLinks, unlink, updDoc, updatedWord, type LinkType } from "@/lib/docs";

type Upd = (fn: (s: State) => State, label?: string | false) => void;

export default function LinkedDocs({ S, upd, type, id, limit = 8, className = "section" }: { S: State; upd: Upd; type: LinkType; id: string; limit?: number; className?: string }) {
  const docs = useMemo(() => docsFor(S, { [type]: id }), [S, type, id]);
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);
  const shown = all ? docs : docs.slice(0, limit);
  const menu = useContextMenu(), ask = useAsk();
  return (
    <section className={`${className} notes-section linked-docs`}>
      <h3>
        <Files size={15} />Linked docs{docs.length > 0 && <span className="count">{docs.length}</span>}
        <button type="button" className="tbtn ld-add" onClick={() => setAdding((x) => !x)} aria-expanded={adding}><Plus size={13} />Link a doc</button>
      </h3>
      {adding && <DocLinker S={S} upd={upd} type={type} id={id} done={() => setAdding(false)} />}
      {docs.length > 0 && (
        <div className="note-list">
          {shown.map((d) => {
            const l = d.links.find((x) => x.type === type && x.id === id);
            return (
              <div key={d.id} className="note-row ld-row" role="button" tabIndex={0} onClick={() => openDoc(d.id)} onKeyDown={(e) => { if (e.key === "Enter") openDoc(d.id); }}
                onContextMenu={(e) => menu(e, docMenu(d, ask))} data-tip="Open in Docs">
                <DocIcon d={d} />
                <span className="note-body">
                  <span className="note-title">{displayTitle(d)}</span>
                  {d.summary && <span className="note-summary">{d.summary}</span>}
                  <span className="note-meta">
                    {docLabel(d)}{d.date ? <> · {dateLabel(d.date)}</> : d.updated ? <> · {updatedWord(d)} {edited(d.updated)}</> : null}
                    {l?.auto && <> · linked by sync</>}
                  </span>
                </span>
                <span className="ld-tools" onClick={(e) => e.stopPropagation()}>
                  <a className="icon-btn" href={d.url} target="_blank" rel="noreferrer" aria-label="Open in its app" data-tip="Open in its app"><ArrowUpRight size={14} /></a>
                  <button type="button" className="icon-btn" aria-label="Unlink" data-tip="Unlink"
                    onClick={() => upd((s) => updDoc(s, d.id, (x) => unlink(x, { type, id })), "Unlink doc")}><X size={14} /></button>
                </span>
              </div>
            );
          })}
        </div>
      )}
      {docs.length > limit && <button type="button" className="note-more linkish" onClick={() => setAll((x) => !x)}>{all ? "Show fewer" : `${docs.length - limit} more`}</button>}
    </section>
  );
}

/** Paste a link (added to Docs if it's new) or search the library, then link. */
export function DocLinker({ S, upd, type, id, done, autoFocus = true }: { S: State; upd: Upd; type: LinkType; id: string; done: () => void; autoFocus?: boolean }) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const url = parseDocUrl(q) ? q.trim() : "";
  const hits = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t || url) return [];
    return (S.docs ?? []).filter((d) => !d.links.some((l) => l.type === type && l.id === id) && docText(d).toLowerCase().includes(t)).slice(0, 8);
  }, [S.docs, q, url, type, id]);
  const linkIt = (docId: string) => { upd((s) => updDoc(s, docId, (x) => link(x, { type, id })), "Link doc"); done(); };
  const submit = async () => {
    if (url) {
      const have = docByUrl(S, url);
      if (have) return linkIt(have.id);
      setBusy(true);
      const d = await addDocByUrl(url, [{ type, id }]);
      setBusy(false);
      if (d) done();
    } else if (hits[0]) linkIt(hits[0].id);
  };
  return (
    <div className="ld-linker">
      <label className="search"><Link2 size={14} />
        <input autoFocus={autoFocus} value={q} disabled={busy} placeholder="Paste a Confluence, Google Docs/Slides/Sheets or Slack link (canvas, file, channel), or search your docs"
          onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void submit(); } if (e.key === "Escape") { e.stopPropagation(); done(); } }} />
      </label>
      {url && <button type="button" className="tbtn is-active" disabled={busy} onClick={() => void submit()}>{docByUrl(S, url) ? "Link" : busy ? "Adding…" : "Add and link"}</button>}
      <button type="button" className="tbtn" onClick={done}>Cancel</button>
      {q.trim() && !url && (
        <ul className="ld-hits">
          {hits.map((d) => (
            <li key={d.id}><button type="button" onClick={() => linkIt(d.id)}><DocIcon d={d} /><span>{displayTitle(d)}</span><span className="muted">{docLabel(d)}</span></button></li>
          ))}
          {!hits.length && <li className="muted ld-none">No docs match. Paste a link to add one.</li>}
        </ul>
      )}
    </div>
  );
}

/**
 * "Sublinks" on a task: docs linked to any of its subtasks (at any depth) that aren't linked to the task itself, each with the
 * subtask(s) it comes from. Read-only (link and unlink on the subtask). Renders nothing when there are none.
 */
export function SubLinks({ S, task, open, limit = 8 }: { S: State; task: Task; open: (id: string) => void; limit?: number }) {
  const rows = useMemo(() => subLinks(S, task.id), [S, task.id]);
  const [all, setAll] = useState(false);
  const menu = useContextMenu(), ask = useAsk();
  if (!rows.length) return null;
  const shown = all ? rows : rows.slice(0, limit);
  return (
    <section className="section notes-section linked-docs sub-links">
      <h3><Files size={15} />Sublinks<span className="count">{rows.length}</span></h3>
      <div className="note-list">
        {shown.map(({ doc: d, from }) => (
          <div key={d.id} className="note-row ld-row" role="button" tabIndex={0} onClick={() => openDoc(d.id)} onKeyDown={(e) => { if (e.key === "Enter") openDoc(d.id); }}
            onContextMenu={(e) => menu(e, docMenu(d, ask))} data-tip="Open in Docs">
            <DocIcon d={d} />
            <span className="note-body">
              <span className="note-title">{displayTitle(d)}</span>
              {d.summary && <span className="note-summary">{d.summary}</span>}
              <span className="note-meta">
                {docLabel(d)}{d.date ? <> · {dateLabel(d.date)}</> : d.updated ? <> · {updatedWord(d)} {edited(d.updated)}</> : null}
                {" · from "}
                {from.map((s, i) => (
                  <span key={s.id}>{i > 0 && ", "}
                    <button type="button" className="linkish" data-tip="Open subtask" onClick={(e) => { e.stopPropagation(); open(s.id); }}>{taskRef(s) || s.title}</button>
                  </span>
                ))}
              </span>
            </span>
            <span className="ld-tools" onClick={(e) => e.stopPropagation()}>
              <a className="icon-btn" href={d.url} target="_blank" rel="noreferrer" aria-label="Open in its app" data-tip="Open in its app"><ArrowUpRight size={14} /></a>
            </span>
          </div>
        ))}
      </div>
      {rows.length > limit && <button type="button" className="note-more linkish" onClick={() => setAll((x) => !x)}>{all ? "Show fewer" : `${rows.length - limit} more`}</button>}
    </section>
  );
}
