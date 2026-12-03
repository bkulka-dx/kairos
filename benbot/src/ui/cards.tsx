"use client";
// Rich chat components. Each takes the same `data` the model sends to the matching tool, so they can be
// rendered anywhere (not just in the sidebar). Interactive ones take `respond` + `response`.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { ChoicesAnswer, ChoicesData, ContextData, EventData, FilesData, FormAnswer, FormData, FormField, GalleryData, ImageData, StatsData, TicketsData, VideoData } from "./schema";
import { safeUrl } from "../react/markdown";
import { LinkifiedText, SmartLinkChip, SmartLinkIcon } from "./SmartLink";
import {
  IAlert, IBook, ICalendar, ICheck, IChevronLeft, IChevronRight, IDown, IExternal, IFile, IFlat, IPin, ITicket, IUp, IUsers, IX,
} from "../react/icons";

export type RendererProps<D = Record<string, unknown>, A = unknown> = {
  data: D;
  /** The part id (tool_use id). */
  id: string;
  /** Interactive only: the user's answer, once given. */
  response?: A;
  /** Interactive only: send the answer. `summary` is shown as the user's message. Absent when answering isn't possible. */
  respond?: (value: A, summary: string) => void;
};
export type Renderer = (p: RendererProps<any, any>) => ReactNode; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Renderers = Record<string, Renderer>;

const host = (u?: string) => { try { return u ? new URL(u, "http://x").hostname.replace(/^www\./, "") : ""; } catch { return ""; } };
const Ext = ({ href, children, className }: { href?: string; children: ReactNode; className?: string }) => {
  const u = safeUrl(href);
  return u ? <a className={className} href={u} target={/^https?:/.test(u) ? "_blank" : undefined} rel="noopener noreferrer">{children}</a> : <div className={className}>{children}</div>;
};
export const CardTitle = ({ icon, children, extra }: { icon?: ReactNode; children: ReactNode; extra?: ReactNode }) => (
  <div className="bb-card-title">{icon}<span>{children}</span>{extra && <span className="bb-card-extra">{extra}</span>}</div>
);

// ---------- tickets ----------
const toneOf = (s?: string, t?: string) => t ?? (
  /done|closed|resolved|merged|complete|shipped/i.test(s ?? "") ? "good"
    : /block|fail|reject|cancel|incident|overdue/i.test(s ?? "") ? "bad"
      : /progress|review|doing|open|active/i.test(s ?? "") ? "info" : "neutral");

export function Tickets({ data }: RendererProps<TicketsData>) {
  return (
    <div className="bb-card bb-tickets">
      {data.title && <CardTitle icon={<ITicket size={14} />}>{data.title}</CardTitle>}
      {data.items.map((t, i) => (
        <Ext key={i} href={t.url} className="bb-ticket">
          {t.url && <SmartLinkIcon href={t.url} className="bb-ticket-svc" />}
          <span className="bb-ticket-key">{t.key}</span>
          <span className="bb-ticket-main">
            <span className="bb-ticket-title">{t.title}</span>
            {(t.type || t.priority || t.assignee || t.updated) && (
              <span className="bb-meta">{[t.type, t.priority, t.assignee, t.updated].filter(Boolean).join(" · ")}</span>
            )}
          </span>
          {t.status && <span className={`bb-lozenge tone-${toneOf(t.status, t.status_tone)}`}>{t.status}</span>}
        </Ext>
      ))}
    </div>
  );
}

