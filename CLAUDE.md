# CLAUDE.md

## Project Overview

French leave/attendance tracking web app (multi-year) with an MCP server so agents can read and update attendance for planning. Runs entirely on Cloudflare (Worker + D1).

## Stack

- **Frontend**: `public/index.html` + `public/styles.css` (no build step, no framework), served as Worker static assets
- **Backend**: Cloudflare Worker (`src/`, plain JS ES modules, bundled by wrangler) + D1 (binding `DB`)
- **MCP**: `@modelcontextprotocol/sdk`, stateless Streamable HTTP on `/mcp`
- **CLI**: `cli/absences.mjs` (no dependency), a client of the MCP endpoint; config in `.absences.env` (gitignored), `--local` uses `.dev.vars`
- **Tests**: `npm test` (`node --test`, rules of `public/team-core.js`)
- **Dev**: `npm run dev` (app, port 8787) and `npm run dev:mcp` (MCP, port 8788); both share the local D1 in `.wrangler/state` (keyed by `database_id`)
- **Deploy**: `npm run deploy` (both Workers); schema with `npm run db:migrate:local|remote`

## Architecture

**Workers** (`src/worker.js`, one code base, `WORKER_ROLE` var):
- `helper-absences` (`wrangler.jsonc`, role `app`): static assets + `/api/*` → Cloudflare Access JWT (`verifyAccess`, returns the user email) → `handleApi`.
- `helper-absences-mcp` (`wrangler.mcp.jsonc`, role `mcp`): only `/mcp` → bearer token (`verifyMcpToken`) → `handleMcp`. Separate Worker because Access on `*.workers.dev` cannot exclude a path.

**Data access** (`src/db.js`): every query lives here and is shared by the API and MCP. Lists of dates are passed as one JSON parameter and expanded with `json_each()`, so bulk operations stay a single statement (D1 free plan caps queries per invocation). Multi-statement operations use `db.batch()` (transactional): `addYear`, `purgeBefore`, `addMember`, `deleteRole`. `UNIQUE constraint failed` maps to `HttpError(409)`.

**Shared rules** (`public/team-core.js`): `personStatus` / `statusLabel` (today's status, return date, next absence), `rolesAbsentOn` / `roleAlerts` (whole role absent), `parisToday`. Served to the browser (dynamic import at init, `CORE`) and bundled into the MCP Worker: change these rules there only.

**Undo**: `setAttendance` journals the cells it really changed (`cells`: `[person, date, from, fromProvisional, to, toProvisional]`) and returns `change_id`; `undoChange` restores the cells still in the state left by that change and journals itself the same way. `listChanges` hides `cells` and exposes `undoable`.

**API** (`src/api.js`): `GET /api/data|members|roles|calendar|periods`, `POST /api/attendance/set` (`{persons, dates, present, provisional}`, every person × every date), `POST /api/changes/undo` (`{id}`), `/api/members/{add,role,update,reorder,delete}` (`update` = name + role in one statement), `/api/roles/{add,rename,update,delete}`, `/api/periods/{add,update,delete}`, `/api/years/add`, `/api/purge`. Mutations are logged to `changes` (source `web`, actor = Access email).

**MCP** (`src/mcp.js`): tools `get_calendar`, `list_members`, `list_holidays`, `get_attendance`, `get_status`, `list_alerts`, `get_stats`, `team_availability`, `find_common_availability`, `list_recent_changes`, `list_periods` (read-only) and `set_attendance`, `undo_change`, `save_period`, `delete_period` (write, logged with source `mcp`, or `script`/`cli` when the CLI sends `X-Absences-Client: cli`). `team_availability` adds `periods` and `roles_absent` per day; `find_common_availability` takes `avoid_periods`. Period validation (`normalizePeriod` in `db.js`) is shared by API and MCP. A new server+transport is created per request. Uses `CfWorkerJsonSchemaValidator` (Ajv does not run in Workers).

**Schema** (`migrations/0001_init.sql`): `roles`, `members`, `attendance` (present ∈ {0, 0.5, 1}, `provisional` 0/1), `attendance_archive`, `changes` (details stored as JSON text). `migrations/0002_periods.sql`: `periods` (name, `start_date`/`end_date` inclusive, color, description; exposed as `start`/`end`), and converts the former fake member "PFA" into a period. Periods are team-wide markers (e.g. PFA = no delivery), not attendance; they are not touched by the purge. Renames/deletes rely on FKs (D1 enforces them): `attendance.person` ON UPDATE/DELETE CASCADE, `members.role` ON UPDATE CASCADE / ON DELETE SET NULL.

**Calendar** (`src/calendar.js`): French holidays computed from Easter (`holidaysOf`), `getWorkingDays(start, end)`, `parisToday()`. Holidays exist only here; the frontend gets them from `/api/calendar`.

**Frontend** (`public/index.html`): `loadData()` fetches data, members, roles, calendar and periods; `update()` renders everything from the state: `VIEW` (`team` grid or `cards`), `RANGE` (`month` / `quarter` / `year` / `custom`; the date inputs hold the displayed days, clamped to the data), `SELECTED` (Set of persons, null = everyone; role chips drive it too). These are kept in `localStorage` (`absences-ui`). Day cells in both views: `data-date` inside a `data-person` row or card, handlers delegated on `#results`. Click toggles Présent ↔ Absent (any other state → Présent); right-click opens `dayMenu` with every state (`STATES`); dragging or Shift+click builds `SELECTION` (`anchor`/`focus`, a persons × days rectangle in the grid, one person in the cards), painted by `paintSelection()` without rendering. `UNDO` stacks the change ids of the page for the toast button and Ctrl+Z. Dialogs (Périodes, Rôles, Années, + Personne) open from the header.

**Look** (`public/styles.css`): Groupe IMA charter, light theme, same tokens as the "Éditeur de planning" app (ink `#26313E`, slate, orange for primary actions and today, blue for focus and active choices; Barlow / Barlow Condensed). Colors live in `:root`; the `--present` / `--half` / `--absent` / `--holiday` pairs (text + `-bg`) drive cells, figures and badges. Role and period colors come from D1 through `--role-color` / `--period-color`, and `color-mix()` derives readable shades, so never print them raw as text.

## Configuration

- `wrangler.jsonc`: D1 binding (`database_id`), vars `WORKER_ROLE=app`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` (API returns 503 while empty).
- `wrangler.mcp.jsonc`: same D1 binding, `WORKER_ROLE=mcp`; secret `MCP_TOKEN` (set with `-c wrangler.mcp.jsonc`).
- Keep the D1 binding identical in both configs.
- `.dev.vars` (gitignored) for local dev; `DEV_SKIP_ACCESS=1` only works on localhost.

## Gotchas

- `scripts/sqlite-to-d1.mjs` converts the legacy `conges.db` to an SQL import file (one-time; fails on duplicate keys if rerun).
- Stopping `wrangler dev` from a background shell can leave `workerd.exe` running and locking `.wrangler/state` on Windows.
- Adding a holiday rule: change `holidaysOf` only.
