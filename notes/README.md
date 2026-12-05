# notes

Confluence as a notes home base, through your Claude Code login and the claude.ai Atlassian connector. Used by the Tasks app (`../tasks`).

- **Inbox** (`fileInbox`): writes up new notes as Confluence pages: a meeting page per meeting, a dated entry on the account page, or
  today's Daily Log. It takes notes from three sources, each optional:
  - your **Loom meeting recordings** (Loom AI for Meetings), from their AI brief, action items and transcript;
  - a **drop folder** of `.md` / `.txt` files (a pasted Granola note, a transcript, rough notes). Filed files move to `filed/`, non-notes to `skipped/`;
  - a **Slack channel** (for example, one that Granola's Slack integration posts summaries to).
- **Mirror** (`mirrorNotes`): reads the notes space read-only and returns new and changed pages, each with a summary and the account,
  people and meeting it's about, plus the open action items you own. The host stores them and turns action items into whatever it likes
  (Tasks makes ghost tasks).
- **Synced docs** (`syncDocs`, `docsync.ts` + `docformat.ts`): push a source document (Confluence page, Google Doc or Sheet, Slack
  canvas or file) to copies in the other apps, one run per source app. The model gets a fixed plan of tool calls; a PreToolUse hook matches
  each call to its step and rebuilds the input, so every write payload (converted content, snapshot tokens, Docs indices, canvas sections)
  comes from app code and the reads, never from the model. A copy edited since the last sync is a conflict and isn't overwritten. Types and
  `parseDocUrl` are in the client entry (`notes`). Google Slides links parse (`gslides`) and can be read, but aren't a synced source or copy.
- **Doc reads** (`readDocMeta`, `docmeta.ts`): read a document's title, last-modified time, owner, a one-line summary, the Slides outline
  and speaker notes or the Sheet's tabs and first rows, and its content as Markdown. Read-only, same fixed-plan pattern as the doc sync.
- **UI** (`notes/react`, `notes/styles.css`): `<NotesSection>` lists notes for a task, account or person. Each note links to its page.

## The notes space

One private root page with four section pages under it. A page's section is its kind:

| Section | Kind | Pages |
| --- | --- | --- |
| Meetings | `meeting` | One per meeting: `YYYY-MM-DD — Title` |
| Accounts | `account` | One running page per customer |
| People | `person` | One running page per person |
| Daily Log | `daily` | One per day: `YYYY-MM-DD` |

## Safety

Both agents run with claude.ai connectors only, and every tool call is checked against an allowlist. The check runs in a `PreToolUse`
hook (so the user's own settings can't widen it) and again in `canUseTool`.

- **Mirror:** may only use Confluence search and read, on the configured site.
- **Inbox:**
  - may read Confluence;
  - may create pages, but only directly under a section page;
  - may update only pages that a section search returned, or that it created in the same run;
  - may list only *your own* Loom recordings, and read only recordings it listed;
  - may read only the one configured Slack channel.

  It can't delete or move pages, change owners, or use Jira, email, the shell or the web.
- **Checking answers:** answers are checked against what the tools actually returned. Page titles, links, kinds and versions come from
  tool output, not from the model. Account, people and meeting ids must be ones the host passed in. A file only counts as filed when
  the run wrote a page it names.

`inboxGuard()` (the inbox's tool policy) and `validate()` (the mirror's answer checks) are exported so they can be tested without a model.

## Settings

`configFromEnv(process.env, { inboxDir, stateDir })` reads these variables:

| Variable | Default | |
| --- | --- | --- |
| `NOTES_SITE` | `hello.atlassian.net` | Confluence site |
| `NOTES_ROOT` | `8471719163` | Root page id |
| `NOTES_SECTIONS` | `meeting:8471818563,account:8472494240,person:8471818582,daily:8471784473` | Section page ids |
| `NOTES_MAX` | `40` | Most changed pages read per mirror run |
| `NOTES_INBOX` | `inboxDir` | Drop folder, or `off` |
| `NOTES_LOOM` | on | `off` to stop filing Loom recordings |
| `NOTES_SLACK_CHANNEL` | off | Slack channel id to file messages from |
| `NOTES_INBOX_MAX` | `10` | Most items filed per run |
| `NOTES_SYNC_MODEL` | `claude-sonnet-5-5` | Model for both agents |

State (which Loom recordings and Slack messages were filed) is kept in `<stateDir>/notes-inbox.json`.

## Skills

`skills/note` (write up notes interactively) and `skills/notes-sync` (run the sync) are linked into `../tasks/.claude/skills`.
They call the Tasks app's MCP tools.

## Development

TypeScript source, consumed via `file:` and `transpilePackages`, like `benbot`. `npm run typecheck`.
`node_modules` currently links to `../tasks/node_modules` (zod, the Agent SDK, types), because npm couldn't reach the registry from the
sandbox it was built in. Run `npm install` here to replace the links with a real install.
