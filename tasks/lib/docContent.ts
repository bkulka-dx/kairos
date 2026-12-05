// Doc bodies (server only): the Markdown of each doc, cached under data/doc-content/<doc id>.json for the doc pane, so tasks.json
// stays small. Stamped with the doc's version (Confluence) or last-modified time, so a stale body is easy to spot.
import { promises as fs } from "fs";
import path from "path";
import type { Doc } from "./docs";

const DIR = path.join(path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json")), "doc-content");
export type Content = { markdown: string; stamp: string; at: number };
const file = (id: string) => path.join(DIR, `${id.replace(/[^A-Za-z0-9_-]/g, "")}.json`);
export const stampOf = (d: Pick<Doc, "version" | "updated">) => (d.version != null ? `v${d.version}` : d.updated ?? "");

export async function saveContent(d: Doc, markdown: string) {
  await fs.mkdir(DIR, { recursive: true });
  const c: Content = { markdown, stamp: stampOf(d), at: Date.now() };
  await fs.writeFile(/*turbopackIgnore: true*/ file(d.id), JSON.stringify(c));
}
/** The cached body, and whether it matches the doc's current version. */
export async function loadContent(d: Doc): Promise<(Content & { current: boolean }) | null> {
  try {
    const c = JSON.parse(await fs.readFile(/*turbopackIgnore: true*/ file(d.id), "utf8")) as Content;
    return { ...c, current: !stampOf(d) || c.stamp === stampOf(d) };
  } catch { return null; }
}
export const dropContent = (id: string) => fs.rm(/*turbopackIgnore: true*/ file(id), { force: true });
