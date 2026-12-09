"use client";
// Hover cards for mentions tagged by lib/mentions.ts (`data-hover="kind:id"`): one card component per kind — a DX
// glossary term, a person, an account, a task, a ticket, a tracked doc, or any web link. `useHoverCards()` returns
// handlers for the container and the card to render; the card stays open while the pointer is on it, so its buttons work.
// Keyboard: focusing a mention shows its card; Esc hides it.
import { useContext, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BookOpenText, Building2, CalendarDays, CheckCircle2, Circle, ExternalLink, Mail, Ticket as TicketIcon } from "lucide-react";
import { SmartLinkContext, SmartLinkIcon, describeLink, useLinkTitle } from "benbot/react";
import { Avatar } from "./PersonChip";
import { useInspect } from "./inspect";
import { DocIcon, edited, openDoc } from "./docUi";
import { glossaryTerm } from "@/lib/dxGlossary";
import { parseHover, type MentionKind } from "@/lib/mentions";
import { DOC_TYPES, docLabel, displayTitle } from "@/lib/docs";
import { HEALTH, TICKET_PHASES, TICKET_SOURCES, money, taskRef, ticketPhase, type State } from "@/lib/model";

const SHOW_DELAY = 220, HIDE_DELAY = 160;
const clip = (s: string, n: number) => { const t = s.replace(/[#*_`>\[\]]/g, "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };

type Hover = { kind: MentionKind; id: string; el: HTMLElement; key: number };

/** `activateOnClick: false` (for text that's still being edited, e.g. a task description) keeps hover cards for
 * information but leaves click alone, so clicking a mention places the cursor instead of navigating away. The card's
 * own "Open" button is still a deliberate way to go there. */
export function useHoverCards(S: State, { activateOnClick = true }: { activateOnClick?: boolean } = {}) {
  const [hover, setHover] = useState<Hover | null>(null);
  const showT = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hideT = useRef<ReturnType<typeof setTimeout>>(undefined);
  const seq = useRef(0);
  const cur = useRef<HTMLElement | null>(null);
  const inspect = useInspect();
  const { openRef } = useContext(SmartLinkContext);
  /** A click (or Enter) on a tagged entity mention (not a link: links keep their own click) opens it. */
  const activate = (e: MouseEvent | ReactKeyboardEvent) => {
    if (!activateOnClick) return;
    const el = target(e);
    const h = el && el.tagName !== "A" ? parseHover(el.getAttribute("data-hover")) : null;
    if (!h) return;
    const go = h.kind === "person" ? () => inspect.person(h.id) : h.kind === "task" ? () => inspect.task(h.id)
      : h.kind === "ticket" ? () => inspect.ticket(h.id) : h.kind === "account" && openRef ? () => openRef({ type: "account", id: h.id }) : null;
    if (!go) return;
    e.preventDefault();
    clearTimeout(showT.current); cur.current = null; setHover(null);
    go();
  };

  const cancelHide = () => clearTimeout(hideT.current);
  const hideSoon = () => { clearTimeout(showT.current); cancelHide(); hideT.current = setTimeout(() => { cur.current = null; setHover(null); }, HIDE_DELAY); };
  const open = (el: HTMLElement, delay: number) => {
    const h = parseHover(el.getAttribute("data-hover"));
    if (!h) return;
    cancelHide();
    if (cur.current === el) return;
    clearTimeout(showT.current);
    cur.current = el;
    showT.current = setTimeout(() => { if (cur.current === el && el.isConnected) setHover({ ...h, el, key: ++seq.current }); }, delay);
  };
  const target = (e: { target: EventTarget }) => (e.target instanceof Element ? e.target.closest<HTMLElement>("[data-hover]") : null);

  useEffect(() => {
    if (!hover) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { cur.current = null; setHover(null); } };
    const gone = () => { cur.current = null; setHover(null); };
    document.addEventListener("keydown", esc, true);
    window.addEventListener("scroll", gone, true);
    return () => { document.removeEventListener("keydown", esc, true); window.removeEventListener("scroll", gone, true); };
  }, [hover]);
  useEffect(() => () => { clearTimeout(showT.current); clearTimeout(hideT.current); }, []);

  const handlers = {
    onPointerOver: (e: PointerEvent) => { if (e.pointerType === "touch") return; const el = target(e); if (el) open(el, SHOW_DELAY); },
    onPointerOut: (e: PointerEvent) => {
      const el = target(e);
      if (el && !(e.relatedTarget instanceof Node && el.contains(e.relatedTarget))) hideSoon();
    },
    onFocus: (e: FocusEvent) => { const el = target(e); if (el && el.matches(":focus-visible")) open(el, 0); },
    onBlur: (e: FocusEvent) => { if (target(e)) hideSoon(); },
    onClick: activate,
    onKeyDown: (e: ReactKeyboardEvent) => { if (e.key === "Enter") activate(e); },
  };
  const card = hover && (
    <CardShell key={hover.key} anchor={hover.el} onEnter={cancelHide} onLeave={hideSoon}>
      <CardFor S={S} h={hover} />
    </CardShell>
  );
  return { handlers, card };
}

function CardShell({ anchor, children, onEnter, onLeave }: { anchor: HTMLElement; children: ReactNode; onEnter: () => void; onLeave: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; below: boolean } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const a = anchor.getBoundingClientRect(), c = el.getBoundingClientRect(), pad = 8;
    const below = a.bottom + 8 + c.height <= window.innerHeight - pad || a.top - 8 - c.height < pad;
    const left = Math.max(pad, Math.min(a.left, window.innerWidth - pad - c.width));
    setPos({ left, top: below ? a.bottom + 6 : a.top - 6 - c.height, below });
  }, [anchor]);
  return createPortal(
    <div ref={ref} className={`hcard ${pos?.below === false ? "is-above" : ""}`} role="tooltip"
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: 0, visibility: "hidden" }}
      onPointerEnter={onEnter} onPointerLeave={onLeave}>
      {children}
    </div>, document.body);
}

