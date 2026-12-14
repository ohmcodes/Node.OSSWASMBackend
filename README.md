# OSSWASM Backend

Self-hostable backend for the **OnlineSubsystemWASM** Unreal Engine 5.9 plugin ([UE59.OSSWASM](https://github.com/ohmcodes/UE59.OSSWASM)).
Each game developer runs their own copy on their own server and domain.

- **Server list** – dedicated servers register, send heartbeats, and disappear when they stop.
- **Guest login** – one player per browser/device, JWT tokens.
- **Join tickets** – one-time tickets the dedicated server checks when a player connects.
- **Leaderboards** – best score per player, ranked.
- **Cloud saves** – per-player save slots.
- CORS preset for itch.io (`*.itch.zone`, `*.hwcdn.net`) and localhost. SQLite storage, no other services needed.

Deploying (plain Docker, Portainer, TrueNAS SCALE, HTTPS): **[docs/01-deploy-backend.md](docs/01-deploy-backend.md)**

## Run locally

```powershell
npm install
npm run dev        # http://localhost:3000, dev defaults: random JWT secret, server key "dev-server-key"
```

```powershell
./scripts/test-backend.ps1   # typecheck + tests, summary in scripts/out/test-backend.summary.txt
```

## Configuration (environment variables)

| Variable | Default | Notes |
|---|---|---|
| `JWT_SECRET` | random (dev only) | **Required in production.** Signs player tokens and join tickets. |
| `SERVER_KEYS` | `dev-server-key` (dev only) | **Required in production.** Comma-separated keys dedicated servers use to register. |
| `DEV_KEYS` | `dev-dev-key` (dev only) | Keys that may **publish a game's achievement list** (`x-dev-key`). Needed only for achievements. |
| `ADMIN_KEY` | `dev-admin-key` (dev only) | Setup key for the admin dashboard at `/admin/`. **Empty in production = dashboard off.** First login asks you to register an authenticator app (2FA). See below. |
| `ADMIN_RESET_2FA` | `false` | One start with `true` clears the authenticator (lost phone and recovery codes). Remove it afterwards. |
| `ALLOWED_ORIGINS` | itch.io, `*.itch.zone`, `*.hwcdn.net`, localhost | Comma-separated, `*` wildcard. Add your own site if you host the web build elsewhere. |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | |
| `DATABASE_PATH` | `./data/osswasm.db` (`/data/osswasm.db` in Docker) | SQLite file. |
| `TRUST_PROXY` | `false` (`true` in compose) | Set when behind a reverse proxy or tunnel. |
| `CLIENT_SCORE_SUBMIT` | `true` | `false` = only dedicated servers can post scores (anti-cheat). |
| `SERVER_TTL_SECONDS` | `30` | Server removed from the list after this long without a heartbeat. |
| `PLAYER_TOKEN_TTL_SECONDS` | `2592000` (30 days) | |
| `JOIN_TICKET_TTL_SECONDS` | `60` | |
| `ITCH_CLIENT_ID` | empty = off | itch.io OAuth app client id (public; PKCE, no secret). Turns on `/v1/auth/itch/*`. |
| `PUBLIC_URL` | `http://localhost:<PORT>` | Public https address of this backend. The itch.io redirect URI is `<PUBLIC_URL>/v1/auth/itch/callback` (or set `ITCH_REDIRECT_URI`). |
| `ITCH_LOGIN_TTL_SECONDS` | `600` | How long a started itch.io login may take. |
| `RELAY_ENABLED` | `true` | Serve the WebSocket→UDP relay at `wss://<backend>/udp?to=<ip>:<port>` for browser clients (see below). |
| `RELAY_MAX_PER_IP` / `RELAY_MAX_TOTAL` | `8` / `2000` | Open relay connections per client IP / in total. |
| `RELAY_MAX_PPS` | `1000` | Datagrams per second one connection may send before it is closed. |
| `RELAY_ALLOW` | empty | Extra IPv4 networks (CIDR, comma-separated) the relay may reach besides registered servers. Leave empty. |
| `MAX_SAVE_BYTES` | `1048576` | Max size of one save slot. |
| `RATE_LIMIT_PER_MINUTE` | `300` | Per IP. |
| `LOG_LEVEL` | `info` | |
| `HOSTED_MODE` | `false` | `true` = public multi-tenant backend (developer accounts, per-game keys, quotas). See [docs/02-hosted-mode.md](docs/02-hosted-mode.md). `SERVER_KEYS` / `DEV_KEYS` are ignored then; player tokens last 1 h. |
| `LANDING_ENABLED` | `true` in hosted mode, `false` otherwise | Serve the website at the home page `/` (landing, features, downloads, tutorials, changelog, with **Developer login** and **Register as a developer** links to `/portal/`). See [docs/website.md](docs/website.md). |
| `DEV_MAX_GAMES` / `DEV_SIGNUP_PER_HOUR` | `5` / `5` | Hosted: games per developer; signups per IP per hour. |
| `QUOTA_MAX_SERVERS` / `QUOTA_MAX_PLAYERS` | `10` / `10000` | Hosted: per-game defaults (the operator can override per game). |
| `QUOTA_MAX_SAVE_BYTES_TOTAL` / `QUOTA_REQUESTS_PER_MINUTE` | `104857600` / `600` | Hosted: total cloud-save bytes and requests per minute per game. |

## Home page (website)

With `LANDING_ENABLED=true` (the default in hosted mode) the backend serves the project website at `/`: landing page,
features, downloads, tutorials and changelog, plus **Developer login** and **Register as a developer** buttons that open
the developer portal at `/portal/`. The dashboard (`/admin/`) is not linked from it. The site lives in `website/`
(plain HTML built at `npm run build`, no external fonts, scripts or CDNs); how to edit, build, test and sync it:
**[docs/website.md](docs/website.md)**. With the variable off, nothing of the site is served and `/` behaves as before.

## API (v1)

Auth headers: players send `Authorization: Bearer <token>`; dedicated servers send `x-server-key` (register) or `x-server-token` (everything after).

### Players
| Method | Path | Auth | Body → Response |
|---|---|---|---|
| POST | `/v1/auth/guest` | – | `{deviceId?, displayName?}` → `{token, expiresIn, player:{id, displayName, createdAt}}`. Same `deviceId` returns the same player. |
| GET | `/v1/auth/providers` | – | → `{providers:[{name:"guest"},{name:"itch",label}]}` (itch only when `ITCH_CLIENT_ID` is set) |
| POST | `/v1/auth/itch/start` | – (player to link) | `{link?, merge?}` → `{authorizeUrl, pollId, expiresIn, link}`. The game opens `authorizeUrl` in a browser tab. 501 when itch is off. |
| GET | `/v1/auth/itch/status/:pollId` | – | → `{status:"pending"}`, or once `{status:"done", token, expiresIn, player}`, `{status:"error", message}` or, when linking, `{status:"conflict", message}`. 404 when unknown/expired. |
| GET | `/leaderboards/:gameId` | – | Public leaderboard page (`?board=`, `?player=<id>` shows that player's rank). Hosted: off until the developer switches it on (portal Overview). |
| GET | `/public/leaderboards/:gameId` | – | The page's data: `{game, boards, board, total, entries, you}` (`board`, `search`, `player`, `offset`). No player ids, banned players left out. |
| DELETE | `/v1/me/identities/:provider` | player | Unlink (`itch`). `{deviceId?}` is needed for an account that was made through itch.io. → `{linked}` |
| GET | `/v1/auth/itch/callback` | – | itch.io redirects the player's browser here (`code`, `state`); shows a small "you can close this window" page. |
| GET | `/v1/me` | player | → `{id, displayName, createdAt, linked}` |
| PATCH | `/v1/me` | player | `{displayName}` → new `{token, player}` |

### Server list
| Method | Path | Auth | Body → Response |
|---|---|---|---|
| POST | `/v1/servers/register` | `x-server-key` | `{name, version, connectUrl (UDP host:port such as 203.0.113.5:7777, or a ws:// / wss:// URL), maxPlayers, region?, map?, mode?, players?, state?, metadata?}` → `{serverId, serverToken, heartbeatIntervalSeconds, ttlSeconds, inviteCode}`. Also takes `private?` and `inviteCode?` (preferred code) |
| POST | `/v1/servers/:id/heartbeat` | `x-server-token` | `{players?, state?, map?, mode?, name?, region?, maxPlayers?, metadata?}` → `{ok}` |
| DELETE | `/v1/servers/:id` | `x-server-token` | → 204 |
| POST | `/v1/servers/:id/verify-ticket` | `x-server-token` | `{ticket}` → `{valid, playerId, displayName}` or `{valid:false, reason}` |
| GET | `/v1/servers?version=&region=&includeFull=` | – | → `{servers:[{id, name, region, map, mode, version, connectUrl, players, maxPlayers, state, metadata, lastHeartbeat}]}` |
| GET | `/v1/servers/:id` | – | → one server |
| POST | `/v1/servers/:id/join` | player | → `{serverId, connectUrl, ticket, expiresIn, inviteCode}`; 409 if full; private servers: 404 |

### Invite codes and managed rooms ([docs/03-managed-servers.md](docs/03-managed-servers.md))
| Method | Path | Auth | Body → Response |
|---|---|---|---|
| POST | `/v1/join-code` | player | `{code}` → same as join; 202 `{roomId, code, status:"starting"}` while the server starts; 404 `bad_code`; 409 full or failed |
| POST | `/v1/rooms` | player | `{public?, maxPlayers?}` → `{roomId, code, status, serverId, error}`; one per player |
| GET / DELETE | `/v1/rooms/:id` | player (creator) | status / close the room |
| POST | `/v1/runner/sync` | `x-runner-key` | `{runnerId, platform, capacity, localGames?, instances?}` → `{intervalSeconds, keep, start}` |
| GET | `/v1/runner/builds/:id` | `x-runner-key` | the uploaded `.tar.gz` |
| GET / PUT | `/v1/dev/games/:id/hosting` | developer | server mode, builds, running rooms / `{serverMode: "own" \| "managed", idleSeconds, launchArgs}` |
| GET / POST / PATCH / DELETE | `/v1/admin/rooms`, `/v1/dev/games/:id/rooms[/:roomId]` | operator / developer | list, start (`launchArgs`), change a stopped one, delete; `POST .../:roomId/stop` and `/restart`; `.../:roomId/log?after=` reads the live log |
| POST | `/v1/dev/games/:id/builds` | developer | `{platform, size}` → `{buildId, chunkBytes}`, then `PUT .../builds/:buildId/data?offset=` and `POST .../complete` |
| PUT | `/v1/admin/games/:id/hosting` | operator | `{managedAllowed}` |

`state` is one of `open`, `in_progress`, `full`, `closed`.

### Leaderboards (`:board` = `[A-Za-z0-9_.-]{1,64}`, higher score wins)
| Method | Path | Auth | Body → Response |
|---|---|---|---|
| POST | `/v1/leaderboards/:board/scores` | player, or `x-server-id` + `x-server-token` | `{score, playerId (server only)}` → `{improved, entry}` |
| GET | `/v1/leaderboards/:board?limit=10&offset=0` | – | → `{board, total, entries:[{rank, playerId, displayName, score, updatedAt}]}` |
| GET | `/v1/leaderboards/:board/players/:playerId` | – | → entry |

### Achievements (per game, data-driven; guide 08)
Entries of `SERVER_KEYS` / `DEV_KEYS` may be `gameId@key` (no `@` = game `default`). A server learns its game from the key it registered with.
| Call | Auth | Notes |
|---|---|---|
| `PUT /v1/games/:gameId/achievements` | `x-dev-key` of that game | Body `{achievements:[{id,title,description?,icon?,hidden?,points?,condition?}]}`. Replaces the list. Conditions: `{"type":"unlock"}`, `{"type":"stat_gte","stat","value"}`, `{"type":"all_of"|"any_of","of":[...]}` (depth 4, 16 nodes). Returns `{count, stats}`. |
| `GET /v1/games/:gameId/achievements` | optional player token | Definitions; with a token also `unlocked` + `progress`. Hidden ones are masked until unlocked. |
| `POST /v1/games/:gameId/stats` | `x-server-id` + `x-server-token` (server of that game) | `{playerId, stat, delta \| value}`. Rejects stats the list doesn't use. Returns `{stat, value, unlocked:[ids]}`. |
| `POST /v1/games/:gameId/achievements/:id/unlock` | server, as above | `{playerId}`. Rejects ids not in the list. Idempotent. |

### Cloud saves (`:slot` = `[A-Za-z0-9_.-]{1,64}`)
| Method | Path | Auth | Body → Response |
|---|---|---|---|
| GET | `/v1/saves` | player | → `{slots:[{slot, size, updatedAt}]}` |
| GET | `/v1/saves/:slot` | player | → `{slot, data, updatedAt}` |
| PUT | `/v1/saves/:slot` | player | `{data}` (string, base64 for binary) → `{slot, updatedAt}` |
| DELETE | `/v1/saves/:slot` | player | → 204 |

### Games, install credential, hosted mode
Every `/v1` request is about one game: send `X-Game-Id: <game id>` (public, not a secret). **Self-host: optional**, missing means game `default`. **Hosted: required** (except `/v1/dev/*`, `/v1/admin/*`, the itch callback). Optional `X-Build-Key` identifies a client build (hosted: required once the game has a build key). Player tokens carry the game and are rejected in any other game.

| Method | Path | Auth | Body → Response |
|---|---|---|---|
| POST | `/v1/auth/refresh` | – | `{installId, secret}` → `{token, expiresIn, player}`. Guest and itch logins also return `install:{id, secret}` (secret shown once; a new login rotates it). |

Hosted-only developer API (`/v1/dev/*`: signup, login, games, keys, usage, deletion) and operator API (`/v1/admin/developers`, `/games`, `/audit`): see **[docs/02-hosted-mode.md](docs/02-hosted-mode.md)**. Self-host with several games on one backend: send `X-Game-Id` from the clients of the non-default games (their servers register with `gameId@key`).
Game manager API (overview, players, servers, clients, audit, ban, key delete), password change and reset codes, developer delete and paged/sorted operator lists: **[docs/02-hosted-mode.md section 8](docs/02-hosted-mode.md)**.

### Developer portal (`/portal/`, hosted mode)
A web UI for developers on a hosted backend: sign up (operator approves in the dashboard), log in, change password, reset a forgotten password with a one-time code from the operator (no email system), create games (public Game ID) and manage each one in tabs: **Overview** (players, servers, relay clients, saves, achievements, quota bars), **Players** (search, ban/unban, delete data), **Servers** (remove), **Clients**, **Keys** (create, rotate, revoke, delete permanently, copy-ready settings), **Audit**, **Danger zone**. Live tabs refresh every 10 s (pause button). All tables sort and page. Same CSP and design as the dashboard. `GET /v1/dev/info` (public, rate limited) returns `{hosted, name?}`; with `HOSTED_MODE=false` the page only shows a notice. See [docs/02-hosted-mode.md](docs/02-hosted-mode.md) section 5.0.

### Other
`GET /health` → `{ok, version}`

### Admin dashboard (`/admin/`)
A web page (files in `public/`, no external scripts, fonts or CDNs; dark/light + 5 accent colours) showing registered
servers (live and stale, with details and **Remove**), relay clients (browser players, with **Disconnect**), recent
players, and system metrics: host, Docker container (cgroup RAM/CPU), the Node process, disk and database size, with
a one-hour history.

Sign in: the **setup key** (`ADMIN_KEY`) → the first time, scan a QR code with an authenticator app (Google/Microsoft
Authenticator, Aegis, 1Password …), type the code, and store the 8 recovery codes shown once → every later login is
key + 6-digit code (or one recovery code). Sessions last 12 h. After 10 wrong attempts an IP is locked out for 5 minutes.
The API (`/v1/admin/*`) accepts only the session token (`Authorization: Bearer`), never the key alone.

With `HOSTED_MODE=true` a **Developers** tab appears: approve, reject or suspend developers (optional note), list games
with usage, suspend or activate a game, edit its quotas, filter Overview/Servers/Clients to one game, and read the audit
log. Details in `docs/02-hosted-mode.md`.

| Method | Path | Notes |
|---|---|---|
| POST | `/v1/admin/login` | `{key}` → `{step:"code", challenge}` or `{step:"enroll", enrollToken}` |
| POST | `/v1/admin/verify` | `{code}` + challenge token → `{token}` |
| GET / POST | `/v1/admin/2fa/setup` / `/2fa/enable` | enrollment: secret + `otpauth://` URI, then first code → `{token, recoveryCodes}` |
| GET | `/v1/admin/overview` | servers, relay sessions, players, counts, system |
| GET | `/v1/admin/metrics?since=<ms>` | samples every 10 s, last hour |
| GET | `/v1/admin/overview?gameId=` | also `hostedMode` (the dashboard shows the **Developers** tab only when true) |
| DELETE | `/v1/admin/servers/:id` · `/v1/admin/relay/:id` | remove a server (and disconnect its relay clients) · disconnect one relay client |

## License
MIT

## Web relay (`/udp`)

Browsers can't send UDP, so the web build sends each game packet as one binary WebSocket message to
`wss://<backend>/udp?to=<ipv4>:<port>`; the backend forwards it as UDP to the dedicated server and sends every UDP
reply back. It is wire-compatible with the engine's `ws_relay.py`, so the game needs only
`-WebRelay=<backend host>:443` (Wasm Page Args). Rules:

- The destination must be an IPv4 `host:port` that a **currently registered** server lists as its `connectUrl`
  (a host name in `connectUrl` is resolved; a server that stops heartbeating is refused). Anything else gets 403.
- Browsers must come from an `ALLOWED_ORIGINS` origin (itch.io and localhost by default); clients without an
  `Origin` header (non-browsers) are allowed.
- Limits: 8 connections per client IP, 2000 total, 1000 datagrams/s and 8 KB per message per connection, idle
  connections close after 5 minutes. `GET /health` shows `relay.connections`.
- Not provided (engine relay only): `/beacon` (LAN discovery) and `/tcp`.
- The reverse proxy must pass WebSocket upgrades (Nginx Proxy Manager: **Websockets Support** on; Cloudflare Tunnel: on by default).