// ---------- choices ----------
// Every choice card ends with an "Other" option whose row is a text box: typing selects it.
export function Choices({ data, response, respond }: RendererProps<ChoicesData, ChoicesAnswer>) {
  const [sel, setSel] = useState<string[]>(response?.selected ?? []);
  const [other, setOther] = useState(response?.other ?? "");
  const otherRef = useRef<HTMLInputElement>(null);
  const locked = !!response || !respond;
  const otherText = other.trim();
  const pick = (id: string) => {
    if (locked) return;
    if (!data.multi) {
      setOther("");
      const o = data.options.find((x) => x.id === id)!;
      respond!({ selected: [id] }, o.label);
      setSel([id]);
      return;
    }
    setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  };
  const submit = () => {
    if (locked) return;
    const labels = data.options.filter((o) => sel.includes(o.id)).map((o) => o.label);
    if (!labels.length && !otherText) return;
    respond!({ selected: sel, ...(otherText && { other: otherText }) }, [...labels, ...(otherText ? [otherText] : [])].join(", "));
  };
  const sendOther = () => { if (!locked && otherText) respond!({ selected: [], other: otherText }, otherText); };
  const count = sel.length + (otherText ? 1 : 0);
  return (
    <div className={`bb-card bb-choices ${locked ? "is-locked" : ""}`}>
      <div className="bb-q">{data.question}</div>
      <div className="bb-opts" role={data.multi ? "group" : "radiogroup"}>
        {data.options.map((o, i) => {
          const on = sel.includes(o.id);
          return (
            <button key={o.id} type="button" className={`bb-opt ${on ? "is-on" : ""}`} disabled={locked && !on}
              role={data.multi ? "checkbox" : "radio"} aria-checked={on} onClick={() => pick(o.id)}>
              <span className="bb-opt-num">{data.multi ? (on ? <ICheck size={12} strokeWidth={3} /> : "") : i + 1}</span>
              <span className="bb-opt-text"><span>{o.label}</span>{o.description && <span className="bb-meta">{o.description}</span>}</span>
            </button>
          );
        })}
        {(!locked || otherText) && (
          <div className={`bb-opt bb-opt-other ${otherText ? "is-on" : ""}`} role={data.multi ? "checkbox" : "radio"} aria-checked={!!otherText}
            onClick={() => otherRef.current?.focus()}>
            <span className="bb-opt-num">{data.multi ? (otherText ? <ICheck size={12} strokeWidth={3} /> : "") : data.options.length + 1}</span>
            <input ref={otherRef} className="bb-opt-input" value={other} disabled={locked} placeholder="Other…" aria-label="Other (type your own answer)"
              onChange={(e) => { setOther(e.target.value); if (!data.multi) setSel([]); }}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (data.multi) submit(); else sendOther(); } }} />
            {!data.multi && !locked && otherText && <button type="button" className="bb-btn primary bb-opt-send" onClick={sendOther}>Send</button>}
          </div>
        )}
      </div>
      {data.multi && !locked && (
        <div className="bb-actions"><button type="button" className="bb-btn primary" disabled={!count} onClick={submit}>Submit{count ? ` (${count})` : ""}</button></div>
      )}
      {response !== undefined && <div className="bb-answered"><ICheck size={12} strokeWidth={3} />Answered</div>}
    </div>
  );
}

// ---------- context ----------
export function ContextCards({ data }: RendererProps<ContextData>) {
  return (
    <div className="bb-card bb-context">
      <CardTitle icon={<IBook size={14} />} extra={`${data.items.length} source${data.items.length === 1 ? "" : "s"}`}>{data.title ?? "Context used"}</CardTitle>
      <div className="bb-context-list">
        {data.items.map((c, i) => (
          <Ext key={i} href={c.url} className="bb-ctx">
            <span className="bb-ctx-icon">{c.url && /^https?:/.test(c.url) ? <SmartLinkIcon href={c.url} /> : <IBook size={13} />}</span>
            <span className="bb-ctx-main">
              <span className="bb-ctx-title">{c.title}</span>
              <span className="bb-meta">{[c.kind, c.source ?? host(c.url)].filter(Boolean).join(" · ")}</span>
              {c.snippet && <span className="bb-ctx-snip">{c.snippet}</span>}
            </span>
            {c.url && <IExternal size={12} className="bb-ctx-ext" />}
          </Ext>
        ))}
      </div>
    </div>
  );
}

