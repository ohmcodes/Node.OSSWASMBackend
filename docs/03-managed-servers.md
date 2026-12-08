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
the plugin node is **Join By Invite Code** and the sample's key is **0**.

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

4. Client: **1** (login), **C** (create a game). Second client: **1**, **0**, type the code.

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

## Hosted mode: who may use managed servers

An uploaded build is a program that runs on your machine. So:

1. The operator opens the dashboard (`/admin/` > Developers > Games) and clicks the plug icon: **allow managed servers**.
2. The developer opens the portal, tab **Hosting**: choose *Managed servers* and upload `server.tar.gz`
   (sent in 50 MB parts, so proxies with a 100 MB request limit are fine).

**Allow only developers you trust.** The separate runner container keeps the database and `JWT_SECRET` away from game
servers, but all servers of all developers run as the same user inside the runner: one developer's build could read
another's files or the runner key. Per-room sandboxing does not exist yet.

If the game has a **build key**, package the server with the same `BuildKey` setting as the client, otherwise its
registration is refused.

The first room after an upload also downloads and unpacks the build; raise `ROOM_START_TIMEOUT_SECONDS` if that takes
longer than 3 minutes.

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