function CardFor({ S, h }: { S: State; h: Hover }) {
  switch (h.kind) {
    case "gloss": return <GlossaryCard id={h.id} />;
    case "person": return <PersonCard S={S} id={h.id} />;
    case "account": return <AccountCard S={S} id={h.id} />;
    case "task": return <TaskCard S={S} id={h.id} />;
    case "ticket": return <TicketCard S={S} id={h.id} />;
    case "doc": return <DocCard S={S} id={h.id} />;
    case "link": return <LinkCard href={h.el.getAttribute("href") ?? ""} text={h.el.textContent ?? ""} />;
  }
}

const Missing = ({ what }: { what: string }) => <div className="hcard-body muted">This {what} is no longer in Tasks.</div>;
const Head = ({ icon, kicker, title }: { icon: ReactNode; kicker: ReactNode; title: ReactNode }) => (
  <div className="hcard-head">{icon}<div className="hcard-titles"><span className="hcard-kicker">{kicker}</span><strong>{title}</strong></div></div>
);
const Act = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => <button type="button" className="hcard-act" onClick={onClick}>{children}</button>;

function GlossaryCard({ id }: { id: string }) {
  const g = glossaryTerm(id);
  if (!g) return null;
  return (
    <div className="hcard-gloss">
      <Head icon={<span className="hcard-ic gloss"><BookOpenText size={14} /></span>} kicker="DX concept" title={g.title} />
      <p className="hcard-body">{g.def}</p>
    </div>
  );
}

