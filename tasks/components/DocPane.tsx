"use client";
// The doc pane on the Docs page: a slim details column (type, source, kind, dates, owner, summary, linked tasks / tickets / accounts /
// people with add and remove) and a large view of the doc. Confluence pages, Docs, canvases and files show their content (cached
// by the syncs, lib/docContent.ts), rendered as untrusted Markdown; Slides show the outline with speaker notes, or the deck
// embedded; Sheets show the first rows of each read tab, or the sheet embedded. Embeds load in the browser with your Google login.
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { ArrowLeft, ArrowUpRight, Building2, Link2, Plus, RefreshCw, Search, StickyNote, Ticket as TicketIcon, Trash2, UserRound, X, CircleCheck, ListChecks, Link as LinkIcon } from "lucide-react";
import { useInspect } from "./inspect";
import { pickTask } from "./TaskPicker";
import { dialog } from "./Feedback";
import { APP_COLOR, DocIcon, ago, appIcon, docMenu, edited, readDocsNow } from "./docUi";
import { useContextMenu, useDropdown } from "./interact";
import { askItems, ctxItem, useAsk } from "./ask";
import { BenbotIcon } from "benbot/react";
import { dateLabel, taskRef, type State } from "@/lib/model";
import { untrustedMdToHtml } from "@/lib/markdown";
import { DOC_TYPES, LINK_LABELS, NOTE_KINDS, displayTitle, link, removeDoc, unlink, updDoc, type Doc, type DocLink, type LinkType } from "@/lib/docs";

type Upd = (fn: (s: State) => State, label?: string | false) => void;
type Content = { markdown: string; at: number; current: boolean } | null;

export default function DocPane({ d, S, upd, close, reading, openAccount, showSynced }: {
  d: Doc; S: State; upd: Upd; close: () => void; reading: boolean; openAccount: (id: string) => void; showSynced: () => void;
}) {
  const [content, setContent] = useState<Content | undefined>(undefined);
  // Content: fetched when the doc (or its version) changes, and again when a read finishes.
  useEffect(() => {
    if (d.app === "gsheet") return;
    let live = true;
    fetch(`/api/docs?content=${encodeURIComponent(d.id)}`, { cache: "no-store" }).then((r) => r.json()).then((r) => { if (live) setContent(r.content ?? null); }).catch(() => live && setContent(null));
    return () => { live = false; };
  }, [d.id, d.app, d.updated, d.version, d.synced]);
  useEffect(() => { setContent(undefined); }, [d.id]);

  const synced = (S.synced ?? []).filter((n) => n.source.app === d.app && n.source.id === d.ref);
  const ask = useAsk(), menu = useContextMenu(), dropdown = useDropdown();
  const benbot = askItems(ask, ctxItem.doc(d))[0];
  const remove = async () => {
    if (!(await dialog.confirm(`Remove “${displayTitle(d)}” from Docs?`, { body: "Its links go too. The document itself is unchanged.", okLabel: "Remove", danger: true }))) return;
    upd((s) => removeDoc(s, d.id), "Remove doc");
    close();
  };

  return (
    <div className="doc-screen">
    <div className="doc-bar">
      <button type="button" className="tbtn doc-back" onClick={close} data-tip="Back to docs" data-tip-kbd="Esc"><ArrowLeft size={14} />Docs</button>
      {benbot && typeof benbot === "object" && "items" in benbot && (
        <button type="button" className="tbtn doc-ask" onClick={(e) => dropdown(e.currentTarget, benbot.items!)} aria-haspopup="menu"><BenbotIcon size={14} />Ask benbot</button>
      )}
    </div>
    <div className="doc-pane" style={{ "--ac": APP_COLOR[d.app] } as CSSProperties}>
      <aside className="doc-details" aria-label="Details">
        <header className="doc-head" onContextMenu={(e) => menu(e, docMenu(d, ask, { open: false }))}>
          <DocIcon d={d} size={16} />
          <h2>{displayTitle(d)}</h2>
        </header>
        <a className="tbtn doc-open" href={d.url} target="_blank" rel="noreferrer">{appIcon(d.app, 13)}Open in {OPEN_IN[d.app]}<ArrowUpRight size={12} /></a>
        <dl className="doc-facts">
          <dt>Type</dt><dd>{DOC_TYPES[d.app].label}</dd>
          {d.kind && <><dt>Kind</dt><dd>{NOTE_KINDS[d.kind]} note <span className="muted">· 📓 Notes</span></dd></>}
          {d.date && <><dt>About</dt><dd>{dateLabel(d.date)}</dd></>}
          {d.updated && <><dt>{d.app === "slackchannel" ? "Last message" : "Edited"}</dt><dd title={new Date(d.updated).toLocaleString()}>{edited(d.updated)}</dd></>}
          {d.owner && <><dt>Owner</dt><dd>{d.owner}</dd></>}
          <dt>Read</dt>
          <dd>{reading ? <span className="muted"><RefreshCw size={11} className="spin" /> reading…</span> : d.synced ? ago(d.synced) : "not yet"}
            {!d.kind && !reading && <button type="button" className="linkish" onClick={() => readDocsNow([d.id])}>Refresh</button>}
          </dd>
          <dt>Added</dt><dd>{ago(d.created)}</dd>
        </dl>
        {d.error && <p className="sn-err">{d.error}</p>}
        {d.summary && <p className="doc-summary">{d.summary}</p>}
        <Links d={d} S={S} upd={upd} openAccount={openAccount} />
        {synced.length > 0 && (
          <p className="doc-synced"><Link2 size={13} />Source of {synced.length} synced doc{synced.length > 1 ? "s" : ""} ·{" "}
            <button type="button" className="linkish" onClick={showSynced}>{synced.reduce((n, x) => n + x.copies.length, 0)} copies</button></p>
        )}
        {d.kind ? <p className="muted doc-note">Edit this note in Confluence. The notes sync keeps it up to date.</p>
          : <button type="button" className="tbtn danger doc-remove" onClick={remove}><Trash2 size={13} />Remove from Docs</button>}
      </aside>
      <section className="doc-view" aria-label="Document">
        <DocView d={d} content={content} reading={reading} />
      </section>
    </div>
    </div>
  );
}

