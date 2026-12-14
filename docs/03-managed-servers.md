# Invite codes and managed servers

## Two ways a game gets servers

| | Own servers (default) | Managed servers |
|---|---|---|
| Who starts the server | You | The runner, when a player presses **Create game** |
| Ports to open | Yes, for each server (or the relay on your LAN) | None for web players |
| Joining | Server list, or invite code | Invite code (or the list, if the creator made it public) |
| Closes | When you stop it | When it stays empty |

## Invite codes (both modes)

Every registered server gets a 6-character code (no `0/O/1/I`). Players join with `POST /v1/join-code {code}`;
the plugin node is **Join By Invite Code** and the sample's key is **V**.

A server started with `-WasmOssPrivate` (sample: `./scripts/run-server.ps1 -Private`) is left out of the list and can
only be joined with its code. It also requires join tickets, so nobody can skip the code by connecting to the address.
The code is printed in the server log: `Registered ... invite code ABC123`.

## How "Create game" works

```
client  POST /v1/rooms ───────────► backend: new room + code
runner  POST /v1/runner/sync ◄────► backend: "start room X" (with a one-room server key)
runner  starts the server process on a free port
server  POST /v1/servers/register ► backend: room is ready
client  POST /v1/join-code ───────► ticket + address, travels (web: through the backend's /udp relay)
...     empty for 120 s ──────────► backend drops the room, the runner kills the process
```

| Limit | Setting | Default |
|---|---|---|
| Rooms running at once | `ROOM_MAX_TOTAL` (backend), `RUNNER_CAPACITY` (runner) | 10, 10 |
| Rooms per player | fixed | 1 (asking again returns the same one) |
| Close after the last player left | `ROOM_IDLE_SECONDS` | 120 |
| Close when nobody ever joined | `ROOM_JOIN_TIMEOUT_SECONDS` | 180 |
| Give up on a server that does not register | `ROOM_START_TIMEOUT_SECONDS` | 180 |

The idle timer follows the server's heartbeat (every 10 s by default), so closing can be a few seconds later.

## Try it on one Windows PC (no Docker, no Linux build)

1. Package the sample's server: `./scripts/package.ps1 -What Server`.
2. Backend: `npm run dev` (port 3000).
3. Runner, in a second terminal in the backend folder:

   ```powershell
   $env:RUNNER_LOCAL_BUILD = "D:\path\to\Packaged\WindowsServer"; $env:RUNNER_ADDRESS = "127.0.0.1"; npm run runner
   ```

4. Client: **1** (login), **C** (create a game). Second client: **1**, **V**, type the code.

Server logs: `data/runner/logs/<room id>.log`.

## Docker (Linux server build)

The runner is a second container (`Dockerfile.runner`, Debian because Unreal needs glibc).

1. Set `RUNNER_KEY` to a long random value (the same for both containers).
2. `docker compose --profile runner up -d --build`
3. Give the game a Linux build: upload it in the portal (hosted mode), or copy it into the runner volume and set
   `RUNNER_LOCAL_BUILD` to that folder (self-hosted).

### Making the Linux server build

1. Install Epic's cross-compile toolchain `v26_clang-20.1.8-rockylinux8` for UE 5.9 and check that
   `LINUX_MULTIARCH_ROOT` is set (new terminal after installing).
2. `./scripts/package.ps1 -What Server -ServerPlatform Linux` (the first build from a source engine takes long).
3. `./scripts/pack-server.ps1 -Platform Linux` gives `Packaged\LinuxServer.tar.gz` without debug symbols.

Wine is not a supported way to run a Windows server; use a Linux build.

## Start, stop and watch servers by hand

| Who | Where |
|---|---|
| Operator (any game) | `/admin/` > **Servers** > *Managed servers* |
| Developer (own game) | `/portal/` > your game > **Hosting** > *Game servers* |

- **Start server** needs no game client. It shows in the server list (untick for code only) and, with *Keep running when
  empty* ticked, stays up until you press **Stop** (click twice). Players join it from the list or with its code.
