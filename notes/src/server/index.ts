// notes/server: the Confluence notes space, through this machine's Claude Code login and the claude.ai connectors.
//
//   mirrorNotes(config, context, known, knownItems)  read the space (read-only) → new/changed pages + open action items
//   fileInbox(config, context)                        file the drop folder / Slack channel into the space
//   inboxFiles, inboxStatus                           what's waiting
//   configFromEnv(env, defaults)                      settings from NOTES_* variables
export { configFromEnv, pageUrl, sectionsFrom, type NotesConfig } from "./config";
export { mirrorNotes, validate, itemKey, type ActionItem, type MirroredPage, type MirrorResult, type MirrorAnswer, type NotesContext } from "./mirror";
export { fileInbox, inboxFiles, inboxGuard, inboxStatus, type InboxItem, type InboxResult } from "./inbox";
export { capturePages, newSeen, searchKind, type Page, type Seen } from "./confluence";
export { explain } from "./agent";