// ---------- files ----------
export function FileCards({ data }: RendererProps<FilesData>) {
  return (
    <div className="bb-files">
      {data.items.map((f, i) => <FileCard key={i} {...f} />)}
    </div>
  );
}
export function FileCard({ path, lines, snippet, note, language, action }: FilesData["items"][number] & { action?: string }) {
  const [open, setOpen] = useState(false);
  const name = path.split("/").pop() || path;
  const dir = path.slice(0, path.length - name.length);
  return (
    <div className={`bb-card bb-file ${open ? "is-open" : ""}`}>
      <button type="button" className="bb-file-head" onClick={() => snippet && setOpen(!open)} aria-expanded={snippet ? open : undefined}>
        <IFile size={14} />
        {action && <span className="bb-file-action">{action}</span>}
        <span className="bb-file-name">{name}</span>
        {dir && <span className="bb-file-dir">{dir}</span>}
        {lines && <span className="bb-file-lines">L{lines}</span>}
        {snippet && <IChevronRight size={12} className="bb-chev" />}
      </button>
      {note && <div className="bb-file-note">{note}</div>}
      {open && snippet && <pre className="bb-file-snip"><code className={language ? `language-${language}` : undefined}>{snippet}</code></pre>}
    </div>
  );
}

// ---------- media ----------
export function ImageCard({ data }: RendererProps<ImageData>) {
  const src = safeUrl(data.src, { images: true });
  const [zoom, setZoom] = useState(false);
  if (!src) return <BadMedia what="image" />;
  return (
    <figure className="bb-card bb-media">
      <button type="button" className="bb-img-btn" onClick={() => setZoom(true)} aria-label="Enlarge image"><img src={src} alt={data.alt ?? ""} loading="lazy" /></button>
      {(data.caption || data.link) && <figcaption>{data.caption}{data.link && <> <SmartLinkChip href={data.link} /></>}</figcaption>}
      {zoom && <Lightbox items={[{ src, alt: data.alt, caption: data.caption }]} start={0} close={() => setZoom(false)} />}
    </figure>
  );
}

function embedFor(u: string): string | null {
  try {
    const x = new URL(u);
    const h = x.hostname.replace(/^www\.|^m\./, "");
    if (h === "youtu.be") return `https://www.youtube-nocookie.com/embed/${x.pathname.slice(1)}`;
    if (h === "youtube.com") {
      const id = x.searchParams.get("v") ?? x.pathname.match(/\/(?:embed|shorts|live)\/([^/?]+)/)?.[1];
      return id ? `https://www.youtube-nocookie.com/embed/${id}` : null;
    }
    if (h === "vimeo.com") { const id = x.pathname.match(/\/(\d+)/)?.[1]; return id ? `https://player.vimeo.com/video/${id}` : null; }
    if (h === "loom.com") { const id = x.pathname.match(/\/(?:share|embed)\/([^/?]+)/)?.[1]; return id ? `https://www.loom.com/embed/${id}` : null; }
  } catch {}
  return null;
}
export function VideoCard({ data }: RendererProps<VideoData>) {
  const src = safeUrl(data.src);
  if (!src) return <BadMedia what="video" />;
  const embed = embedFor(src);
  return (
    <figure className="bb-card bb-media">
      {data.title && <CardTitle>{data.title}</CardTitle>}
      <div className="bb-video">
        {embed
          ? <iframe src={embed} title={data.title ?? "Video"} allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" />
          : <video src={src} poster={safeUrl(data.poster, { images: true }) ?? undefined} controls preload="metadata" />}
      </div>
      {data.caption && <figcaption>{data.caption}</figcaption>}
    </figure>
  );
}

