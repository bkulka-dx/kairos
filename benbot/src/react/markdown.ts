// Markdown → safe HTML for model output. Raw HTML is escaped, link/image URLs are protocol-checked,
// code blocks get a header with a copy button (handled by event delegation in <Markdown>).
import { Marked, type Tokens } from "marked";
import { describeLink, type SmartLink } from "../links";

/**
 * A smart link chip as HTML: service icon + label. App refs carry data-bb-ref (the host opens them); bare URLs carry
 * data-bb-url so a title service can fill in the label later (see BenbotPanel's `linkTitles`).
 */
export function smartLinkHtml(s: SmartLink, innerHtml?: string, title?: string | null): string {
  const label = innerHtml ?? esc(s.label);
  const tip = esc(title || (s.ref ? `Open ${s.serviceName.toLowerCase()}` : `${s.serviceName} · ${s.url}`));
  const common = `class="bb-sl" data-service="${esc(s.service)}" data-icon="${s.icon}"${s.favicon ? ` data-fav="${esc(s.favicon)}"` : ""} title="${tip}"`;
  if (s.ref) return `<a ${common} href="#" role="button" data-bb-ref="${esc(`${s.ref.type}/${s.ref.id}`)}"><span class="bb-sl-t">${label}</span></a>`;
  const ext = /^https?:/i.test(s.url);
  return `<a ${common} href="${esc(s.url)}"${ext ? ' target="_blank" rel="noopener noreferrer"' : ""}${s.bare && ext ? ` data-bb-url="${esc(s.url)}"` : ""}><span class="bb-sl-t">${label}</span></a>`;
}

const esc =(s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export function safeUrl(u: string | undefined | null, { images = false } = {}): string | null {
  if (!u) return null;
  const s = u.trim();
  if (/^(https?:|mailto:)/i.test(s)) return s;
  if (images && /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(s)) return s;
  if (/^(\/(?!\/)|\.\/|#)/.test(s)) return s; // same-origin paths and anchors
  return null;
}

const md = new Marked({ gfm: true, breaks: false });
md.use({
  renderer: {
    html({ text }: Tokens.HTML | Tokens.Tag) { return esc(text); },
    link({ href, title, tokens, text }: Tokens.Link) {
      const inner = this.parser.parseInline(tokens);
      const s = describeLink(href, text);
      if (s?.ref) return smartLinkHtml(s, inner);
      const u = safeUrl(href);
      if (!u) return inner;
      if (s && /^(https?|mailto):/i.test(u)) return smartLinkHtml(s, s.bare ? esc(s.label) : inner, title);
      return `<a href="${esc(u)}"${title ? ` title="${esc(title)}"` : ""}>${inner}</a>`;
    },
    image({ href, title, text }: Tokens.Image) {
      const u = safeUrl(href, { images: true });
      return u ? `<img src="${esc(u)}" alt="${esc(text)}"${title ? ` title="${esc(title)}"` : ""} loading="lazy">` : esc(text);
    },
    code({ text, lang }: Tokens.Code) {
      const l = (lang ?? "").split(/\s/)[0];
      return `<div class="bb-code"><div class="bb-code-head"><span>${esc(l || "text")}</span><button type="button" class="bb-code-copy" data-bb-copy>Copy</button></div><pre><code${l ? ` class="language-${esc(l)}"` : ""}>${esc(text)}</code></pre></div>`;
    },
    table(token: Tokens.Table) {
      const cell = (c: Tokens.TableCell) => {
        const tag = c.header ? "th" : "td";
        return `<${tag}${c.align ? ` style="text-align:${c.align}"` : ""}>${this.parser.parseInline(c.tokens)}</${tag}>`;
      };
      const head = `<tr>${token.header.map(cell).join("")}</tr>`;
      const body = token.rows.map((r) => `<tr>${r.map(cell).join("")}</tr>`).join("");
      return `<div class="bb-table"><table><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
    },
  },
});

export function renderMarkdown(src: string): string {
  return md.parse(src, { async: false }) as string;
}

export const escapeHtml = esc;
