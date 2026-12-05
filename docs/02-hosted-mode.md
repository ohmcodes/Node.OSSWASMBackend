# 02 - Hosted mode (public, multi-tenant backend)

Hosted mode lets other developers use **your** backend without sharing one trust domain. Each developer signs up, you
approve them, they create games, and every game gets its own keys, data and quotas. Self-hosting stays the default and
needs none of this: with `HOSTED_MODE=false` (the default) nothing described here is active.

## 1. Turn it on (operator)

In `.env` (or the Portainer / TrueNAS environment):

```
HOSTED_MODE=true
JWT_SECRET=<long random>          # signs every token; rotating it logs everybody out
ADMIN_KEY=<long random>           # you approve developers through the admin API / 2FA session
PUBLIC_URL=https://api.example.com
TRUST_PROXY=true                  # behind Nginx Proxy Manager / Cloudflare Tunnel
ALLOWED_ORIGINS=                  # keep the defaults (itch.io, localhost) or list the sites that host web builds
# optional
DEV_MAX_GAMES=5
DEV_SIGNUP_PER_HOUR=5
QUOTA_MAX_SERVERS=10
QUOTA_MAX_PLAYERS=10000
QUOTA_MAX_SAVE_BYTES_TOTAL=104857600
QUOTA_REQUESTS_PER_MINUTE=600
LANDING_ENABLED=true              # website at the home page with the developer login / register links (default in hosted mode)
```

What changes in hosted mode:

- `SERVER_KEYS` and `DEV_KEYS` are **ignored**. Keys live in the database (hashed) and belong to one game.
- `X-Game-Id` is required on every `/v1` request (except `/v1/dev/*`, `/v1/admin/*` and the itch.io callback).
  It must name an **active** game of an **approved** developer.
- Player access tokens last **3600 s** (set `PLAYER_TOKEN_TTL_SECONDS` to change) and carry the game id. Players renew
  them with the install credential (`POST /v1/auth/refresh`).
- Quotas are enforced (section 3). Unexpected errors return a generic message; details go to the log only.
- The built-in `default` game does not exist for clients.

Upgrading an existing database: the first start migrates it (tables get `game_id`, old rows become game `default`).
**Copy the SQLite file first.** Hosted mode on an old self-host database leaves the old rows under `default`, which no
client can reach.

## 2. Approving developers (operator)

The admin API uses the same sign-in as the dashboard (setup key, then authenticator code; see guide 01 section 8).
Get a session token, then:

| Action | Request |
|---|---|
| List (optionally `?status=pending`) | `GET /v1/admin/developers` |
| Approve / reject / suspend (body `{"note":"..."}` optional) | `POST /v1/admin/developers/:id/approve` (or `reject`, `suspend`) |
| List games with usage | `GET /v1/admin/games` |
| Suspend / re-activate a game | `POST /v1/admin/games/:id/suspend` (or `activate`) |
| Change a game's quotas (`null` = back to default) | `PATCH /v1/admin/games/:id/quotas` with e.g. `{"maxServers":20}` |
| Audit log | `GET /v1/admin/audit?limit=100` |
| Dashboard data for one game | `GET /v1/admin/overview?gameId=g_...` |

### In the dashboard

With `HOSTED_MODE=true` the admin dashboard (`/admin/`) gets a **Developers** tab (it does not exist in self-host
mode). Sign in as usual (setup key, then authenticator code). The tab shows a count badge while signups wait for you.

- **Developers**: filter by status (default Pending). Icon buttons: approve (check), reject (x), suspend (pause). Each
  opens a dialog with an optional note; reject and suspend are red and also suspend all of the developer's games.
  Approving again does not re-activate games.
- **Games**: id (with copy button), name, developer, status, used / limit for servers, players, save data and requests
  per minute. Buttons: show that game's servers or clients (filters Overview, Servers and Clients to the game until you
  clear the chip at the top), edit quotas (empty field = default, the default is shown as the placeholder), suspend or
  activate.
- **Audit**: newest first (50, 100 or 200 entries), with a refresh button.

The page uses the API in the table above; nothing else is needed.

- A new signup is `pending`: no token, cannot create anything.
- **Suspending or rejecting a developer suspends all their games.** Every request re-checks the game and its developer,
  so their keys, players and servers stop working at once. Approving again does **not** re-activate games: use
  `games/:id/activate` for each one.
- The audit log records signups, approvals, logins, game and key creation, rotation and revocation, suspensions, quota
  changes and deletions. It never stores secrets.