- **Log** shows the server's output live (a few seconds behind). Join tickets and keys are blanked. The backend keeps
  the last 256 KB per server in memory, also after the server stopped; the runner keeps the file of the latest run in `logs/`.
  **Download** saves what the backend holds as a `.log` file. **Clear** empties the backend's copy (not the runner's file);
  new lines keep arriving. A backend restart also forgets the logs.
- Logs exist only for servers the runner starts. A server you run yourself (`run-server.ps1`) logs where you run it.
- A stopped server (by you, because it was empty, or after a crash) stays in the list with its invite code:
  **Parameters** changes it, **Start** runs it again with the same code, **Delete** removes it. The newest 30 per game
  are kept. It is never restarted by itself.

How long a **player-created** server may stay empty: `ROOM_IDLE_SECONDS` (default 120), or per game in the portal's
Hosting tab. `ROOM_JOIN_TIMEOUT_SECONDS` covers one that nobody ever joined.

## Launch parameters

Extra command line for the game server, for example `/Game/Maps/Arena -ExecCmds="stat fps"`. The first value found wins:

1. The server's own (*Start server* form, or **Parameters** on a stopped one).
2. The newest build's: portal > Hosting > *Additional launch parameters*, typed at upload or changed later on the build.
3. The game's default: portal > Hosting > *Default launch parameters*, for builds that have none.
4. `ROOM_LAUNCH_ARGS` on the backend (the only default in self-host mode).

2 to 4 also apply to servers players create. An own value **replaces** the default, it is not added to it. Double quotes keep spaces inside one value. Anything not
starting with `-` (a map) is placed first, where Unreal expects it. `-port`, `-ABSLOG`, `-WasmOssBackendUrl`,
`-WasmOssGameId`, `-WasmOssPublicAddress`, `-WasmOssInviteCode`, `-WasmOssRequireTicket`, `-WasmOssBuildKey`,
`-WasmOssServerKey` and `-multihome` belong to the runner and are refused. The portal lists what the runner sets. `RUNNER_SERVER_ARGS` on the runner is still added to every server. Do not put passwords here: the server's
log, which developers can read, usually prints its command line.

## PC and editor players on a Docker runner

Web players reach servers through the backend's relay. **PC players (including Play In Editor) connect straight to the
address the server registers**, over UDP `7800-7819`.

You normally set nothing: the compose file runs the runner with `network_mode: host`, so it sees the host's network
and picks the address of its default route. Check the runner's log:

```
[runner] game servers are reached at 192.168.1.50 (detected)
```

Set `RUNNER_ADDRESS` only to override it: a machine with several networks, or players over the internet (the public IP,
with that UDP range forwarded on the router; the relay then needs NAT loopback).

**Why `-multihome`.** When the advertised address belongs to the machine, the runner starts each server with
`-multihome=<address>`, so replies come from the address players and the relay sent to. Without it a server on host
networking answers the backend container from the Docker bridge address (`172.x`), the relay drops the reply and players
get `ConnectionTimeout`. A public or forwarded `RUNNER_ADDRESS` is not on the machine, so nothing is added.

**Why host networking.** A container on a normal Docker network cannot see the host's address, only its own `172.x`.

**What it costs.** The runner and the game servers it starts are not network-isolated from the host: they can reach
services that listen only on the host itself. If you run server builds from developers you do not fully trust, remove
`network_mode: host`, publish `ports: ["7800-7819:7800-7819/udp"]`, set `RUNNER_BACKEND_URL` back to
`http://osswasm-backend:3020` and set `RUNNER_ADDRESS` by hand.

Host networking works this way on Linux hosts, not on Docker Desktop (set `RUNNER_ADDRESS` there, as above).

## Which platform to upload

The build runs on the **runner machine**, not the backend. Docker runner = **Linux** server build. A runner started with
`npm run runner` on a Windows PC = **Windows** server build. Upload a `.zip` or `.tar.gz` of the packaged server folder.

