// notes/server: the Confluence notes space, through this machine's Claude Code login and the claude.ai connectors.
//
//   mirrorNotes(config, context, known, knownItems)  read the space (read-only) → new/changed pages + open action items
//   fileInbox(config, context)                        file the drop folder / Slack channel into the space
//   inboxFiles, inboxStatus                           what's waiting
//   configFromEnv(env, defaults)                      settings from NOTES_* variables
//   syncDocs(config, notes, source)                   push synced notes from their source documents to their copies
export { configFromEnv, pageUrl, sectionsFrom, type NotesConfig } from "./config";
export { mirrorNotes, validate, itemKey, type AskedQuestion, type ActionItem, type MirroredPage, type MirrorResult, type MirrorAnswer, type NotesContext } from "./mirror";
export { fileInbox, inboxFiles, inboxGuard, inboxStatus, type InboxItem, type InboxResult } from "./inbox";
export { capturePages, newSeen, searchKind, type Page, type Seen } from "./confluence";
export { explain, setQueryTracker, type QueryTracker } from "./agent";
// Synced notes: a source document pushed to copies in other apps (docsync.ts), with the format conversions in docformat.ts.
export { syncDocs, planSteps, decide, buildInput, matchStep, capture, outcomes, createdOf, newRunState, notesFor as syncedNotesFor, TOOLS as DOC_TOOLS, type DocSyncConfig, type DocSyncResult, type NoteOutcome, type CopyOutcome, type Step, type RunState } from "./docsync";
export * as docformat from "./docformat";
// Questions benbot asks on note pages: posted as highlighted inline comments, answered in Tasks or by reply, applied smallest model first.
export { syncQuestions, applyAnswer, answerText, cleanFields, questionKey, checkEdit, localIds, planQuestions, repliesOf, commentIdOf, type QuestionsConfig, type QuestionsSync, type ApplyResult } from "./questions";
// The doc library: read a document's title, modified time, owner, outline / tabs and content (read-only).
export { readDocMeta, planReads, absorb, refKey, type DocMeta, type DocMetaConfig, type SheetTab } from "./docmeta";