## 3. Quotas

Per game, defaults from the environment, overridable per game with the PATCH above. Not enforced in self-host mode.

| Quota | Default | Enforced on |
|---|---|---|
| `maxServers` | 10 | `POST /v1/servers/register` -> 429 `quota_exceeded` |
| `maxPlayers` | 10000 | creating a new player (guest or itch login) -> 429 |
| `maxSaveBytesTotal` | 100 MB | `PUT /v1/saves/:slot` -> 429 |
| `requestsPerMinute` | 600 | every request of the game -> 429 with `Retry-After` (counter is in memory, per backend process) |

## 4. Backups

Everything is in one SQLite file (`DATABASE_PATH`, `/data/osswasm.db` in Docker; WAL mode, so copy the `-wal` file too or
use a snapshot). The database holds developer password hashes, key hashes and all players' saves, so **encrypt backups**
and keep them away from the host. Stop the container or use `sqlite3 osswasm.db ".backup out.db"` for a consistent copy.
A leaked `JWT_SECRET` lets anyone mint tokens for every game: keep it out of the repo and rotate it after any leak.

## 5. What a developer does

### 5.0 The developer portal (a form instead of the API)

Open `<your backend>/portal/` in a browser. It does everything below without curl:

1. **Sign up** (email, password of 10+ characters, optional name). The page then says "Waiting for approval". Logging in
   before the operator approves is refused (`pending_approval`); rejected and suspended accounts get their own message.
2. **Log in**, then **My games > Create game**. Each game card shows the public **Game ID** (copy button) and its usage
   against the quotas.
3. Open a game. It is a **game manager** with tabs (icon first, the address is `#/game/<id>/<tab>`, the last tab is remembered):
   - **Overview**: players (total, new and seen in 24 h, online), live servers, relay clients now, save data, achievements,
     leaderboards, and quota bars (they turn amber near 75 % and red near 90 %).
   - **Players**: search by name or ID, "Banned only" filter, sortable columns, paging. Row actions: **ban / unban** (optional
     reason, kept in the audit log; a banned player cannot log in and their token stops working) and **delete this player's data**.
   - **Servers**: all registered servers (live or stale, players/max, map, mode, version, region, connect URL, heartbeat age, the
     server key that registered it). **Remove** drops a stale or rogue server and disconnects browsers relayed to it.
   - **Clients**: browser relay sessions open right now.
   - **Keys**: create **server / build / dev keys**, **rotate** (choose how long the old key keeps working), **revoke**, or
     **delete permanently** (any key, also revoked ones). Permanent delete asks first: a server key's servers stop and are removed;
     deleting the last active build key means the game no longer requires a build key; it cannot be undone. A new key is shown
     **once** in a dialog that cannot be closed until you tick "I saved it". Below the table are ready-to-copy values filled with
     the real Game ID and this backend's URL (Unreal Project Settings, the PowerShell block that starts the dedicated server,
     the web relay value, the achievements publish command); secrets are always placeholders.
   - **Audit**: this game's audit rows (search, time range).
   - **Danger zone**: delete one player's data by ID, or delete the game (type its Game ID).
   Servers, Clients and Overview refresh every 10 s while the tab is visible ("Updated Xs ago", pause and refresh buttons); the
   timer stops when you leave. Every table sorts (click a header), pages (10 / 25 / 50 / 100, remembered) and shows its total.
4. **Account**: change your password (current, new, repeat; at least 10 characters). Your other sessions end and this one carries on.
5. **Forgot password?** (login screen): there is no email system. Ask the operator for a reset code (dashboard, Developers, key
   icon). Enter your email, the code and a new password. The code works once and is valid for 1 hour; five wrong guesses delete
   it; every failure shows the same message; too many tries show a "wait and retry" message.

The session token is kept in memory and `sessionStorage` only (12 h). The portal has the same strict CSP as the dashboard
(no inline script/style, no external resources). On a self-hosted backend (`HOSTED_MODE=false`) it only shows a notice;
it asks the public endpoint `GET /v1/dev/info` (`{"hosted":true,"name":"<host>"}` or `{"hosted":false}`, rate limited,
no secrets). Operators approve signups in the dashboard (`/admin/`, Developers tab), see section 2.

The raw API below does the same and stays available for scripts.

Replace `$API` with your backend URL. Examples are shown for **curl.exe on Windows PowerShell** (a here-string avoids
quoting problems) and for **bash**. In PowerShell 5 do not write `curl`, that is an alias for `Invoke-WebRequest`.

