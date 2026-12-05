---
name: note
description: Take and file notes in Ben's Confluence notes space (📓 Notes - Meetings, Accounts, People, Daily Log), then mirror them into Tasks. Use when Ben shares rough notes, a Granola note, a transcript, a Loom, a Slack thread or a Google Doc to write up; asks to prep for a meeting; or says "note that…", "log this", "write up my call with…", "add to my notes".
---

# /note

Ben's notes live in Confluence; the Tasks app mirrors them (see `/notes-sync`). This skill is how notes get **written**: turn whatever Ben
gives you into clean pages in the right places, link them up, then sync so they show in the app and their action items become ghost tasks.

## Where things go

Site `hello.atlassian.net`, space `~712020cde831fdf77e421cb064c9ef3f595b96` (space id `8386867579`). All pages are under the private root:

| Section | Page id | What goes there |
| --- | --- | --- |
| 📓 Notes (root) | 8471719163 | Nothing directly. Has the conventions and the meeting template. |
| Meetings | 8471818563 | One page per meeting: `YYYY-MM-DD — Meeting title` |
| Accounts | 8472494240 | One running page per customer, titled with the account's name as it is in Tasks |
| People | 8471818582 | One running page per person, titled with their full name |
| Daily Log | 8471784473 | One page per day, titled `YYYY-MM-DD` |

Use classic pages (`contentType: "page"`), HTML bodies. Before writing, load the format guide once per session (`getContentFormatGuide`,
`toolName: createConfluencePage`). The space has no space instructions. Labels: `notes-meeting`, `notes-account`, `notes-person`, `notes-daily`.

## Automatic vs. by hand

The daily sync (`/notes-sync`) already files Ben's **Loom meeting recordings** and anything dropped in the **notes inbox folder**
(`granola-inbox/` in the Tasks repo) on its own. Use this skill for everything else, for prep, and when Ben wants it done now and
interactively. Granola isn't connected (it's not an approved connector), so Granola notes come in pasted, or as a file in the inbox.

## What Ben might give you

- Rough notes or a brain dump: write them up.
- A transcript, or Gemini or Zoom notes in a Google Doc: read the doc and condense it. Keep decisions, numbers, dates, objections and commitments, and drop the small talk.
- A Granola note, pasted: treat it like rough notes. Granola's own summary is a good start, but check it against the transcript if there is one.
- A Loom link: `getLoomObjectsContent` with `expand: ["agentBrief", "actionItems", "transcript"]`. Embed the recording in the meeting
  page's Source section (`<a href="URL" data-card-appearance="embed"></a>`).
- A Slack thread: `slack_read_thread`.
- "Prep my call with X": create the meeting page **before** the meeting. Fill in context from the account and person pages, open tasks and tickets (tasks MCP), and
  recent email or Slack if useful. Add an "Agenda / questions" section and leave Discussion empty.
- Just a thought ("note that Acme wants SSO by Q2"): add it to today's Daily Log, **and** to the account or person page it's about.

## Steps

1. **Work out what it is and who it's about.** For a meeting, find its task in Tasks (`list_tasks` view `today`/`all`, tag `meeting`, or `get_task`):
   the title, time, guests, account and people. Match the account and people in Tasks (`get_account`, `list_people`). Ask Ben only when it's genuinely
   ambiguous (two plausible accounts, say). Otherwise decide and say what you picked.
2. **Find existing pages** with `searchConfluence`: `ancestor = 8471719163 AND title = "<title>"`. Never create a duplicate. If the meeting page exists
   (a prep page, say), update it, and keep what's there.
3. **Write the meeting page** (for meetings) under Meetings, using this structure:
   - A first line: **Date** (a `<time>`) · **Attendees** · **Account** (a link to the account page, if there is one)
   - **Context**: one or two lines: why the meeting happened, and what was open going in
   - **Discussion**: tight bullets grouped by topic. Each bullet is a fact, a number, a quote that matters or an objection. No transcript.
   - **Decisions**: a decision list (`data-type="decision-list"`)
   - **Action items**: a task list (`data-type="task-list"`), one item per action: `Owner: action (due date)`. Ben's own items say `Ben:`, or
     have no owner. Only these become ghost tasks. Other people's items stay on the page as a record. Keep each of Ben's items to one
     doable piece (8 hours at most; a bigger commitment is several items), since the sync sizes each one (XS–Epic) for his day planning.
   - **Follow-ups for next time**, if any.
4. **Roll it up** into the running pages (create them from the template below if missing):
   - **Account page**: update **Current summary** (status, what's open, risks, next step) so it reads as the current state, then prepend a dated
     entry to **Log**: `<time> · <link to the meeting page> · 1–3 bullets`.
   - **Person page** for each attendee Ben works with regularly (not every guest on a big call): prepend a dated entry to their **Log**, and keep
     **Open follow-ups** current.
   - Use `updateConfluenceContent` with granular `edits` (insert after the Log heading) where you can, so the rest of the page is kept. Re-read the
     page (`detail: full`, html) first and pass its `snapshotToken`.
5. **Sync**: call `sync_notes` (`mcp__tasks__sync_notes`) so the notes link up in the app and the action items show as ghost tasks. If the tasks
   MCP isn't connected, say the 06:00 sync will pick them up.
6. **Report**, briefly: the pages created or updated (as links), the action items that were proposed as ghost tasks, and anything you weren't sure of.

## Running page templates

Account page:
```
Current summary (panel-info): health · ARR/tier if known · what's in flight · risks · next step
Key contacts: bullets (name, role)
Log: newest first; each entry is a date · link · bullets
```

Person page:
```
About: role, team or company, what they care about, how they like to work
Open follow-ups: task list
Log: newest first; each entry is a date · context · bullets
```

Daily Log page (`YYYY-MM-DD`): bullets, each tagged with what it's about (e.g. **Acme**: …). Action items as a task list.

## Asking Ben

When something you need to write the notes well is missing (who owns an action item, a date, which account), don't guess and don't stop:
write what you know, then call `ask_note_question` on the page with one short question, a phrase copied exactly from the page as `anchor`
(it gets highlighted), and the form fields. Pick `model`, the smallest that can apply his answer: `haiku` for a one-place edit, `sonnet` to
merge it into several places, `opus` only for a long or messy page, or `task` when acting on it is his own work. Never pick a bigger model.

## Rules

- Never invent facts, numbers, dates or commitments. If the source is unclear, write "(unclear)" and say so in the report.
- Mentions need real account ids. If you don't have one, write the plain name instead.
- Keep the pages private. They inherit the root's restriction, so don't change page permissions.
- Don't touch tasks in Tasks directly: action items reach Tasks as ghost tasks through the sync, and Ben decides on them.
  The exception is when Ben explicitly asks you to make a task.
