# Changelog

## Unreleased

### Added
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