export function Gallery({ data }: RendererProps<GalleryData>) {
  const items = data.items.map((x) => ({ ...x, src: safeUrl(x.src, { images: true }) })).filter((x): x is typeof x & { src: string } => !!x.src);
  const [open, setOpen] = useState<number | null>(null);
  if (!items.length) return <BadMedia what="gallery" />;
  const shown = items.slice(0, 6), more = items.length - shown.length;
  return (
    <div className="bb-card bb-gallery-card">
      {data.title && <CardTitle extra={`${items.length} images`}>{data.title}</CardTitle>}
      <div className={`bb-gallery n${Math.min(shown.length, 6)}`}>
        {shown.map((x, i) => (
          <button type="button" key={i} className="bb-thumb" onClick={() => setOpen(i)} aria-label={x.alt || `Image ${i + 1}`}>
            <img src={x.src} alt={x.alt ?? ""} loading="lazy" />
            {i === shown.length - 1 && more > 0 && <span className="bb-more">+{more}</span>}
          </button>
        ))}
      </div>
      {open !== null && <Lightbox items={items} start={open} close={() => setOpen(null)} />}
    </div>
  );
}

export function Lightbox({ items, start, close }: { items: { src: string; alt?: string; caption?: string; link?: string }[]; start: number; close: () => void }) {
  const [i, setI] = useState(start);
  const n = items.length;
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); close(); }
      if (e.key === "ArrowRight") setI((x) => (x + 1) % n);
      if (e.key === "ArrowLeft") setI((x) => (x - 1 + n) % n);
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [n, close]);
  const x = items[i];
  return (
    <div className="bb-lightbox" role="dialog" aria-modal="true" aria-label="Image viewer" onClick={close}>
      <button type="button" className="bb-lb-close" aria-label="Close" onClick={close}><IX size={20} /></button>
      {n > 1 && <button type="button" className="bb-lb-nav prev" aria-label="Previous" onClick={(e) => { e.stopPropagation(); setI((i - 1 + n) % n); }}><IChevronLeft size={24} /></button>}
      <figure onClick={(e) => e.stopPropagation()}>
        <img src={x.src} alt={x.alt ?? ""} />
        {(x.caption || n > 1) && <figcaption>{x.caption}{n > 1 && <span className="bb-lb-count">{i + 1} / {n}</span>}</figcaption>}
      </figure>
      {n > 1 && <button type="button" className="bb-lb-nav next" aria-label="Next" onClick={(e) => { e.stopPropagation(); setI((i + 1) % n); }}><IChevronRight size={24} /></button>}
    </div>
  );
}

const BadMedia = ({ what }: { what: string }) => <div className="bb-card bb-bad"><IAlert size={14} />This {what} has no usable link.</div>;

// ---------- form ----------
const initial = (f: FormField): FormAnswer[string] =>
  f.default ?? (f.type === "checkbox" ? false : f.type === "multiselect" ? [] : "");

export function Form({ data, response, respond }: RendererProps<FormData, FormAnswer>) {
  const [v, setV] = useState<FormAnswer>(() => response ?? Object.fromEntries(data.fields.map((f) => [f.name, initial(f)])));
  const locked = !!response || !respond;
  const missing = data.fields.filter((f) => f.required && (Array.isArray(v[f.name]) ? !(v[f.name] as string[]).length : v[f.name] === "" || v[f.name] === undefined));
  const set = (k: string, x: FormAnswer[string]) => setV((s) => ({ ...s, [k]: x }));
  const submit = () => {
    if (missing.length || locked) return;
    const out: FormAnswer = {};
    for (const f of data.fields) out[f.name] = f.type === "number" && v[f.name] !== "" ? Number(v[f.name]) : v[f.name];
    const summary = data.fields.filter((f) => out[f.name] !== "" && !(Array.isArray(out[f.name]) && !(out[f.name] as string[]).length))
      .map((f) => `${f.label}: ${Array.isArray(out[f.name]) ? (out[f.name] as string[]).join(", ") : typeof out[f.name] === "boolean" ? (out[f.name] ? "Yes" : "No") : out[f.name]}`).join("\n");
    respond!(out, `${data.title}\n${summary}`);
  };
  return (
    <form className={`bb-card bb-form ${locked ? "is-locked" : ""}`} onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <div className="bb-form-head"><div className="bb-q">{data.title}</div>{data.description && <div className="bb-meta">{data.description}</div>}</div>
      <fieldset disabled={locked}>
        {data.fields.map((f) => <Field key={f.name} f={f} value={v[f.name]} set={(x) => set(f.name, x)} />)}
      </fieldset>
      {!locked && <div className="bb-actions"><button className="bb-btn primary" disabled={!!missing.length}>{data.submit_label ?? "Submit"}</button></div>}
      {response !== undefined && <div className="bb-answered"><ICheck size={12} strokeWidth={3} />Submitted</div>}
    </form>
  );
}