const OPEN_IN = { confluence: "Confluence", gdoc: "Google Docs", gslides: "Google Slides", gsheet: "Google Sheets", canvas: "Slack", slackfile: "Slack", slackchannel: "Slack" } as const;

// ---------- links ----------
const LINK_ICON: Record<LinkType, React.ReactNode> = {
  task: <ListChecks size={12} />, ticket: <TicketIcon size={12} />, account: <Building2 size={12} />, person: <UserRound size={12} />,
};
function Links({ d, S, upd, openAccount }: { d: Doc; S: State; upd: Upd; openAccount: (id: string) => void }) {
  const inspect = useInspect();
  const [adding, setAdding] = useState<Exclude<LinkType, "task"> | null>(null);
  const name = (l: DocLink) => {
    switch (l.type) {
      case "task": { const t = S.tasks.find((x) => x.id === l.id); return t && { label: t.title, pre: taskRef(t), done: t.done }; }
      case "ticket": { const t = S.tickets.find((x) => x.id === l.id); return t && { label: t.title, pre: t.key }; }
      case "account": { const a = S.accounts.find((x) => x.id === l.id); return a && { label: a.name }; }
      case "person": { const p = S.people.find((x) => x.id === l.id); return p && { label: p.name }; }
    }
  };
  const open = (l: DocLink) => (l.type === "task" ? inspect.task(l.id) : l.type === "ticket" ? inspect.ticket(l.id) : l.type === "person" ? inspect.person(l.id) : openAccount(l.id));
  const add = (type: LinkType, id: string) => { upd((s) => updDoc(s, d.id, (x) => link(x, { type, id })), "Link doc"); setAdding(null); };
  const startAdd = async (type: LinkType) => {
    if (type !== "task") return setAdding(type);
    const linked = new Set(d.links.filter((l) => l.type === "task").map((l) => l.id));
    const t = await pickTask(S, { title: `Link “${displayTitle(d)}” to a task`, tasks: S.tasks.filter((x) => !linked.has(x.id)) });
    if (t) add("task", t.id);
  };
  const removed = (d.unlinked ?? []).length;
  return (
    <div className="doc-links">
      <h3>Linked to</h3>
      {(["task", "ticket", "account", "person"] as LinkType[]).map((type) => {
        const ls = d.links.filter((l) => l.type === type).map((l) => ({ l, n: name(l) })).filter((x) => x.n);
        if (!ls.length) return null;
        return (
          <div key={type} className="doc-link-group">
            <span className="doc-link-kind">{LINK_LABELS[type]}s</span>
            <div className="doc-chips">
              {ls.map(({ l, n }) => (
                <span key={l.id} className={`doc-chip ${n!.done ? "is-done" : ""}`}>
                  <button type="button" onClick={() => open(l)} data-tip={l.auto ? "Linked by the sync" : "Linked by hand"}>
                    {LINK_ICON[type]}{n!.pre && <span className="doc-chip-pre">{n!.pre}</span>}<span className="doc-chip-name">{n!.label}</span>
                    {l.auto && <span className="doc-chip-auto">auto</span>}
                  </button>
                  <button type="button" className="doc-chip-x" aria-label={`Unlink ${n!.label}`} data-tip={l.auto ? "Unlink (the sync won't add it back)" : "Unlink"}
                    onClick={() => upd((s) => updDoc(s, d.id, (x) => unlink(x, l)), "Unlink doc")}><X size={11} /></button>
                </span>
              ))}
            </div>
          </div>
        );
      })}
      {!d.links.length && <p className="muted">Nothing yet.</p>}
      {adding ? <EntityPicker S={S} d={d} type={adding} onPick={(id) => add(adding, id)} onCancel={() => setAdding(null)} /> : (
        <div className="doc-add-links">
          <Plus size={12} />
          {(["task", "ticket", "account", "person"] as LinkType[]).map((t) => <button key={t} type="button" className="linkish" onClick={() => void startAdd(t)}>{LINK_LABELS[t]}</button>)}
        </div>
      )}
      {removed > 0 && (
        <p className="muted doc-unlinked">{removed} automatic link{removed > 1 ? "s" : ""} removed by hand ·{" "}
          <button type="button" className="linkish" onClick={() => upd((s) => updDoc(s, d.id, (x) => ({ ...x, unlinked: undefined })), "Restore automatic links")}>let the sync restore</button></p>
      )}
    </div>
  );
}