### 5.1 Sign up and sign in

PowerShell:

```powershell
$API = "https://api.example.com"
$body = @{ email = "me@example.com"; password = "a long passphrase here" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "$API/v1/dev/signup" -ContentType "application/json" -Body $body
# status = pending: wait for the operator to approve you

$login = Invoke-RestMethod -Method Post -Uri "$API/v1/dev/login" -ContentType "application/json" -Body $body
$H = @{ Authorization = "Bearer $($login.token)" }
```

curl.exe with a body file (no quoting issues):

```powershell
@'
{ "email": "me@example.com", "password": "a long passphrase here" }
'@ | Set-Content -Encoding ascii login.json
curl.exe -s -X POST "$API/v1/dev/login" -H "Content-Type: application/json" --data-binary "@login.json"
```

bash:

```bash
curl -s -X POST "$API/v1/dev/login" -H 'Content-Type: application/json' \
  -d '{"email":"me@example.com","password":"a long passphrase here"}'
```

Password minimum is 10 characters. Login before approval answers `403 pending_approval`. The token lasts 12 h.

### 5.2 Create a game

```powershell
$game = Invoke-RestMethod -Method Post -Uri "$API/v1/dev/games" -Headers $H -ContentType "application/json" `
  -Body (@{ name = "My Game" } | ConvertTo-Json)
$GAME = $game.id        # g_xxxxxxxxxxxx : the public Game ID, goes into the plugin / client build
```

```bash
curl -s -X POST "$API/v1/dev/games" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"name":"My Game"}'
```

### 5.3 Create keys (the secret is shown once)

Kinds: `server` (one per dedicated server machine), `dev` (publish achievements, your tools only), `build` (public id of
a client build).

```powershell
$srv = Invoke-RestMethod -Method Post -Uri "$API/v1/dev/games/$GAME/keys" -Headers $H -ContentType "application/json" `
  -Body (@{ kind = "server"; name = "eu-1" } | ConvertTo-Json)
$srv.key      # oss_srv_... : copy it now, it is never shown again
```

```bash
curl -s -X POST "$API/v1/dev/games/$GAME/keys" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"kind":"server","name":"eu-1"}'
```

List (prefix, name, kind, created, last used, revoked; never the secret): `GET /v1/dev/games/$GAME/keys`.
Revoke: `DELETE /v1/dev/games/$GAME/keys/<keyId>`.
Rotate: `POST /v1/dev/games/$GAME/keys/<keyId>/rotate` with `{"overlapSeconds":3600}` (default 3600, max 604800). It
returns the new key; the old one keeps working until the overlap ends, so servers can be restarted one by one.

Revoking a server key also stops the servers it registered. An expired key (rotation overlap over) only blocks new
registrations.

### 5.4 Register a dedicated server

Send both headers. The game id is public; the key is secret and lives only in the server's environment.

```powershell
$reg = @'
{ "name": "EU 1", "version": "1.0", "connectUrl": "play.example.com:7777", "maxPlayers": 16 }
'@
$reg | Set-Content -Encoding ascii register.json
curl.exe -s -X POST "$API/v1/servers/register" -H "X-Game-Id: $GAME" -H "x-server-key: $($srv.key)" `
  -H "Content-Type: application/json" --data-binary "@register.json"
```

```bash
curl -s -X POST "$API/v1/servers/register" -H "X-Game-Id: $GAME" -H "x-server-key: $SERVER_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"name":"EU 1","version":"1.0","connectUrl":"play.example.com:7777","maxPlayers":16}'
```

Later server calls (heartbeat, verify-ticket, scores, stats) also send `X-Game-Id` plus `x-server-token`.

### 5.5 Publish achievements

```powershell
curl.exe -s -X PUT "$API/v1/games/$GAME/achievements" -H "X-Game-Id: $GAME" -H "x-dev-key: $DEVKEY" `
  -H "Content-Type: application/json" --data-binary "@achievements.json"
```

### 5.6 Usage, player deletion, game deletion

