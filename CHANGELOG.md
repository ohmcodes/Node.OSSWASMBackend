# Changelog

### Fixed
- **Portal: Name and Kind fields of the create-key form** were misaligned (different heights, Kind sitting lower). Cause: auth-form rules gave `.fld input` 42 px while `.keyform select` got 36 px, and every field carried an always-present empty hint line, so with bottom alignment the Name column was taller. One shared control style (40 px, `min-width: 0`, themed options and placeholder) now applies to every input and select; the hint line exists only when a field has a hint.


## Unreleased

### Added
- **Website**: Contact us, Terms of service and Privacy policy pages, a Discord link, and a **Send feedback** link that
  opens a GitHub issue from the template in `.github/ISSUE_TEMPLATE/`.
- **Public leaderboard page** at `/leaderboards/<gameId>`: boards, name search, a player's own rank (`?player=`). Hosted
  mode: the developer switches it on in the portal (Overview).
- **Server log: Download and Clear** in the log window (dashboard and portal). `DELETE {base}/rooms/:roomId/log`.
- **Account linking**: a guest can link itch.io and keep its player id and progress (`{"link": true}` on
  `/v1/auth/itch/start`), merge into an itch account that already has progress (`"merge": true`), and unlink again
  (`DELETE /v1/me/identities/itch`). `GET /v1/me` lists `linked`. No game plugin nodes for it yet.

### Changed (builds)
- **One server build per game.** A new upload replaces the previous one, whatever its platform.

### Fixed
- **Web players timed out joining managed servers** (`ConnectionTimeout`) on a host-networking runner: the server answered from the Docker bridge address and the relay dropped it. The runner now starts servers with `-multihome=<its address>`. Needs the new runner image. `-multihome`, `-WasmOssBuildKey` and `-WasmOssServerKey` can no longer be set by hand.

