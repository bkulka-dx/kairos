"use client";
// Shared bits for docs (lib/docs.ts): type icons and colors, "5m ago", and opening a doc in the Docs page's pane from anywhere.
import type { CSSProperties, ReactNode } from "react";
import { ArrowUpRight, Building2, CalendarDays, Copy, FileSpreadsheet, FileText, Hash, NotebookText, PanelRight, Presentation, UserRound, File, MessagesSquare } from "lucide-react";
import { toast } from "./Feedback";
import { copy, type MenuItem } from "./interact";
import { askItems, ctxItem, type Ask } from "./ask";
import { displayTitle, docLabel, type Doc, type DocApp, type DocLink, type NoteKind } from "@/lib/docs";

export const APP_COLOR: Record<DocApp, string> = {
  confluence: "#579dff", gdoc: "#4688f1", gslides: "#f4b400", gsheet: "#22a565", canvas: "#e01e5a", slackfile: "#e01e5a", slackchannel: "#e01e5a",
};
export function appIcon(app: DocApp, size = 14): ReactNode {
  switch (app) {
    case "confluence": return <NotebookText size={size} />;
    case "gdoc": return <FileText size={size} />;
    case "gslides": return <Presentation size={size} />;
    case "gsheet": return <FileSpreadsheet size={size} />;
    case "canvas": return <Hash size={size} />;
    case "slackfile": return <File size={size} />;
    case "slackchannel": return <MessagesSquare size={size} />;
  }
}
export function kindIcon(kind: NoteKind, size = 14): ReactNode {
  switch (kind) {
    case "meeting": return <CalendarDays size={size} />;
    case "account": return <Building2 size={size} />;
    case "person": return <UserRound size={size} />;
    case "daily": return <NotebookText size={size} />;
  }
}
/** A doc's icon, tinted with its app's color. */
export const DocIcon = ({ d, size = 14 }: { d: Pick<Doc, "app" | "kind">; size?: number }) => (
  <span className="doc-icon" style={{ "--ac": APP_COLOR[d.app] } as CSSProperties} aria-hidden>{d.kind ? kindIcon(d.kind, size) : appIcon(d.app, size)}</span>
);

export const ago = (ms: number) => {
  const m = Math.round((Date.now() - ms) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m}m ago` : m < 48 * 60 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};
/** "Edited 3h ago" from an ISO time. */
export const edited = (iso?: string) => (iso && Number.isFinite(Date.parse(iso)) ? ago(Date.parse(iso)) : "");

const OPEN = "tasks:open-doc";
/** Open a doc in the Docs page's pane (App switches to Docs). */
export const openDoc = (id: string) => window.dispatchEvent(new CustomEvent(OPEN, { detail: id }));
export const onOpenDoc = (f: (id: string) => void) => {
  const h = (e: Event) => f((e as CustomEvent<string>).detail);
  window.addEventListener(OPEN, h);
  return () => window.removeEventListener(OPEN, h);
};

/** Add a doc by link on the server (it reads it in the background). Resolves to the doc, or null after showing why not. */
export async function addDocByUrl(url: string, links: Pick<DocLink, "type" | "id">[] = []): Promise<Doc | null> {
  const r = await fetch("/api/docs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "add", url, links }) })
    .then((x) => x.json()).catch(() => null) as { ok?: boolean; error?: string; doc?: Doc; added?: boolean } | null;
  if (!r?.ok || !r.doc) { toast(r?.error || "Couldn't add that doc.", { tone: "bad" }); return null; }
  toast(r.added ? "Added. Reading its details…" : links.length ? "Already in Docs: linked." : "Already in Docs.");
  window.dispatchEvent(new Event("tasks:jobs"));
  return r.doc;
}
export async function readDocsNow(ids: string[]) {
  const r = await fetch("/api/docs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "read", ids }) }).then((x) => x.json()).catch(() => null);
  if (!r?.ok) toast(r?.error || "Couldn't start the read.", { tone: "bad" });
  window.dispatchEvent(new Event("tasks:jobs"));
}

/** A doc's menu (right-click on it anywhere): open it, open it in its app, Ask benbot › about it, copy its link. */
export function docMenu(d: Doc, ask: Ask | null, o: { open?: boolean } = {}): MenuItem[] {
  return [
    { heading: `${docLabel(d)} · ${displayTitle(d)}` },
    ...(o.open !== false ? [{ label: "Open", icon: <PanelRight size={14} />, onSelect: () => openDoc(d.id) }] : []),
    { label: "Open in its app", icon: <ArrowUpRight size={14} />, onSelect: () => window.open(d.url, "_blank", "noreferrer") },
    ...askItems(ask, ctxItem.doc(d)),
    "sep",
    { label: "Copy link", icon: <Copy size={14} />, onSelect: () => copy(d.url) },
    { label: "Copy title", icon: <Copy size={14} />, onSelect: () => copy(displayTitle(d)) },
  ];
}