## Hosted mode: who may use managed servers

An uploaded build is a program that runs on your machine. So:

1. The operator opens the dashboard (`/admin/` > Developers > Games) and clicks the plug icon: **allow managed servers**.
2. The developer opens the portal, tab **Hosting**: choose *Managed servers* and upload the server build (`.zip` or `.tar.gz`)
   (sent in 50 MB parts, so proxies with a 100 MB request limit are fine).

**Allow only developers you trust.** The separate runner container keeps the database and `JWT_SECRET` away from game
servers, but all servers of all developers run as the same user inside the runner: one developer's build could read
another's files or the runner key. Per-room sandboxing does not exist yet.

If the game has a **build key**, package the server with the same `BuildKey` setting as the client, otherwise its
registration is refused.

The first room after an upload also downloads and unpacks the build; raise `ROOM_START_TIMEOUT_SECONDS` if that takes
longer than 3 minutes.

## Getting a build to the runner (you never log in to it)

The runner has no web page, login or open port. It calls the backend, and downloads the build when a player creates a
game. So the build goes to the **backend**:

1. Start the runner. Portainer: the stack must be built from the Git repository (there is no published runner image).
   Add the environment variables `RUNNER_KEY` (long random value) and `COMPOSE_PROFILES=runner`, then redeploy.
2. Operator: `/admin/` > Developers > Games > plug icon (**allow managed servers**).
3. Developer: `/portal/` > your game > **Hosting** > *Managed servers* > choose `LinuxServer.tar.gz` > **Upload build**.
4. The same tab says "A server runner is online for this game" once runner and build match.

To look inside the runner (only for debugging): Portainer > Containers > `osswasm-runner` > **Logs** (rooms starting
and closing) or **Console** (user `node`). Each game server's own log is `/runner/logs/<room id>.log`.

## "Create failed: Server exited (code N) (HTTP 409)"

The backend and runner worked; the game server program stopped right after starting. Code 134 means it aborted.

- Package the server as **Development** while testing (`package.ps1` does by default). A Shipping server writes no log.
- Pack with `scripts/pack-server.ps1 -Platform Linux`. A plain `tar` of the folder's full path puts it under
  `UE5 Projects/...` inside the archive.
- See the error: Portainer > `osswasm-runner` > Console, then

  ```sh
  cd "$(dirname "$(find /runner/builds -name '*Server.sh' | head -n 1)")" && ./*Server.sh -log -stdout -unattended -port=7900; echo exit $?
  ```

  With a Development build the room logs are also in `/runner/logs/`.

## Where the runner may run

The backend's relay sends UDP to the address the server registers, so backend and runner must be in the same network
(same Docker network, same LAN or a VPN). A runner on another PC needs `RUNNER_BACKEND_URL`, `RUNNER_KEY`, its LAN
`RUNNER_ADDRESS`, and a firewall rule that lets the backend reach UDP `7800-7899` (no router port forwarding).

Native PC clients do not use the relay: they can reach managed servers only on the same network.

## Why it is built this way

- **The runner polls** the backend instead of the backend calling the runner: one direction to configure, and it works
  from a PC behind a router.
- **The backend makes the code**, so two games can never share one.
- **A one-room key** per server instead of the game's server key: it dies with the room.
- **Rooms live in the database**, processes in the runner. Each sync compares the two, so a lost order is sent again and
  a process without a room is killed.

### Exit code 134 right after `listening on port` (CPU without SSE4)
Unreal servers need a CPU with SSE4.2. Virtual machines with a generic CPU type (`kvm64`, `qemu64`) hide it, and the
server aborts while loading the map. In the runner console:

```sh
grep -m1 'model name' /proc/cpuinfo; grep -m1 flags /proc/cpuinfo | grep -o -w -E 'sse4_1|sse4_2|avx|avx2'
```

If `sse4_2` is missing, set the VM's CPU type to the host's (Proxmox: **host**; TrueNAS: **Host Passthrough**), then shut
the VM down and start it again.
