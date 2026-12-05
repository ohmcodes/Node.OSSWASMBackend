# Changelog

## Unreleased

### Added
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
