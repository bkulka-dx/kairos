"use client";
// Smart link chips for React (cards, host UI) plus the context that wires them to the host: fetched titles and opening
// app items (ref: links). Chat markdown renders the same markup as HTML (see smartLinkHtml) and uses useSmartLinks().
import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { describeLink, parseRef, type LinkTitleSource } from "../links";

export type SmartLinkContextValue = {
  titles?: LinkTitleSource;
  /** Open an app item from a ref: link. Without it, ref links render as plain chips that do nothing. */
  openRef?: (ref: { type: string; id: string }) => void;
  /** Favicon URL for a key from describeLink / toolService ("slack", "host:example.com", or a host's own key). */
  favicon?: (key: string) => string | undefined;
  /** Open an external link outside the app (e.g. a new tab in the user's browser), for any click. Without it, the browser's default. */
  openExternal?: (url: string) => void;
  /** An avatar for a ref: link (e.g. a person's photo or initials). When given, the chip shows it instead of the type icon. */
  refAvatar?: (ref: { type: string; id: string }) => RefAvatar | undefined;
};
export type RefAvatar = { src?: string; initials: string };

/** True when a click on a link should go to openExternal: a plain, Cmd or Ctrl click (not Alt/Shift) on an http(s) link. */
export const wantsExternal = (e: { altKey?: boolean; shiftKey?: boolean; button?: number }, url: string) =>
  !e.altKey && !e.shiftKey && (e.button ?? 0) <= 1 && /^https?:/i.test(url);
export const SmartLinkContext = createContext<SmartLinkContextValue>({});
export const SmartLinkProvider = ({ value, children }: { value: SmartLinkContextValue; children: ReactNode }) =>
  <SmartLinkContext.Provider value={value}>{children}</SmartLinkContext.Provider>;

const noop = () => () => {};

/** The fetched title for a bare URL (asks the source once), or undefined. */
export function useLinkTitle(url: string | undefined, wanted = true): string | undefined {
  const { titles } = useContext(SmartLinkContext);
  const t = useSyncExternalStore(titles?.subscribe ?? noop, () => (url && titles ? titles.get(url) : undefined), () => undefined);
  useEffect(() => { if (wanted && url && titles && titles.get(url) === undefined) titles.request([url]); }, [url, wanted, titles]);
  return t ?? undefined;
}

/** Failed favicon URLs, so a broken one isn't retried by every chip. */
const brokenFav = new Set<string>();

/** A service's favicon, falling back to `fallback` (a glyph) when there's none or it fails to load. */
export function Favicon({ k, fallback = null, className = "bb-fav" }: { k?: string; fallback?: ReactNode; className?: string }) {
  const { favicon } = useContext(SmartLinkContext);
  const src = k ? favicon?.(k) : undefined;
  const [bad, setBad] = useState(false);
  if (!src || bad || brokenFav.has(src)) return <>{fallback}</>;
  return <img className={className} src={src} alt="" width={14} height={14} loading="lazy" decoding="async" draggable={false}
    onError={() => { brokenFav.add(src); setBad(true); }} />;
}

/** Failed avatar URLs, so a broken one isn't retried by every chip. */
const brokenAv = new Set<string>();

/** A ref chip's avatar: the photo, or initials when there's none or it fails. */
function ChipAvatar({ av }: { av: RefAvatar }) {
  const [bad, setBad] = useState(false);
  const img = av.src && !bad && !brokenAv.has(av.src);
  return (
    <span className="bb-sl-av" aria-hidden>
      {img ? <img src={av.src} alt="" referrerPolicy="no-referrer" draggable={false} onError={() => { brokenAv.add(av.src!); setBad(true); }} /> : av.initials}
    </span>
  );
}

/** Same as ChipAvatar, for chips rendered as HTML (chat markdown). */
function avatarEl(av: RefAvatar): HTMLElement {
  const span = document.createElement("span");
  span.className = "bb-sl-av";
  span.setAttribute("aria-hidden", "true");
  if (av.src && !brokenAv.has(av.src)) {
    const img = document.createElement("img");
    Object.assign(img, { src: av.src, alt: "", referrerPolicy: "no-referrer", draggable: false });
    img.addEventListener("error", () => { brokenAv.add(av.src!); span.textContent = av.initials; }, { once: true });
    span.append(img);
  } else span.textContent = av.initials;
  return span;
}