/** Search tickets, accounts or people to link. */
function EntityPicker({ S, d, type, onPick, onCancel }: { S: State; d: Doc; type: Exclude<LinkType, "task">; onPick: (id: string) => void; onCancel: () => void }) {
  const [q, setQ] = useState("");
  const linked = new Set(d.links.filter((l) => l.type === type).map((l) => l.id));
  const items = useMemo(() => {
    const all = type === "ticket" ? S.tickets.map((t) => ({ id: t.id, label: t.title, sub: [t.key, t.accountName].filter(Boolean).join(" · ") }))
      : type === "account" ? S.accounts.map((a) => ({ id: a.id, label: a.name, sub: a.tier ?? "" }))
      : S.people.map((p) => ({ id: p.id, label: p.name, sub: [p.role, p.company].filter(Boolean).join(" · ") }));
    const t = q.trim().toLowerCase();
    return all.filter((x) => !linked.has(x.id) && (!t || `${x.label} ${x.sub}`.toLowerCase().includes(t))).slice(0, 8);
  }, [S, type, q, linked]);
  return (
    <div className="ld-linker doc-picker">
      <label className="search"><Search size={14} />
        <input autoFocus value={q} placeholder={`Search ${LINK_LABELS[type].toLowerCase()}s`} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && items[0]) onPick(items[0].id); if (e.key === "Escape") { e.stopPropagation(); onCancel(); } }} />
      </label>
      <button type="button" className="tbtn" onClick={onCancel}>Cancel</button>
      <ul className="ld-hits">
        {items.map((x) => <li key={x.id}><button type="button" onClick={() => onPick(x.id)}><span>{x.label}</span>{x.sub && <span className="muted">{x.sub}</span>}</button></li>)}
        {!items.length && <li className="muted ld-none">No matches.</li>}
      </ul>
    </div>
  );
}