```powershell
Invoke-RestMethod -Uri "$API/v1/dev/games/$GAME/usage" -Headers $H        # players, servers, save bytes, requests vs quotas
Invoke-RestMethod -Method Delete -Uri "$API/v1/dev/games/$GAME/players/<playerId>" -Headers $H   # one player's data (GDPR)
Invoke-RestMethod -Method Delete -Uri "$API/v1/dev/games/$GAME/installs/<installId>" -Headers $H # block one install

# deletes EVERYTHING of the game: players, scores, saves, identities, installs, servers, achievements, keys
Invoke-RestMethod -Method Delete -Uri "$API/v1/dev/games/$GAME" -Headers $H -ContentType "application/json" `
  -Body (@{ confirm = $GAME } | ConvertTo-Json)
```

### 5.7 What the client sends

Every request: `X-Game-Id: <game id>`; optional `X-Build-Key: <build key>`. Browsers cannot set headers on a WebSocket,
so the relay takes the game as a query parameter: `wss://<backend>/udp?to=<ip>:<port>&game=<game id>` (required in
hosted mode; only that game's registered servers are reachable). The game id also works as a path prefix,
`wss://<backend>/g/<game id>/udp?to=...`, so a stock engine works with `-WebRelay=wss://<backend>/g/<game id>`
(the engine appends `/udp?to=...` itself).

Login returns `{token, expiresIn, player, install:{id, secret}}`. Keep `install.secret` on the player's device. When
the token expires, `POST /v1/auth/refresh` with `{installId, secret}` returns a new one. A new login on the same device
rotates the secret (the old one stops working). A revoked install cannot log in again until the player's data is deleted.

## 6. Security model

| Credential | Where it lives | Secret | Scope | Revoke |
|---|---|---|---|---|
| Game ID (`g_...`) | plugin / client build | no | identifies the game | suspend or delete the game |
| Build key (`oss_bld_...`) | client build | no (identification only) | quotas, block a leaked or old build | revoke the key |
| Server key (`oss_srv_...`) | the server machine env/args only | yes | register servers of ONE game; servers it registered stop when it is revoked | revoke, or rotate with overlap |
| Dev key (`oss_dev_...`) | developer tools only | yes | publish achievements of ONE game | revoke, or rotate |
| Install credential (`oss_ins_...`) | the player's device | yes, per install | refresh player tokens of ONE game | revoke the install, delete the player |
| Player token (JWT, 1 h) | memory | yes | player API of ONE game (`gid` claim) | expires; dies at once if the player or game is deleted or suspended |
| Join ticket (JWT, 60 s) | memory | yes | one server of one game, usable once | expires |
| Developer token (JWT, 12 h) | developer's machine | yes | their own games only | operator suspends the developer |

Rules the code follows:

- Keys are 256-bit random values with a readable prefix. Only the SHA-256 is stored, compared in constant time; the
  secret appears once in the creation response (`Cache-Control: no-store`). Passwords use salted scrypt.
- Least privilege: a server key cannot act as a dev key, a player token cannot call server routes, a dev token is not an
  admin token.
- One game-scoping hook (`src/game.ts`) resolves the game; every query is filtered by `game_id`. Tests prove game A cannot
  read or change game B's players, scores, saves, servers, achievements, tickets or keys.
- Logs never contain credential headers (redacted) or query strings. No secret is ever accepted in a URL.
- Signup and login are rate limited per IP. Error messages are generic (`Wrong email or password`).

## 7. Known limits

- Developer signup has **no email verification**: the operator's approval is the gate.
- The per-minute request counter is in memory, per process (single backend instance).
- Relay sessions already open when a game is suspended or deleted close on their own (idle timeout or server removal).
- Pending itch.io logins are in memory and tied to the game that started them.
- The plugin does not send `X-Game-Id` yet (its `GameId` setting only drives achievements); until it does, hosted mode
  needs a custom client or a patched plugin.

## 8. Developer game manager API