/** A link as a chip: service icon + name. Children (if any) replace the label. */
export function SmartLinkChip({ href, text, children, className = "" }: { href: string; text?: string; children?: ReactNode; className?: string }) {
  const { openRef, openExternal, refAvatar } = useContext(SmartLinkContext);
  const s = describeLink(href, text);
  const title = useLinkTitle(s && !s.ref ? s.url : undefined, !!s?.bare && !children);
  if (!s) return <>{children ?? text ?? href}</>;
  const label = children ?? (s.bare && title ? title : s.label);
  const common = { className: `bb-sl ${className}`, "data-service": s.service, "data-icon": s.icon };
  const fav = <Favicon k={s.favicon} className="bb-sl-fav" />;
  if (s.ref) {
    const av = refAvatar?.(s.ref);
    return (
      <a {...common} className={`${common.className}${av ? " has-av" : ""}`} href="#" role="button" title={`Open ${s.serviceName.toLowerCase()}`}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); openRef?.(s.ref!); }}>
        {av && <ChipAvatar av={av} />}<span className="bb-sl-t">{label}</span>
      </a>
    );
  }
  return (
    <a {...common} href={s.url} target={/^https?:/.test(s.url) ? "_blank" : undefined} rel="noopener noreferrer" title={`${s.serviceName} · ${s.url}`}
      onClick={(e) => {
        e.stopPropagation();
        if (openExternal && wantsExternal(e, s.url)) { e.preventDefault(); openExternal(s.url); }
      }}>
      {fav}<span className="bb-sl-t">{label}</span>
    </a>
  );
}

/** Service icon only (for cards that are themselves a link). */
export function SmartLinkIcon({ href, className = "" }: { href?: string; className?: string }) {
  const s = href ? describeLink(href) : null;
  const glyph = <span className={`bb-sl-ic ${className}`} data-service={s?.service ?? "web"} data-icon={s?.icon ?? "link"} aria-hidden />;
  return <Favicon k={s?.favicon} fallback={glyph} className={`bb-fav ${className}`} />;
}

/**
 * For HTML rendered with smartLinkHtml inside `root`: fills fetched titles into bare links (re-applied when titles
 * arrive or `html` changes) and opens ref links through the context.
 */
export function useSmartLinks(root: RefObject<HTMLElement | null>, html: string) {
  const { titles, openRef, favicon, openExternal, refAvatar } = useContext(SmartLinkContext);
  useEffect(() => {
    const el = root.current;
    if (!el || !refAvatar) return;
    el.querySelectorAll<HTMLElement>("a.bb-sl[data-bb-ref]:not(.has-av)").forEach((a) => {
      const ref = parseRef(`ref:${a.dataset.bbRef}`);
      const av = ref && refAvatar(ref);
      if (!av) return;
      a.prepend(avatarEl(av));
      a.classList.add("has-av");
    });
  }, [root, html, refAvatar]);
  useEffect(() => {
    const el = root.current;
    if (!el || !favicon) return;
    el.querySelectorAll<HTMLElement>("a.bb-sl[data-fav]:not(.has-fav)").forEach((a) => {
      const src = favicon(a.dataset.fav!);
      if (!src || brokenFav.has(src)) return;
      const img = document.createElement("img");
      Object.assign(img, { src, alt: "", width: 14, height: 14, loading: "lazy", className: "bb-sl-fav" });
      img.addEventListener("error", () => { brokenFav.add(src); img.remove(); a.classList.remove("has-fav"); }, { once: true });
      a.prepend(img);
      a.classList.add("has-fav");
    });
  }, [root, html, favicon]);
  useEffect(() => {
    const el = root.current;
    if (!el || !titles) return;
    const apply = () => {
      const missing: string[] = [];
      el.querySelectorAll<HTMLElement>("a[data-bb-url]").forEach((a) => {
        const url = a.dataset.bbUrl!;
        const t = titles.get(url);
        if (t === undefined) missing.push(url);
        else if (t) { const span = a.querySelector(".bb-sl-t"); if (span && span.textContent !== t) span.textContent = t; }
      });
      if (missing.length) titles.request([...new Set(missing)]);
    };
    apply();
    return titles.subscribe(apply);
  }, [root, html, titles]);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onClick = (e: MouseEvent) => {
      const ext = (e.target as HTMLElement).closest<HTMLAnchorElement>("a.bb-sl[href]:not([data-bb-ref])");
      if (ext && openExternal && wantsExternal(e, ext.href)) { e.preventDefault(); openExternal(ext.href); return; }
      const a = (e.target as HTMLElement).closest<HTMLElement>("a[data-bb-ref]");
      if (!a) return;
      e.preventDefault();
      const ref = parseRef(`ref:${a.dataset.bbRef}`);
      if (ref) openRef?.(ref);
    };
    el.addEventListener("click", onClick);
    return () => el.removeEventListener("click", onClick);
  }, [root, openRef, openExternal]);
}

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+[^\s<>"'`.,;:!?)\]}]/gi;

/** Plain text with any URLs in it turned into chips (for descriptions and snippets that aren't Markdown). */
export function LinkifiedText({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    out.push(<SmartLinkChip key={m.index} href={m[0]} />);
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}
