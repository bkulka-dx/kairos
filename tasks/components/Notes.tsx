"use client";
// Tasks' wrapper around notes/react: picks the notes for a task, account or person, and supplies names, dates and icons.
import { ArrowUpRight, Building2, CalendarDays, NotebookPen, NotebookText, UserRound } from "lucide-react";
import { NotesSection as Section } from "notes/react";
import { dateLabel, notesFor, type State } from "@/lib/model";

const ICONS = {
  meeting: <CalendarDays size={14} />, account: <Building2 size={14} />, person: <UserRound size={14} />, daily: <NotebookText size={14} />,
  heading: <NotebookPen size={15} />, external: <ArrowUpRight size={12} />,
};

export default function NotesSection({ S, by, limit = 8, className = "section" }: { S: State; by: Parameters<typeof notesFor>[1]; limit?: number; className?: string }) {
  return <Section notes={notesFor(S, by)} personName={(id) => S.people.find((p) => p.id === id)?.name} dateLabel={dateLabel}
    icons={ICONS} limit={limit} className={className} />;
}