const OTHER = "\u0000other";
const CHIP_MAX = 8; // selects with more options than this stay a dropdown

/** An "Other" chip that is its own text box: typing sets the custom value, clearing it unsets it. */
function OtherChip({ value, set, disabled }: { value: string; set: (v: string) => void; disabled?: boolean }) {
  return (
    <label className={`bb-chip bb-chip-other ${value.trim() ? "is-on" : ""}`}>
      {value.trim() && <ICheck size={11} strokeWidth={3} />}
      <input value={value} disabled={disabled} placeholder="Other…" aria-label="Other (type your own)" size={Math.max(6, value.length + 1)}
        onChange={(e) => set(e.target.value)} />
    </label>
  );
}

function Field({ f, value, set }: { f: FormField; value: FormAnswer[string]; set: (v: FormAnswer[string]) => void }) {
  const id = "bbf-" + f.name;
  const label = <label htmlFor={id} className="bb-label">{f.label}{f.required && <span className="bb-req" aria-hidden="true">*</span>}</label>;
  const help = f.help && <div className="bb-help">{f.help}</div>;
  const opts = f.options ?? [];
  const [otherOn, setOtherOn] = useState(() => typeof value === "string" && !!value && !opts.includes(value));
  if (f.type === "checkbox") return (
    <div className="bb-field bb-field-check"><label className="bb-check"><input id={id} type="checkbox" checked={!!value} onChange={(e) => set(e.target.checked)} /><span>{f.label}</span></label>{help}</div>
  );
  if (f.type === "multiselect") {
    const arr = (Array.isArray(value) ? value : []) as string[];
    const known = arr.filter((x) => opts.includes(x));
    const custom = arr.find((x) => !opts.includes(x)) ?? "";
    return (
      <div className="bb-field">{label}
        <div className="bb-chips">{opts.map((o) => (
          <button type="button" key={o} className={`bb-chip ${arr.includes(o) ? "is-on" : ""}`} aria-pressed={arr.includes(o)}
            onClick={() => set(arr.includes(o) ? arr.filter((x) => x !== o) : [...arr, o])}>{arr.includes(o) && <ICheck size={11} strokeWidth={3} />}{o}</button>
        ))}<OtherChip value={custom} set={(t) => set(t ? [...known, t] : known)} /></div>{help}
      </div>
    );
  }
  if (f.type === "select" && opts.length <= CHIP_MAX) {
    const v = String(value ?? "");
    const custom = v && !opts.includes(v) ? v : "";
    return (
      <div className="bb-field">{label}
        <div className="bb-chips" role="radiogroup" aria-label={f.label}>{opts.map((o) => (
          <button type="button" key={o} role="radio" aria-checked={v === o} className={`bb-chip ${v === o ? "is-on" : ""}`}
            onClick={() => set(v === o && !f.required ? "" : o)}>{v === o && <ICheck size={11} strokeWidth={3} />}{o}</button>
        ))}<OtherChip value={custom} set={(t) => set(t)} /></div>{help}
      </div>
    );
  }
  const common = { id, value: String(value ?? ""), placeholder: f.placeholder, required: f.required, onChange: (e: { target: { value: string } }) => set(e.target.value) };
  if (f.type === "select") {
    const v = String(value ?? "");
    return (
      <div className="bb-field">{label}
        <div className="bb-select-other">
          <select id={id} required={f.required} value={otherOn ? OTHER : v}
            onChange={(e) => { const x = e.target.value; setOtherOn(x === OTHER); set(x === OTHER ? "" : x); }}>
            <option value="">Choose…</option>{opts.map((o) => <option key={o}>{o}</option>)}<option value={OTHER}>Other…</option>
          </select>
          {otherOn && <input autoFocus value={v} required={f.required} placeholder="Type your answer" aria-label={`${f.label}: other`} onChange={(e) => set(e.target.value)} />}
        </div>
        {help}
      </div>
    );
  }
  return (
    <div className="bb-field">{label}
      {f.type === "textarea" ? <textarea rows={3} {...common} /> : <input type={f.type === "datetime" ? "datetime-local" : f.type} {...common} />}
      {help}
    </div>
  );
}

