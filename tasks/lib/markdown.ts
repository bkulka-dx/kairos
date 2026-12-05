// Markdown <-> editor HTML, so MCP clients can read and write descriptions/comments as Markdown.
import { Marked, marked } from "marked";
import TurndownService from "turndown";

export function mdToHtml(md: string): string {
  if (!md.trim()) return "";
  return (marked.parse(md, { gfm: true, async: false }) as string)
    // GFM checklists -> the editor's taskList/taskItem markup
    .replace(/<li>\s*(?:<p>)?\s*<input (checked="" )?disabled="" type="checkbox">\s*([\s\S]*?)(?:<\/p>)?\s*<\/li>/g,
      (_m, c, body) => `<li data-type="taskItem" data-checked="${c ? "true" : "false"}"><p>${body.trim()}</p></li>`)
    .replace(/<ul>(\s*<li data-type="taskItem")/g, '<ul data-type="taskList">$1')
    .replace(/>\n+</g, "><").trim();
}

// Markdown from other apps (a doc's content): untrusted, so raw HTML is shown as text, links must be http(s) or mailto and open in a
// new tab, and images become links (they're behind the app's login anyway).
const escHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const okUrl = (u: string) => /^(https?:|mailto:)/i.test(u.trim());
const untrusted = new Marked({
  gfm: true, async: false,
  renderer: {
    html({ text }) { return escHtml(text); },
    link({ href, title, tokens }) {
      const inner = this.parser.parseInline(tokens);
      return okUrl(href) ? `<a href="${escHtml(href)}" target="_blank" rel="noreferrer noopener"${title ? ` title="${escHtml(title)}"` : ""}>${inner}</a>` : inner;
    },
    image({ href, text }) { return okUrl(href) ? `<a href="${escHtml(href)}" target="_blank" rel="noreferrer noopener">[${escHtml(text || "image")}]</a>` : escHtml(text); },
  },
});
/** Render Markdown that came from another app. Safe to put in innerHTML. */
export function untrustedMdToHtml(md: string): string {
  return md.trim() ? (untrusted.parse(md) as string) : "";
}

const td = new TurndownService({ headingStyle: "atx", bulletListMarker: "-", codeBlockStyle: "fenced", emDelimiter: "*" });
td.addRule("taskItem", {
  filter: (n) => n.nodeName === "LI" && n.getAttribute("data-type") === "taskItem",
  replacement: (content, n) =>
    `- [${(n as HTMLElement).getAttribute("data-checked") === "true" ? "x" : " "}] ${content.trim().replace(/\n+/g, " ")}\n`,
});
// Keep text colour (a <span style="color: …"> from the editor) as inline HTML, which marked passes back through.
td.addRule("color", {
  filter: (n) => n.nodeName === "SPAN" && /color\s*:/.test(n.getAttribute("style") || ""),
  replacement: (content, n) => {
    const m = /color\s*:\s*([^;"]+)/.exec((n as HTMLElement).getAttribute("style") || "");
    return m && content ? `<span style="color: ${m[1].trim()}">${content}</span>` : content;
  },
});
td.addRule("strike", { filter: ["s", "del"], replacement: (c) => `~~${c}~~` });

export const htmlToMd = (html: string) => (html ? td.turndown(html) : "");

/** Escape text for Markdown (so a title or summary from email or a note can't add formatting or links). */
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/([\\`*_[\]])/g, "\\$1");