function PersonCard({ S, id }: { S: State; id: string }) {
  const inspect = useInspect();
  const p = S.people.find((x) => x.id === id);
  if (!p) return <Missing what="person" />;
  const acct = p.accountId ? S.accounts.find((a) => a.id === p.accountId) : undefined;
  const open = S.tasks.filter((t) => !t.done && t.people?.includes(p.id)).length;
  const boss = p.managerId ? S.people.find((x) => x.id === p.managerId) : undefined;
  return (
    <>
      <div className="hcard-head"><Avatar p={p} size={34} /><div className="hcard-titles"><strong>{p.name}</strong><span className="hcard-kicker">{[p.role, p.company || acct?.name].filter(Boolean).join(" · ") || "Person"}</span></div></div>
      <dl className="hcard-facts">
        {p.email && <><dt>Email</dt><dd>{p.email}</dd></>}
        {boss && <><dt>Reports to</dt><dd>{boss.name}</dd></>}
        <dt>Open tasks</dt><dd>{open}</dd>
      </dl>
      {p.notes && <p className="hcard-body">{clip(p.notes.replace(/<[^>]+>/g, " "), 180)}</p>}
      <div className="hcard-acts">
        <Act onClick={() => inspect.person(p.id)}>Open</Act>
        {p.email && <Act onClick={() => { location.href = `mailto:${p.email}`; }}><Mail size={12} />Email</Act>}
      </div>
    </>
  );
}

function AccountCard({ S, id }: { S: State; id: string }) {
  const { openRef } = useContext(SmartLinkContext);
  const a = S.accounts.find((x) => x.id === id);
  if (!a) return <Missing what="account" />;
  const h = HEALTH[a.health];
  const open = S.tasks.filter((t) => !t.done && t.accountId === a.id).length;
  const tickets = S.tickets.filter((t) => t.accountId === a.id && t.status === "open").length;
  return (
    <>
      <Head icon={<span className="hcard-ic" style={{ color: a.color }}><Building2 size={14} /></span>} kicker={<><span className="hcard-dot" style={{ background: h.color }} />{h.label}{a.tier ? ` · ${a.tier}` : ""}</>} title={a.name} />
      <dl className="hcard-facts">
        {a.arr != null && <><dt>ARR</dt><dd>{money(a.arr)}</dd></>}
        {a.renewal && <><dt>Renewal</dt><dd>{a.renewal}</dd></>}
        <dt>Open</dt><dd>{open} task{open === 1 ? "" : "s"} · {tickets} ticket{tickets === 1 ? "" : "s"}</dd>
        {a.dx && <><dt>DX</dt><dd>{a.dx.staffId ? "Linked" : "Not linked"}</dd></>}
      </dl>
      {openRef && <div className="hcard-acts"><Act onClick={() => openRef({ type: "account", id: a.id })}>Open account</Act></div>}
    </>
  );
}

function TaskCard({ S, id }: { S: State; id: string }) {
  const inspect = useInspect();
  const t = S.tasks.find((x) => x.id === id);
  if (!t) return <Missing what="task" />;
  const proj = t.projId ? S.projects.find((p) => p.id === t.projId) : undefined;
  const acct = t.accountId ? S.accounts.find((a) => a.id === t.accountId) : undefined;
  return (
    <>
      <Head icon={<span className="hcard-ic">{t.done ? <CheckCircle2 size={14} /> : <Circle size={14} />}</span>}
        kicker={[taskRef(t), t.meeting ? "Meeting" : `P${t.pri}`, t.done ? "Done" : null].filter(Boolean).join(" · ")} title={t.title} />
      <dl className="hcard-facts">
        {t.due && <><dt>Due</dt><dd><CalendarDays size={11} /> {t.due}</dd></>}
        {(proj || !t.projId) && <><dt>Project</dt><dd>{proj?.name ?? "Inbox"}</dd></>}
        {acct && <><dt>Account</dt><dd>{acct.name}</dd></>}
      </dl>
      {t.desc && <p className="hcard-body">{clip(t.desc.replace(/<[^>]+>/g, " "), 180)}</p>}
      <div className="hcard-acts"><Act onClick={() => inspect.task(t.id)}>Open</Act></div>
    </>
  );
}

