/**
 * Convert Slack mrkdwn (as found in `message.text`) to plain Markdown.
 * Handles links (`<url|label>`, `<url>`), user mentions, channel mentions, `*bold*`, and HTML entities.
 */
export const slackToMarkdown = (s: string): string => s
  .replace(/<(https?:[^|>]+)\|([^>]+)>/g, "[$2]($1)")
  .replace(/<(https?:[^>]+)>/g, "$1")
  .replace(/<mailto:([^|>]+)(\|[^>]+)?>/g, "$1")
  .replace(/<@[A-Z0-9]+(\|([^>]+))?>/g, (_m, _x, n) => "@" + (n || "someone"))
  .replace(/<#[A-Z0-9]+\|([^>]*)>/g, "#$1")
  .replace(/<!(here|channel|everyone)(\|[^>]*)?>/g, "@$1")
  .replace(/(^|\s)\*([^*\n]+)\*/g, "$1**$2**")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** Prefix every line with `> ` (Markdown blockquote). */
export const markdownQuote = (md: string): string => md.split("\n").map((l) => "> " + l).join("\n");

/** First non-blank line with inline formatting stripped — handy as a default title. */
export const firstLine = (md: string, max = 150): string =>
  (md.split("\n").find((l) => l.trim()) ?? "").replace(/[*_~`]/g, "").trim().slice(0, max);
