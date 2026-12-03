// Notes linked to a task, account or person. Read-only: Confluence is the source of truth, so each note opens its page.
// Icons are passed in so the package doesn't pick an icon library for the host.
import type { ReactNode } from "react";
import { NOTE_KINDS, type Note, type NoteKind } from "../index";

export type NotesSectionProps = {
  notes: Note[];
  /** Display name for a person id (the host's people). */
  personName?: (id: string) => string | undefined;
  /** How to show a YYYY-MM-DD date. Default: the date as is. */
  dateLabel?: (d: string) => string;
  /** Icons: one per note kind, plus the section heading and the "opens externally" mark. */
  icons?: Partial<Record<NoteKind | "heading" | "external", ReactNode>>;
  title?: string; limit?: number; className?: string;
};

export function NoteRow({ n, personName, dateLabel = (d) => d, icons = {} }: { n: Note } & Pick<NotesSectionProps, "personName" | "dateLabel" | "icons">) {
  const people = (n.people ?? []).map((id) => personName?.(id)).filter(Boolean) as string[];
  return (
    <a className="note-row" href={n.url} target="_blank" rel="noreferrer" data-tip="Open in Confluence">
      <span className="note-icon" aria-hidden>{icons[n.kind]}</span>
      <span className="note-body">
        <span className="note-title">{n.title}<span className="note-out" aria-hidden>{icons.external}</span></span>
        {n.summary && <span className="note-summary">{n.summary}</span>}
        <span className="note-meta">
          {NOTE_KINDS[n.kind]}
          {n.date && <> · {dateLabel(n.date)}</>}
          {people.length > 0 && <> · {people.slice(0, 3).join(", ")}{people.length > 3 ? ` +${people.length - 3}` : ""}</>}
        </span>
      </span>
    </a>
  );
}

/** A "Notes" section. Renders nothing when there are none. */
export default function NotesSection({ notes, personName, dateLabel, icons = {}, title = "Notes", limit = 8, className = "section" }: NotesSectionProps) {
  if (!notes.length) return null;
  return (
    <section className={`${className} notes-section`}>
      <h3>{icons.heading}{title}<span className="count">{notes.length}</span></h3>
      <div className="note-list">
        {notes.slice(0, limit).map((n) => <NoteRow key={n.id} n={n} personName={personName} dateLabel={dateLabel} icons={icons} />)}
      </div>
      {notes.length > limit && <p className="note-more">{notes.length - limit} older in Confluence</p>}
    </section>
  );
}
