// notes: Confluence as a notes home base. Client-safe types and helpers (no Node, no Agent SDK).
//
//   notes          types (Note, NoteKind), NOTE_KINDS, notesFor
//   notes/server   mirrorNotes (Confluence → notes + action items), fileInbox (drop folder / Slack channel → Confluence pages)
//   notes/react    <NotesSection>, <NoteRow>
//   notes/styles.css

export type NoteKind = "meeting" | "account" | "person" | "daily";
export const NOTE_KIND_LIST: NoteKind[] = ["meeting", "account", "person", "daily"];
export const NOTE_KINDS: Record<NoteKind, string> = { meeting: "Meeting", account: "Account", person: "Person", daily: "Daily log" };

/**
 * A note mirrored from a Confluence page. Confluence is the source of truth: a sync rewrites these from the pages.
 * `accountId`, `people` and `taskId` are ids in the host app (validated against what the host passed in).
 */
export type Note = {
  id: string; pageId: string; title: string; kind: NoteKind; url: string;
  date?: string | null; // YYYY-MM-DD: the meeting or day it's about
  version?: number; updated?: string; // the Confluence page version and when it last changed
  summary?: string; // plain text, a few sentences
  accountId?: string | null; people?: string[]; taskId?: string | null; // taskId: the meeting it's the notes for
  created: number; synced: number;
};

export type NotesBy = { taskId?: string; accountId?: string; personId?: string };

/** Notes linked to a task (its meeting notes), an account or a person; newest first. */
export function notesFor(notes: Note[] | undefined, by: NotesBy): Note[] {
  return (notes ?? [])
    .filter((n) => (by.taskId && n.taskId === by.taskId) || (by.accountId && n.accountId === by.accountId) || (by.personId && n.people?.includes(by.personId)))
    .sort((a, b) => (b.date ?? b.updated ?? "").localeCompare(a.date ?? a.updated ?? ""));
}
