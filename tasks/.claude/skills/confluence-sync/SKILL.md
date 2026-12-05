---
name: confluence-sync
description: The Confluence sync — runs /notes-sync (file Loom recordings and the notes inbox into the 📓 Notes space, mirror its pages into Tasks, action items → ghost tasks), then pushes synced docs whose source is a Confluence page to their copies in Google Docs/Sheets and Slack canvases. Runs in the 06:00 daily sync; use when asked to sync Confluence, notes, or synced Confluence pages.
model: sonnet
allowed-tools: Skill mcp__tasks__sync_docs mcp__tasks__docs_sync_status mcp__tasks__list_synced_docs mcp__tasks__notes_sync_status mcp__tasks__list_suggestions Bash(curl -s *http://127.0.0.1:3000/api/*) Bash(curl -s *http://localhost:3000/api/*)
---

# /confluence-sync

Everything Confluence, in two parts. It runs every day at 06:00 as part of `/daily-sync`, after `/google-sync` (so meeting notes link to
today's meeting tasks).

1. **Notes space:** `/notes-sync` (Loom and inbox filing, the mirror, ghost tasks from action items).
2. **Synced docs from Confluence:** pages Ben linked on the **Docs** page (Synced docs tab) as the source of copies in other apps.

How it works (the logic is in `../notes/src/server/docsync.ts` and [lib/docSync.ts](../../../lib/docSync.ts); don't redo it by hand with the
document tools): each synced doc has one **source** document and **copies** in other apps. The sync reads the source, then for each copy reads
it, writes the source's content (converted to that app's format, under a "Synced from …" line), and reads it back to remember that version.
- A copy already holding the current source is skipped.
- A copy someone edited since the last sync is a **conflict**: it's left alone until Ben chooses Overwrite on the Docs page (Synced docs tab).
- New copies ("create") are created on the first sync.

## Steps

1. **Notes.** Invoke the `notes-sync` skill with the Skill tool (no arguments) and follow it. Note its result or error, and carry on either way.
2. **Synced docs.** Call `sync_docs` with `source: "confluence"` (`mcp__tasks__sync_docs`).
   - If that tool isn't available: `curl -s -X POST http://localhost:3000/api/notes -H 'content-type: application/json' -d '{"action":"docs","source":"confluence","wait":true}'`
   - Connection refused: the app isn't running. Tell Ben to run `npm run dev` in the Tasks repo, and stop.
   Read `results.confluence`: either a summary or `{ error }`.
3. **Report** two short sections: **Notes** (as `/notes-sync` reports it) and **Synced docs**:
   - **Copies updated:** `titles.wrote` (written or created), with each synced doc's title. Created copies are new documents: give their links (`list_synced_docs`).
   - **Conflicts:** `titles.conflicts`. Each copy was edited in its own app since the last sync, so it was left alone. Ben resolves it on the
     **Notes** page (Overwrite it from the source, or move the edits into the source and sync again). Never overwrite a conflict here.
   - **Errors:** `titles.errors`, with the advice below.
   - Up-to-date copies (`skipped`) are just a count. If there are no synced docs with this source, say so in one line.

## Arguments

- `status`: don't sync. Run `/notes-sync status`, and call `docs_sync_status` for `last.confluence`.
- `dry-run` / `preview`: `/notes-sync dry-run`, and `sync_docs` with `dry_run: true` (report `titles.would_write`).
- `notes` / `synced`: run only that part.

## If it fails

- "connector is needs-auth / didn't connect": that claude.ai connector needs connecting in claude.ai settings (Settings › Connectors). Nothing was written.
- "Claude Code isn't logged in": the app's Claude Code login has expired; ask Ben to run `claude` and log in.
- "couldn't read the source / the copy": the document was deleted, moved, or isn't shared with Ben's account.
- "written, but couldn't read it back": check the copy looks right, then Overwrite it on the Docs page (Synced docs tab) so the next sync re-baselines it.
- "the source is empty": a safety check: an empty read never blanks the copies. Check the source.
- Settings (`.env.local`): `DOCS_SYNC=off`, `DOCS_SYNC_MODEL`, `DOCS_SYNC_MAX`, `DOCS_SYNC_PARENT` (parent page for new Confluence copies),
  `DOCS_SYNC_FOLDER` (Drive folder for new Docs and Sheets). The schedule belongs to `/daily-sync`.
