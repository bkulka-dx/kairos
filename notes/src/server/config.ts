// Settings for the notes package. Hosts build one with configFromEnv() or by hand.
import path from "node:path";
import { NOTE_KIND_LIST, type NoteKind } from "../index";

export type NotesConfig = {
  /** Confluence site host, e.g. "hello.atlassian.net". */
  site: string;
  /** Page id of the notes root ("📓 Notes"). */
  root: string;
  /** Page ids of the section pages under the root. A page's section is its kind. */
  sections: Partial<Record<NoteKind, string>>;
  /** Model for the mirror and inbox agents. */
  model: string;
  /** Most changed pages the mirror reads per run (the rest are picked up next run). */
  maxPages: number;
  inbox: {
    /** Drop folder: .md / .txt / .markdown files here are filed into Confluence, then moved to <dir>/filed. null = off. */
    dir: string | null;
    /** Slack channel id whose new messages (e.g. Granola's auto-posted summaries) are filed. null = off. */
    slackChannel: string | null;
    /** File your new Loom meeting recordings (Loom AI for Meetings), through the Atlassian connector. */
    loom: boolean;
    /** Most items (files + messages) filed per run. */
    maxItems: number;
  };
  /** Where the package keeps its own small state (which Slack messages were filed). */
  stateDir: string;
};

const num = (v: string | undefined, d: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number(v) || d));

/** "meeting:123,account:456,…" → { meeting: "123", … } */
export function sectionsFrom(v: string): Partial<Record<NoteKind, string>> {
  const out: Partial<Record<NoteKind, string>> = {};
  for (const part of v.split(",")) {
    const [k, id] = part.split(":").map((x) => x.trim());
    if (NOTE_KIND_LIST.includes(k as NoteKind) && /^\d+$/.test(id ?? "")) out[k as NoteKind] = id;
  }
  return out;
}

/**
 * Settings from environment variables (all optional except where a default doesn't make sense for you):
 *   NOTES_SITE, NOTES_ROOT, NOTES_SECTIONS, NOTES_SYNC_MODEL, NOTES_MAX
 *   NOTES_INBOX (folder; "off" to disable), NOTES_SLACK_CHANNEL (channel id), NOTES_LOOM ("off" to disable), NOTES_INBOX_MAX
 */
export function configFromEnv(env: Record<string, string | undefined>, defaults: { inboxDir: string; stateDir: string }): NotesConfig {
  const inbox = env.NOTES_INBOX?.trim();
  return {
    site: (env.NOTES_SITE || "hello.atlassian.net").replace(/^https?:\/\//, "").replace(/\/.*$/, ""),
    root: /^\d+$/.test(env.NOTES_ROOT ?? "") ? env.NOTES_ROOT! : "8471719163",
    sections: sectionsFrom(env.NOTES_SECTIONS || "meeting:8471818563,account:8472494240,person:8471818582,daily:8471784473"),
    model: env.NOTES_SYNC_MODEL || "claude-sonnet-5-5",
    maxPages: num(env.NOTES_MAX, 40, 1, 100),
    inbox: {
      dir: /^(off|false|0|no)$/i.test(inbox ?? "") ? null : path.resolve(inbox || defaults.inboxDir),
      slackChannel: /^[CGD][A-Z0-9]{6,}$/.test(env.NOTES_SLACK_CHANNEL?.trim() ?? "") ? env.NOTES_SLACK_CHANNEL!.trim() : null,
      loom: !/^(off|false|0|no)$/i.test(env.NOTES_LOOM ?? ""),
      maxItems: num(env.NOTES_INBOX_MAX, 10, 1, 30),
    },
    stateDir: defaults.stateDir,
  };
}

export const pageUrl = (site: string, id: string) => `https://${site}/wiki/pages/viewpage.action?pageId=${id}`;
