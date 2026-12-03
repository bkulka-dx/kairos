# DX integration: Staff Tools + DX CLI

**Status:** All phases are built. Every open question is now a setting in `.env.local`; see Configuration.

## What it does

- **Staff Tools links.** Each account has a *Staff Tools* field. You can type an id or paste a Staff Tools URL;
  the id is extracted using `DX_STAFF_URL`. The account page then shows an **Open in Staff Tools** button.
- **"Send to Tasks" bookmarklet.** Drag it to your bookmarks bar from the DX card on the Accounts page. On any
  Staff Tools page it opens Tasks with that page. From there you can create a `#dx` task with a link back, or
  link the page's id to an account.
- **DX CLI connection.** Each account gets its own **organization token**, connected from the account page in
  two steps:
  1. Check: runs `dx auth whoami` and shows which DX account the token reaches.
  2. Connect: you confirm that account, then the token is saved to the **macOS Keychain** and the link is
     stored on the account.
- **DX panel on each account.** It shows:
  - DXI, with the change since the previous snapshot
  - participation (the open snapshot if there is one, otherwise the latest)
  - the date of the last snapshot
  - scorecard counts
  - signals, each with a one-click **+ Task** button
  - the lowest drivers and the biggest moves
  - a **suggested** health with a "Set health" button (health never changes automatically)
- **Slack digest.** An optional "📈 DX signals" section (`DX_IN_DIGEST=true`).
- **MCP tools.**
  - `dx_status` and `dx_account_summary` are read-only and return aggregates only.
  - `get_account` and `list_accounts` now include `dx`, and `update_account` accepts `dx_staff_id`.
  - Tokens can't be connected through MCP.

## Guardrails (in code)

- **Tokens:**
  - stored in the Keychain only, written via `security -i` on stdin so they never appear in a process listing
  - passed to `dx` as `DX_API_TOKEN` in that single process's environment
  - never written to `data/`, never sent back to the browser or MCP, and redacted from error messages
- **Read-only allowlist.** Only these commands can run (`lib/dx.ts`, `READ`):
  - `auth whoami`
  - `snapshots list`
  - `snapshots driverScores list`
  - `snapshots dxiScores list`
  - `scorecards list`
- **Verification on every refresh.** `whoami` must return the DX account id confirmed at connect time.
  Otherwise the refresh stops with an error.
- **No customer free text.** Snapshot comments are never fetched. The cache (`data/dx-cache.json`) holds
  aggregates only.
- **Local access only.** `/api/dx` rejects non-localhost Host or Origin headers. `npm run dev` now binds
  `127.0.0.1`; set `HOST=0.0.0.0` to allow access from your network again.
- **Disconnect** removes the Keychain item and the link. It does **not** revoke the token in DX.

## Configuration (`.env.local`; all optional)

| Variable | Default | Open question it answers |
| --- | --- | --- |
| `DX_STAFF_URL` | `https://app.getdx.com/staff/accounts/{id}` | Staff Tools URL pattern; `{id}` is the account's Staff Tools id |
| `DX_CLI_BIN` | `dx` | Path to the CLI, if it isn't on the server's PATH |
| `DX_API_BASE_URL` / `DX_WEB_BASE_URL` | CLI defaults | Default hosts for every account. Dedicated instances can override these per account in the connect form |
| `DX_KEYCHAIN_SERVICE` | `tasks-dx` | Reuse an existing store (e.g. `rpm-dx`) by matching its service name… |
| `DX_KEYCHAIN_ACCOUNT` | `{accountId}` | …and its item naming: `{accountId}` `{dxId}` `{staffId}` `{name}` |
| `DX_CACHE_HOURS` | `6` | How long DX data stays fresh |
| `DX_AUTO_REFRESH` | `true` | Background refresh of stale connected accounts every 30 min |
| `DX_IN_DIGEST` | `false` | Include DX signals in the Slack digest |
| `DX_LOW_PARTICIPATION` | `0.6` | Participation below this is flagged |
| `DX_DXI_DROP` | `2` | DXI change (pts) that's flagged |
| `DX_DRIVER_DROP` | `5` | Driver drop (pts) that's flagged |
| `DX_SNAPSHOT_STALE_DAYS` | `180` | Flag accounts with no recent snapshot |

## Still to confirm

1. The real Staff Tools URL pattern → set `DX_STAFF_URL`.
2. Whether your tokens are already in `rpm-dx`. If so, set `DX_KEYCHAIN_SERVICE`/`DX_KEYCHAIN_ACCOUNT` to match;
   otherwise connect each account in the UI.
3. Whether any accounts are on dedicated instances. If so, use "Dedicated or managed DX instance" in the connect form.
4. Which signals matter most. Tune the thresholds above, or change `dxSignals` in `lib/dxShared.ts`.
5. **The JSON field mapping against real CLI output.** It was built from the DX Web API docs and tested with a
   stub CLI. The parsers in `lib/dx.ts` accept several field-name variants, and a missing field degrades to "—"
   rather than failing. The first real connection will show whether anything needs adjusting.