### Added
- **Launch parameters per server build** (portal Hosting tab): typed at upload, editable later, used by new servers in place of the game's default. The page also lists, read-only, what the runner sets itself. `PATCH {base}/builds/:buildId`.
- The runner finds its own address (the default route's) when `RUNNER_ADDRESS` is empty.
- **Launch parameters for managed servers**: a default per game (portal Hosting tab) or per backend (`ROOM_LAUNCH_ARGS`), and a value per server when starting by hand or after stopping it. The runner's own switches (port, backend URL, Game ID, address, invite code, ticket, log file) cannot be overridden. Needs the new runner image.
- A stopped server stays listed with its invite code: **Parameters**, **Start** and **Delete** (30 per game are kept). `POST {base}/rooms/:roomId/stop`, `POST .../restart`, `PATCH .../:roomId`.

### Changed
- Compose runs the runner with `network_mode: host` (Linux), so no `RUNNER_ADDRESS` is needed. Trade-off and how to undo it: docs/03-managed-servers.md.
- `DELETE {base}/rooms/:roomId` now deletes the server; stopping is `POST .../stop`.
- **Managed servers by hand**: start (optionally kept running when empty) and stop servers from the dashboard (Servers) and the portal (Hosting), with a **live log** window. `GET/POST {base}/rooms`, `DELETE {base}/rooms/:roomId`, `GET {base}/rooms/:roomId/log` for `/v1/admin` and `/v1/dev/games/:id`. The runner sends new log lines with each sync (tickets and keys blanked).
- Server builds can be uploaded as `.zip` as well as `.tar.gz` (`unzip` added to the runner image).
- Per game empty-server timeout (portal Hosting tab, `idleSeconds`).
- Compose publishes UDP 7800-7819 for the runner and passes `RUNNER_ADDRESS`, so PC and editor players can reach managed servers.
- **Invite codes**: every server gets a 6-character code; `POST /v1/join-code`; private servers (`private: true`) are hidden from the list and joinable only with the code.
- **Managed servers**: players create a game (`/v1/rooms`), a new **server runner** (`src/runner/`, `npm run runner`, `Dockerfile.runner`, compose profile `runner`) starts a dedicated server for it and stops it when it stays empty. Per game in hosted mode: the operator allows it, the developer switches the portal's new **Hosting** tab to managed and uploads a server build (`.tar.gz`, chunked). Guide: [docs/03-managed-servers.md](docs/03-managed-servers.md).
- **Developer portal upgrade** (`public/portal/`): the game page is now a **game manager** with hash-routed, remembered tabs (Overview, Players, Servers, Clients, Keys, Audit, Danger zone). Overview cards and quota bars with warning colours; Players (search, banned filter, ban/unban with optional reason, delete player data); Servers (live/stale, remove); Clients (relay sessions); Keys (state badges, create, rotate, revoke, **permanent delete** with a confirm that explains the effect, copy-ready snippets); Audit (this game, search, range). Servers, Clients and Overview refresh every 10 s with an "Updated Xs ago" label and pause/refresh buttons; timers stop when leaving. Every table uses the shared `/admin/js/table.js` (sortable headers with `aria-sort`, page sizes 10/25/50/100 remembered, "page x of y", total, empty and loading states; server-side `limit/offset/sort/dir` for players, servers, clients, audit). **Password**: change password in Account (current + new + repeat, strength hint, show/hide; the returned token replaces the session) and a **Forgot password?** screen that redeems the operator's one-time reset code. Keyboard operable, Escape closes dialogs, async errors announced (`role="alert"`), usable down to 360 px.
- **Operator and developer management (hosted)**: delete a developer with all games and data (typed-email confirmation, audit kept), one-time password reset codes (1 h, single use) and `POST /v1/dev/password` / `POST /v1/dev/password-reset`, permanent key delete (`DELETE .../keys/:keyId?permanent=true`), player ban / unban (`players.banned_at`), server remove.
- **Game manager API** `/v1/dev/games/:id/{overview,players,servers,clients,audit}` (owner only) mirrored read-only under `/v1/admin/games/:id/...` plus `/keys`; documented in docs/02-hosted-mode.md section 8.
- Server-side paging and whitelisted sorting (`limit offset sort dir`) for developers, games, audit, players; audit filters by developer, game, action text and time range; audit rows keep developer id/email and game after deletion; `GET /v1/admin/players`; `?developerId=` on the overview.
- **Dashboard**: shared table helper (`js/table.js`: sortable headers, paging, remembered sort and page size), Delete / Reset password actions, developer filter for Servers and Clients with counts, audit filters, and a game detail view (`#game/<id>`).
- **Website merged into this repo** (`website/`, was `Node.OSSWasmWebsite`). The backend serves it at `/` when `LANDING_ENABLED=true` (default on in hosted mode, off in self-host mode; config field `landingEnabled`): `src/routes/site.ts` (CSP without inline script/style, `nosniff`, no-referrer, no-cache HTML, one-year cache for content-hashed css/js, no directory listing, traversal safe, never answers `/v1`, `/admin`, `/portal`, `/g`, `/udp`, `/health`). Header and home page get **Developer login** / **Register as a developer** links to `/portal/`, with a note that accounts need operator approval. `marked` is a devDependency (build time only). `npm run build` and the Dockerfile build the site; the runtime image carries only `website/dist`. New scripts `site:build`, `site:links`, `site:test`, `site:sync`; `npm test` runs both suites. Docs: `docs/website.md`, `docs/MERGE-NOTES.md`.
- **Developer portal** at `/portal/` (hosted mode): sign up with a "waiting for approval" state, log in (pending / rejected / suspended messages), games with the public Game ID and usage vs quotas, key create / rotate (overlap choice) / revoke with a show-once secret dialog, copy-ready Unreal settings, dedicated server PowerShell block and web relay value (secrets stay placeholders), delete player data, delete game (type the Game ID). Static files in `public/portal/`, strict CSP, no-store, dark/light and 5 accents. New public `GET /v1/dev/info` (`{hosted, name?}`, rate limited, both modes); self-host shows a notice. `src/routes/portal.ts`; `MIME`, `SECURITY_HEADERS`, `PUBLIC_DIR` exported from `admin.ts`. Tests in `test/portal.test.ts`.
- **Dashboard Developers tab** (hosted mode only): developers (status filter, pending count badge, approve / reject / suspend with a note), games (usage and quotas, edit quotas, suspend / activate, copy id, filter Overview/Servers/Clients by game) and audit log. `GET /v1/admin/games` also returns the default `quotas`. Self-host dashboard unchanged.
- **Hosted mode (ROADMAP H1)**: `HOSTED_MODE=true` turns the backend into a public multi-tenant service.
  - Developer accounts (scrypt password hashes) that the operator approves, rejects or suspends; `pending` developers get no token.
  - Developer API `/v1/dev/*`: games (public id `g_...`), per-game keys of kind `server`, `dev` and `build` (secret shown once, only the SHA-256 stored, revoke, rotate with overlap), usage, per-player and per-game data deletion.
  - Operator API `/v1/admin/developers`, `/games`, `/games/:id/quotas`, `/audit` behind the existing admin 2FA session; admin overview takes `?gameId=`.
  - Per-game quotas (servers, players, total save bytes, requests per minute), enforced in hosted mode only.
  - Audit log of approvals, key changes, suspensions and deletions.
  - `docs/02-hosted-mode.md`.
- **Game scoping in both modes**: one `onRequest` hook resolves the game from `X-Game-Id` (missing = `default` in self-host); players, identities, scores, saves, servers, achievements and the relay allow-list are filtered by game. CORS allows `X-Game-Id`, `X-Build-Key`, `X-Install-Id`.
- Player tokens and join tickets carry the game (`gid`); a token for game A is rejected by game B.
- Install credential: guest and itch logins return `install: {id, secret}`; `POST /v1/auth/refresh` trades it for a new access token. Hosted access tokens last 1 h.
- Relay: `?game=<id>` limits the allowed destinations to that game's servers (required in hosted mode). `/g/<id>/udp` is accepted too, so `-WebRelay=wss://host/g/<id>` works with a stock engine.
- Logger redacts credential headers and logs request paths without query strings.

### Changed
- Database: `players`, `identities`, `scores`, `saves` get `game_id` and game-scoped keys. Old databases are migrated on start (tables rebuilt in one transaction, existing rows become game `default`). Back up the SQLite file before upgrading.
- `SERVER_KEYS` is no longer required by `docker-compose.yml` (hosted mode does not use it).
- Self-host behaviour is otherwise unchanged. A server registered with `gameId@key` is listed only for clients that send that `X-Game-Id`.