// ---------- the view ----------
function DocView({ d, content, reading }: { d: Doc; content: Content | undefined; reading: boolean }) {
  const [embed, setEmbed] = useState(false);
  useEffect(() => setEmbed(false), [d.id]);
  const embedUrl = d.app === "gslides" ? `https://docs.google.com/presentation/d/${d.ref}/embed?start=false&loop=false`
    : d.app === "gsheet" ? `https://docs.google.com/spreadsheets/d/${d.ref}/htmlview?widget=true&headers=false`
    : d.app === "gdoc" ? `https://docs.google.com/document/d/${d.ref}/preview` : "";
  const tabs = embedUrl && (
    <div className="seg doc-seg" role="tablist" aria-label="View">
      <button type="button" role="tab" aria-selected={!embed} className={!embed ? "is-on" : ""} onClick={() => setEmbed(false)}>{d.app === "gslides" ? "Outline" : d.app === "gsheet" ? "Preview" : "Content"}</button>
      <button type="button" role="tab" aria-selected={embed} className={embed ? "is-on" : ""} onClick={() => setEmbed(true)}>Embedded</button>
    </div>
  );
  if (embed && embedUrl) return <>{tabs}<iframe className="doc-embed" src={embedUrl} title={displayTitle(d)} allowFullScreen referrerPolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox" /></>;
  const empty = (what: string) => (
    <div className="empty doc-empty">
      <StickyNote size={28} />
      <p>{reading ? "Reading it from its app…" : what}</p>
      <a className="tbtn" href={d.url} target="_blank" rel="noreferrer"><LinkIcon size={13} />Open it</a>
    </div>
  );
  if (d.app === "gslides") {
    if (!d.outline?.length) return <>{tabs}{empty("No outline yet. Refresh to read it, or view it embedded.")}</>;
    return <>{tabs}<Outline d={d} /></>;
  }
  if (d.app === "gsheet") {
    if (!d.sheets?.length) return <>{tabs}{empty("No preview yet. Refresh to read it, or view it embedded.")}</>;
    return <>{tabs}<SheetPreview d={d} /></>;
  }
  if (content === undefined) return <>{tabs}<p className="muted doc-loading">Loading…</p></>;
  if (!content) return <>{tabs}{empty(d.kind ? "Not cached yet: the notes sync saves it the next time the page changes." : "Not read yet. Refresh to read it.")}</>;
  return <>
    {tabs}
    {!content.current && <p className="muted doc-stale"><CircleCheck size={12} />Saved {ago(content.at)}; the document has changed since.</p>}
    <article className="doc-render" dangerouslySetInnerHTML={{ __html: untrustedMdToHtml(content.markdown) }} />
  </>;
}

function Outline({ d }: { d: Doc }) {
  const [notes, setNotes] = useState(true);
  return (
    <div className="doc-outline">
      <div className="doc-outline-head">
        <span className="muted">{d.outline!.length} slides</span>
        <label className="sn-check"><input type="checkbox" checked={notes} onChange={(e) => setNotes(e.target.checked)} />Speaker notes</label>
      </div>
      <ol>
        {d.outline!.map((s, i) => (
          <li key={i} className="doc-slide">
            <span className="doc-slide-n">{i + 1}</span>
            <div>
              <h4>{s.title || <span className="muted">(untitled slide)</span>}</h4>
              {notes && s.notes && <p className="doc-slide-notes">{s.notes}</p>}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

function SheetPreview({ d }: { d: Doc }) {
  const [tab, setTab] = useState(0);
  useEffect(() => setTab(0), [d.id]);
  const sheets = d.sheets!, cur = sheets[tab] ?? sheets[0];
  const rows = cur.rows ?? [];
  const cols = Math.max(0, ...rows.map((r) => r.length));
  return (
    <div className="doc-sheet">
      <div className="doc-tabs">
        {sheets.map((s, i) => <button key={i} type="button" className={`chip ${i === tab ? "is-on" : ""}`} style={{ "--pc": "var(--fg-2)" } as CSSProperties} onClick={() => setTab(i)}>{s.name}</button>)}
      </div>
      {rows.length ? (
        <div className="doc-table-wrap">
          <table className="doc-table">
            <thead><tr>{Array.from({ length: cols }, (_, j) => <th key={j}>{rows[0][j] ?? ""}</th>)}</tr></thead>
            <tbody>{rows.slice(1).map((r, i) => <tr key={i}>{Array.from({ length: cols }, (_, j) => <td key={j}>{r[j] ?? ""}</td>)}</tr>)}</tbody>
          </table>
          <p className="muted doc-more">First {rows.length} rows. Open it, or view it embedded, for the rest.</p>
        </div>
      ) : <p className="muted">{tab === 0 ? "This tab is empty." : "Only the first tab is previewed. View it embedded, or open it."}</p>}
    </div>
  );
}