function TicketCard({ S, id }: { S: State; id: string }) {
  const inspect = useInspect();
  const { openExternal } = useContext(SmartLinkContext);
  const t = S.tickets.find((x) => x.id === id);
  if (!t) return <Missing what="ticket" />;
  const ph = TICKET_PHASES[ticketPhase(t)];
  const acct = (t.accountId && S.accounts.find((a) => a.id === t.accountId)?.name) || t.accountName;
  return (
    <>
      <Head icon={<span className="hcard-ic"><TicketIcon size={14} /></span>}
        kicker={<>{TICKET_SOURCES[t.source]}{/^[A-Z][A-Z0-9]+-\d+$/.test(t.key) ? ` ${t.key}` : ""} · <span className="hcard-dot" style={{ background: ph.color }} />{ph.label}</>} title={t.title} />
      <dl className="hcard-facts">
        {acct && <><dt>Account</dt><dd>{acct}</dd></>}
        {t.requester && <><dt>Requester</dt><dd>{t.requester}</dd></>}
        {t.owner && <><dt>Owner</dt><dd>{t.owner}</dd></>}
        {t.openedOn && <><dt>Opened</dt><dd>{t.openedOn}</dd></>}
      </dl>
      {t.summary && <p className="hcard-body">{clip(t.summary, 200)}</p>}
      <div className="hcard-acts">
        <Act onClick={() => inspect.ticket(t.id)}>Open</Act>
        {t.url && <Act onClick={() => (openExternal ? openExternal(t.url!) : window.open(t.url, "_blank", "noopener"))}><ExternalLink size={12} />{TICKET_SOURCES[t.source] === "Jira" ? "Jira" : "Source"}</Act>}
      </div>
    </>
  );
}

function DocCard({ S, id }: { S: State; id: string }) {
  const { openExternal } = useContext(SmartLinkContext);
  const d = S.docs?.find((x) => x.id === id);
  if (!d) return <Missing what="doc" />;
  const when = edited(d.date ?? d.updated);
  return (
    <>
      <Head icon={<span className="hcard-ic"><DocIcon d={d} /></span>} kicker={[d.kind ? docLabel(d) : DOC_TYPES[d.app].label, d.date ?? (when && `edited ${when}`)].filter(Boolean).join(" · ")} title={displayTitle(d)} />
      {d.owner && <dl className="hcard-facts"><dt>Owner</dt><dd>{d.owner}</dd><dt>Linked to</dt><dd>{d.links.length} item{d.links.length === 1 ? "" : "s"}</dd></dl>}
      {d.summary && <p className="hcard-body">{clip(d.summary, 220)}</p>}
      <div className="hcard-acts">
        <Act onClick={() => openDoc(d.id)}>Open in Docs</Act>
        <Act onClick={() => (openExternal ? openExternal(d.url) : window.open(d.url, "_blank", "noopener"))}><ExternalLink size={12} />{DOC_TYPES[d.app].label.split(" ")[0]}</Act>
      </div>
    </>
  );
}

function LinkCard({ href, text }: { href: string; text: string }) {
  const { openExternal } = useContext(SmartLinkContext);
  const s = describeLink(href, text);
  const fetched = useLinkTitle(href, !!s);
  if (!s) return null;
  let where = href;
  try { const u = new URL(href); where = u.hostname.replace(/^www\./, "") + (u.pathname === "/" ? "" : decodeURI(u.pathname)); } catch {}
  const title = fetched || s.label;
  return (
    <>
      <Head icon={<span className="hcard-ic"><SmartLinkIcon href={href} /></span>} kicker={s.serviceName} title={title} />
      <p className="hcard-body hcard-url">{clip(where, 90)}</p>
      <div className="hcard-acts"><Act onClick={() => (openExternal ? openExternal(href) : window.open(href, "_blank", "noopener"))}><ExternalLink size={12} />Open link</Act></div>
    </>
  );
}