// ---------- events ----------
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const dt = (s: string) => new Date(isDay(s) ? s + "T00:00" : s);
export function EventCards({ data }: RendererProps<EventData>) {
  return <div className="bb-events">{data.items.map((e, i) => <EventCard key={i} {...e} />)}</div>;
}
export function EventCard(e: EventData["items"][number]) {
  const s = dt(e.start), en = e.end ? dt(e.end) : null;
  const allDay = e.all_day ?? isDay(e.start);
  const valid = !isNaN(+s);
  const time = !valid ? e.start : allDay ? "All day"
    : `${s.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}${en && !isNaN(+en) ? ` – ${en.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}` : ""}`;
  const loc = e.location?.split("\n")[0];
  const locUrl = loc && safeUrl(loc);
  return (
    <div className="bb-card bb-event">
      <div className="bb-event-date" aria-hidden={!valid}>
        {valid && <><span className="bb-event-mon">{s.toLocaleDateString(undefined, { month: "short" })}</span><span className="bb-event-day">{s.getDate()}</span><span className="bb-event-wd">{s.toLocaleDateString(undefined, { weekday: "short" })}</span></>}
        {!valid && <ICalendar size={18} />}
      </div>
      <div className="bb-event-main">
        <Ext href={e.url} className="bb-event-title">{e.title}</Ext>
        <div className="bb-meta">{[time, e.calendar].filter(Boolean).join(" · ")}</div>
        {loc && <div className="bb-meta bb-ic"><IPin size={12} />{locUrl ? <SmartLinkChip href={locUrl} /> : loc}</div>}
        {!!e.attendees?.length && <div className="bb-meta bb-ic"><IUsers size={12} />{e.attendees.slice(0, 4).join(", ")}{e.attendees.length > 4 ? ` +${e.attendees.length - 4}` : ""}</div>}
        {e.description && <div className="bb-event-desc"><LinkifiedText text={e.description} /></div>}
      </div>
    </div>
  );
}

// ---------- stats ----------
export function Stats({ data }: RendererProps<StatsData>) {
  return (
    <div className="bb-card bb-stats-card">
      {data.title && <CardTitle>{data.title}</CardTitle>}
      <div className="bb-stats" style={{ "--n": Math.min(data.items.length, 4) } as CSSProperties}>
        {data.items.map((s, i) => {
          const tone = s.tone ?? (s.trend === "up" ? "good" : s.trend === "down" ? "bad" : "neutral");
          const T = s.trend === "up" ? IUp : s.trend === "down" ? IDown : s.trend === "flat" ? IFlat : null;
          return (
            <div key={i} className="bb-stat">
              <div className="bb-stat-label">{s.label}</div>
              <div className="bb-stat-value">{s.value}</div>
              {(s.delta || T) && <div className={`bb-stat-delta tone-${tone}`}>{T && <T size={12} />}{s.delta}</div>}
              {s.hint && <div className="bb-meta">{s.hint}</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export const builtinRenderers: Renderers = {
  tickets: Tickets, choices: Choices, context: ContextCards, files: FileCards, image: ImageCard,
  video: VideoCard, gallery: Gallery, form: Form, event: EventCards, stats: Stats,
};

/** Shown for a kind with no renderer (e.g. an app component used in another app). */
export function UnknownCard({ kind, data }: { kind: string; data: unknown }) {
  const text = useMemo(() => JSON.stringify(data, null, 2), [data]);
  return <div className="bb-card"><CardTitle>{kind}</CardTitle><pre className="bb-pre">{text}</pre></div>;
}
