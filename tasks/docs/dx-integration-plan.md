# DX integration: DX CLI, Staff Tools and benbot

**Status:** Everything is built and tested against a stub CLI. What's left is **Phase 0**: probing real DX output and
finding out how a staff token targets a customer account. See [Still to confirm](#still-to-confirm).

DX is the product our customers run, so the `dx` CLI is the main evidence source for accounts, tickets and benbot. Every
call goes through one allowlisted runner, `lib/dx/cli.ts`.

## What it does

- **Command registry** (`lib/dx/cli.ts`). It allowlists about 55 `dx` 0.14 commands. Each entry declares:
  - its flags and positional argument, each validated by kind (id, ids, int, email, enum, key=value, text, SQL)
  - its class:
    - `read`: aggregates and config; may be cached
    - `sensitive`: survey comments; never cached
    - `write`: only from an approved proposal
  - a cache TTL and a timeout

  Every call also sends `--json --agent tasks-<feature> --agent-model <model> --agent-session-id <run>`, so DX can attribute usage.
- **Reads for benbot and the skills** (`lib/mcp.ts`, the `dx_*` tools):

  | Tool | What it does |
  | --- | --- |
  | `dx_account_summary` | Cached aggregates and signals |
  | `dx_snapshot_detail` | Info, DXI, drivers, workflows, impact, CSAT, allocation, teams; filterable by team, group or attribute |
  | `dx_team_breakdown` | DXI per team, lowest first, optionally with each team's lowest drivers |
  | `dx_scorecard_detail` | List; one scorecard's levels and checks; an entity's failing checks |
  | `dx_catalog_search` | Entities, one entity's detail, failing checks and initiative tasks, types and relations |
  | `dx_studio_schema` / `dx_studio_query` | Read-only Data Studio SQL |
  | `dx_read` | Any other read command in the registry |
  | `dx_comments` | Survey comments: sensitive, and asks first even when approvals are bypassed |
  | `staff_accounts_overview` | Portfolio view across every linked account |
  | `sync_dx` | DX signals → ghost tasks |
- **benbot context.** Account context carries a compact `dx` block from cache: DXI, participation, signals, lowest drivers and
  the Staff Tools link. benbot's instructions say to check DX first for any account or ticket question.
- **Skills.**
  - `/dx-analyst` is the shared playbook: which topic maps to which command, Studio SQL, sensitive data, proposing fixes, citing DX.
  - `/investigate-ticket` always pulls DX evidence first (step 3.0) and has a "What DX shows" section.
  - `/slack-sync` adds a one-line DX snapshot to each of Ben's new tickets.
  - `/daily-sync` runs `sync_dx`, which turns new bad signals into **ghost tasks** (source `dx`, once per snapshot).
- **Staged writes** (`lib/dx/proposals.ts`). `dx_propose_change` validates the change, reads the object's current state and
  saves a pending proposal with a diff. It never writes. benbot shows it with `show_dx_proposal`; the account page lists
  it under **DX changes**. **Approve & apply** runs it:
  1. Re-verify the token.
  2. Re-read the object; if it changed since the proposal, mark the proposal **stale** and stop.
  3. Run the change once (bodies via `--from-stdin`).
  4. Re-read to confirm.
  5. Log it to `data/dx-audit.jsonl`.

  Destructive changes (deletes, replace-all) need an extra checkbox.
- **Staff Tools adapter** (`lib/dx/staff.ts`). One staff-scoped token (Settings → DX → Staff token) reads DX for accounts
  that have no org token, targeted with `DX_STAFF_TARGET` and verified with `whoami` on every call. Writes through it are
  off unless `DX_STAFF_WRITES=true`.
- **Staff Tools links and bookmarklet.** The "Send to Tasks" bookmarklet now offers **Ask benbot** about the page you're on, as well as
  creating a `#dx` task or linking the page to an account. The account panel has **Ask benbot** too.
- **DX panel on each account.**
  - DXI and its change, participation, last snapshot and scorecards
  - signals with **+ Task**
  - lowest drivers and biggest moves
  - a suggested health
  - DX changes (pending, then history)
- **Slack digest.** An optional "📈 DX signals" section (`DX_IN_DIGEST=true`).

## Guardrails (in code)

- **Tokens.**
  - Stored in the Keychain only (`lib/dx/tokens.ts`, written via `security -i` on stdin), and passed as `DX_API_TOKEN` in the env of a single child process.
  - Never in argv, `data/`, the browser or MCP. Redacted from errors.
  - Tokens can't be connected through MCP.
- **Allowlist.** Only registry commands run, and only with declared flags. Values can't start with `-`, and positionals go after `--`.
- **Identity checks.**
  - Reads re-check `dx auth whoami` against the verified account (memoized for 10 minutes).
  - Writes always re-check first.
  - Staff calls must report the targeted account.
- **SQL guard** (`lib/dx/query.ts`).
  - One `SELECT`/`WITH` statement only. Comments and literals are blanked before keyword checks.
  - DML and DDL keywords are refused.
  - The outermost `LIMIT` is added or lowered (`DX_QUERY_MAX_ROWS`).
  - Rows and bytes are capped before the model sees them.
- **Customer free text.** Survey comments are fetched only on request, behind an approval card. They're never cached (the cache layer
  refuses `sensitive` entries), never in the digest or benbot context, and tool output marks them "do not persist".