Everything a developer (or, read-only, the operator) can see and manage about one game. All routes need a developer session
(`Authorization: Bearer <dev token>`, owner of the game only; another developer's game answers `404`) or, under
`/v1/admin/games/:id/...`, an operator session. No response ever contains a secret, a key hash, a password hash or a device id.
All responses are `cache-control: no-store`. `:id` is the game id (`g_...`).

### 8.1 Paging and sorting (every list)

Query parameters: `limit` (integer, 1..max, default per list), `offset` (integer 0..1000000), `sort` (a name from that list's
whitelist, anything else is `400`), `dir` (`asc` or `desc`). Order is stable (ties are broken by id). Lists return
`{ items | <legacy key>, total, limit, offset, sort, dir }`; `total` counts all matches, not the page. Search text is matched
literally (`%` and `_` are not wildcards). Invalid values answer `400`.

| Endpoint | limit default / max | sort names (default first) |
|---|---|---|
| players | 50 / 200 | `lastSeenAt`, `displayName`, `createdAt`, `saveSlots`, `scores`, `achievements`, `bannedAt` |
| servers | 100 / 500 | `lastHeartbeat`, `name`, `players`, `maxPlayers`, `map`, `mode`, `region`, `version`, `createdAt`, `status` |
| clients | 100 / 500 | `since`, `ip`, `bytesUp`, `bytesDown` |
| audit | 100 / 500 | `at`, `actor`, `action`, `target`, `developer`, `game` |

### 8.2 Read endpoints (developer: `/v1/dev/games/:id/...`, operator: `/v1/admin/games/:id/...`)

**`GET .../overview`**
```json
{ "now": 0, "game": {"id":"g_x","name":"","status":"active","createdAt":0},
  "players": {"total":0,"new24h":0,"seen24h":0,"online5m":0,"banned":0},
  "servers": {"registered":0,"live":0,"playersOnServers":0},
  "relay": {"clientsNow":0},
  "saves": {"bytes":0,"slots":0,"players":0},
  "achievements": {"defined":0,"unlocked":0},
  "leaderboards": {"boards":0,"entries":0,"top":[{"board":"sample","entries":0}]},
  "quotas": {"maxServers":0,"maxPlayers":0,"maxSaveBytesTotal":0,"requestsPerMinute":0},
  "usage": {"players":0,"servers":0,"saveBytes":0,"requestsThisMinute":0,"requestsToday":0} }
```
`new24h`/`seen24h` count players created / last seen in the last 24 h; `online5m` = last seen in the last 5 minutes.
`top` = up to 10 boards by entry count.

**`GET .../players?search&banned&limit&offset&sort&dir`** (`search`: up to 64 chars, matches display name or player id; `banned=true` lists only banned players)
```json
{ "total": 0, "limit": 50, "offset": 0, "sort": "lastSeenAt", "dir": "desc",
  "items": [ { "id":"uuid","displayName":"","createdAt":0,"lastSeenAt":0,
    "providers":["itch"],"providerLinked":true,"online":false,
    "saveSlots":0,"scores":0,"achievementsUnlocked":0,"banned":false,"bannedAt":null } ] }
```
`online` is true when the player logged in or refreshed within 5 minutes (relay connections are not tied to players).

**`GET .../servers?limit&offset&sort&dir`**: all registered servers of the game (live and stale until they are purged).
```json
{ "total": 0, "limit": 100, "offset": 0, "sort": "lastHeartbeat", "dir": "desc", "now": 0, "serverTtlSeconds": 30,
  "items": [ { "id":"uuid","name":"","status":"live|stale","state":"open","players":0,"maxPlayers":0,"map":"","mode":"",
    "version":"","region":"","connectUrl":"","createdAt":0,"lastHeartbeat":0,"heartbeatAgeSeconds":0,
    "keyId":"uuid|null","keyName":"name of the server key that registered it|null" } ] }
```

**`GET .../clients?limit&offset&sort&dir`**: browser relay sessions open right now for this game.
```json
{ "total": 0, "limit": 100, "offset": 0, "sort": "since", "dir": "desc", "now": 0,
  "items": [ { "id":"uuid","ip":"","origin":"","target":"host:port","serverName":"name|null","since":0,
    "datagramsUp":0,"datagramsDown":0,"bytesUp":0,"bytesDown":0 } ] }
```

**`GET .../audit?action&q&range&limit&offset&sort&dir`**: audit rows of this game. `action` = text contained in the action name
(`key.`), `q` = text contained in actor / action / target / developer / detail, `range` = `1h`, `24h`, `7d` or `all`.
```json
{ "total": 0, "limit": 100, "offset": 0, "sort": "at", "dir": "desc",
  "items": [ { "id":1,"at":0,"actor":"dev:<id>|admin","action":"key.create","target":"g_x","detail":{},
    "developerId":"uuid|null","developerEmail":"|null","gameId":"g_x|null" } ] }
```

**Keys** (developer): `GET /v1/dev/games/:id/keys` as before (`id, kind, name, prefix, createdAt, expiresAt, lastUsedAt, revokedAt`).
Operator, read-only: `GET /v1/admin/games/:id/keys` returns the same fields plus `state` (`active`, `revoked`, `expired`).

### 8.3 Actions (developer only)

- `POST /v1/dev/games/:id/servers/:serverId/remove` (no body) removes a stale or rogue server from the list and closes relay
  sessions pointing at it. `200 {ok, relayClosed}`; unknown server or another game's server: `404`. Audit `server.remove`.
- `POST /v1/dev/games/:id/players/:playerId/ban` body optional `{ "reason": "up to 200 chars" }` -> `200 {ok, playerId, banned:true, bannedAt}`.
  A banned player gets `403 player_revoked` on guest and itch login, `401` on `/v1/auth/refresh`, and the access token they hold stops
  working at once (`401`). Their data stays. Banning twice is harmless. Audit `player.ban`.
- `POST /v1/dev/games/:id/players/:playerId/unban` (same body) lifts it. Audit `player.unban`.
- `DELETE /v1/dev/games/:id/keys/:keyId?permanent=true` deletes the key row for good (any kind, active or revoked) ->
  `200 {ok, deleted:true, serversRemoved}`. Without `permanent` the key is only revoked (soft, as before). Servers that
  registered with a deleted server key stop (heartbeats are refused) and their registrations are removed. **If you delete the
  last active build key, the build-key requirement of the game disappears** and clients without `X-Build-Key` work again.
  Audit `key.delete` (kind, name, prefix; never the secret).

### 8.4 Developer account: password

- `POST /v1/dev/password` `{currentPassword, newPassword}` (new: 10..200 chars; limit 10 per 15 min). Wrong current password:
  `403 wrong_password`. Success: `200 {ok, token, expiresIn}`; every other session of this developer ends (`401`), use the
  returned token. Audit `developer.password_change`.
- Reset (no email system): the operator creates a code in the dashboard (Developers, key icon) or with
  `POST /v1/admin/developers/:id/reset-password` -> `{id, email, code:"ABCD-EFGH-JKLM-NPQR", expiresAt}`. Shown once, valid 1 hour,
  single use, only its SHA-256 is stored, a new code replaces the old one. The operator sends it over a trusted channel.
- `POST /v1/dev/password-reset` `{email, code, newPassword}` (limit 5 per 15 min per IP). Every failure (unknown email, wrong, used or
  expired code) answers the same `400 invalid_reset`. Five wrong guesses delete the code. Success: `200 {ok}`, the code is gone and
  all sessions end. Audit `developer.password_reset`.

### 8.5 Operator additions

- `DELETE /v1/admin/developers/:id` body `{confirm:"<developer email>"}` permanently deletes the developer, all their games and
  every game's players, scores, saves, achievements, installs, keys and servers; relay sessions of those games are closed.
  `200 {ok, games, relayClosed}`. Wrong confirm `400`. The audit entry (with the email) stays and can still be found by developer.
- `GET /v1/admin/developers?status&search&limit&offset&sort&dir` (default 100 / max 500; sort `created`, `email`, `status`,
  `decided`, `games`, `servers`, `players`): `{developers:[{id,email,status,createdAt,decidedAt,note,games,servers,players,clients,resetCodeActive}], total, limit, offset, sort, dir}`.
- `GET /v1/admin/games?developerId&status&search&limit&offset&sort&dir` (sort `created`, `id`, `name`, `developer`, `status`,
  `players`, `servers`, `saveBytes`): the old `{defaults, games}` plus `total, limit, offset, sort, dir`.
- `GET /v1/admin/overview?gameId=` or `?developerId=` (hosted): servers carry `gameName`, `developerId`, `developerEmail`; relay
  sessions carry `gameId`, `gameName`, `developerEmail`; `relay.shown` = sessions matching the filter.
- `GET /v1/admin/players?gameId&developerId&search&limit&offset&sort&dir` (default 25 / max 200; sort `lastSeen`, `name`, `game`,
  `developer`, `createdAt`): `{items:[{id,name,gameId,gameName,developerId,developerEmail,createdAt,lastSeen,banned}], total,...}`.
- `GET /v1/admin/audit?developerId&developer&gameId&action&q&range&since&limit&offset&sort&dir`: `{entries, total, limit, offset, sort, dir}`;
  each entry has `developerId`, `developerEmail`, `gameId`. `developer` = text in the stored email (finds deleted developers).
  Developer and game are stored in the row when it is written; old rows are filled in best effort on upgrade.

Database: new columns `players.banned_at`, `developers.reset_hash/reset_expires/reset_attempts/token_version`,
`audit_log.developer_id/developer_email/game_id` (added automatically on start).
