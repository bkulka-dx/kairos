// Markdown <-> editor HTML, so MCP clients can read and write descriptions/comments as Markdown.
import { marked } from "marked";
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

const td = new TurndownService({ headingStyle: "atx", bulletListMarker: "-", codeBlockStyle: "fenced", emDelimiter: "*" });
td.addRule("taskItem", {
  filter: (n) => n.nodeName === "LI" && n.getAttribute("data-type") === "taskItem",
  replacement: (content, n) =>
    `- [${(n as HTMLElement).getAttribute("data-checked") === "true" ? "x" : " "}] ${content.trim().replace(/\n+/g, " ")}\n`,
});
td.addRule("strike", { filter: ["s", "del"], replacement: (c) => `~~${c}~~` });

export const htmlToMd = (html: string) => (html ? td.turndown(html) : "");