- **Writes.**
  - The model can only stage them. Applying is `POST /api/dx {action:"apply"}`, which isn't an MCP tool.
  - That route is local-only and needs a same-origin browser fetch (`sec-fetch-site: same-origin` + `x-dx-approve`).
  - Each write runs once, never retried.
- **Local access only.** `/api/dx` rejects non-localhost Host or Origin headers.
- **Disconnect** removes the Keychain item and link, plus that account's cached reads. It does **not** revoke the token in DX.

## Data files (`data/`, gitignored)

| File | What it holds |
| --- | --- |
| `dx-cache.json` | Per-account summaries (aggregates) |
| `dx-reads.json` | Keyed read cache (read-class commands only, about 400 entries, oldest evicted) |
| `dx-proposals.json` | Staged changes and their outcomes |
| `dx-audit.jsonl` | Every proposed, applied, rejected, stale or failed change |
| `dx-staff.json` | Who the staff token is (no secret) |

## Configuration (`.env.local`; all optional)

| Variable | Default | Purpose |
| --- | --- | --- |
| `DX_STAFF_URL` | `https://app.getdx.com/staff/accounts/{id}` | Staff Tools URL pattern; `{id}` is the account's Staff Tools id |
| `DX_CLI_BIN` | `dx` | Path to the CLI |
| `DX_API_BASE_URL` / `DX_WEB_BASE_URL` | CLI defaults | Default hosts; dedicated instances override them per account |
| `DX_KEYCHAIN_SERVICE` | `tasks-dx` | Keychain service for all DX tokens… |
| `DX_KEYCHAIN_ACCOUNT` | `{accountId}` | …and the org-token item naming: `{accountId}` `{dxId}` `{staffId}` `{name}` |
| `DX_STAFF_KEYCHAIN_ACCOUNT` | `staff` | Keychain item for the staff token |
| `DX_STAFF_TARGET` | *(unset: staff reads off)* | How a staff token selects an account: `env:NAME` (sets `NAME=<dx id>`) or `base:https://…{id}…` |
| `DX_STAFF_WRITES` | `false` | Allow approved writes through the staff token |
| `DX_QUERY_MAX_ROWS` | `500` | Data Studio row cap |
| `DX_AGENT_NAME` | `tasks-<feature>` | Override the `--agent` header |
| `DX_CACHE_HOURS` | `6` | Summary freshness |
| `DX_AUTO_REFRESH` | `true` | Background refresh of stale connected accounts every 30 min |
| `DX_IN_DIGEST` | `false` | DX signals in the Slack digest |
| `DX_LOW_PARTICIPATION` / `DX_DXI_DROP` / `DX_DRIVER_DROP` / `DX_SNAPSHOT_STALE_DAYS` | `0.6` / `2` / `5` / `180` | Signal thresholds (also drive DX ghost tasks) |

## Still to confirm

1. **Probe real output (Phase 0).** Connect one account, then run `node scripts/dx-probe.mjs --account <tasks account id>`.
   It runs every read command and writes only the **shape** of each response (keys and types, no values) to
   `tests/fixtures/dx/shapes-org.json`. Use it to pin the parsers in `lib/dx.ts` and `dx_team_breakdown`, which currently accept
   several field-name variants. It also reports whether Data Studio exposes `information_schema`; if it doesn't,
   `dx_studio_schema` falls back to saved reports' SQL. It needs network access to DX.
2. **How a staff token targets a customer account.** `dx` 0.14 has no account flag. Connect the staff token, then try
   `node scripts/dx-probe.mjs --staff --target-env <NAME>=<dx account id>` (or a per-account API base) until `whoami` reports
   the customer. Then set `DX_STAFF_TARGET` to match.
3. **Token scopes.** Org tokens need `snapshots:read`, `datacloud:query`, `studio:reports:read`, `catalog:read` and `scorecards:read`
   for reads, plus `snapshots:admin` for snapshot settings. Write scopes are only needed for changes you'll approve.
4. **Signal tuning.** Adjust the thresholds above, or `dxSignals` in `lib/dxShared.ts`.
