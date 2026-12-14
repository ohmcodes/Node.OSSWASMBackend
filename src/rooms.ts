import { randomInt, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Config } from "./config.js";
import { countServers } from "./data.js";
import { type Db, now } from "./db.js";
import { quotasFor } from "./game.js";

/**
 * Invite codes, join tickets and the life cycle of managed rooms. A "room" is a player-created game: the runner starts a
 * dedicated server for it, that server registers like any other, and the room is closed when nobody is in it.
 */

// No 0/O or 1/I: codes are read out loud and typed by hand.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 6;
const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);
/** Stopped rooms kept per game, to be started again with the same code. Older ones are removed. */
const KEEP_STOPPED = 30;
/** A failed room stays this long so its creator can read why. */
const FAILED_KEEP_MS = 5 * 60 * 1000;
/** A runner that has not synced for this long is considered gone. */
export const RUNNER_TTL_MS = 15 * 1000;

export type Platform = "windows" | "linux";

export interface RunnerInfo {
  platform: Platform;
  capacity: number;
  /** Games the runner has its own build folder for ("*" = any). */
  localGames: string[];
  lastSeen: number;
}

declare module "fastify" {
  interface FastifyInstance {
    runners: Map<string, RunnerInfo>;
  }
}

export interface RoomRow {
  id: string;
  game_id: string;
  code: string;
  created_by: string;
  public: number;
  max_players: number | null;
  status: "starting" | "ready" | "failed" | "stopped";
  runner_id: string | null;
  key_hash: string | null;
  server_id: string | null;
  ever_joined: number;
  /** Started by hand from the dashboard or portal: never closed for being empty. */
  pinned: number;
  /** This server's own launch parameters; null = the game's default. */
  launch_args: string | null;
  error: string;
  created_at: number;
  last_active_at: number;
}

/** "ab c-23d" -> "ABC23D". Returns "" when it can't be a code. */
export function normalizeCode(input: string): string {
  const code = input.toUpperCase().replace(/[\s-]/g, "");
  return CODE_PATTERN.test(code) ? code : "";
}

function codeTaken(db: Db, gameId: string, code: string): boolean {
  return (
    db.prepare("SELECT 1 FROM servers WHERE game_id = ? AND invite_code = ?").get(gameId, code) !== undefined ||
    db.prepare("SELECT 1 FROM rooms WHERE game_id = ? AND code = ?").get(gameId, code) !== undefined
  );
}

/** A code unused in this game. `preferred` is kept when valid and free (a server that registers again keeps its code). */
export function newInviteCode(db: Db, gameId: string, preferred?: string): string {
  const wanted = preferred ? normalizeCode(preferred) : "";
  if (wanted && !codeTaken(db, gameId, wanted)) return wanted;
  for (;;) {
    let code = "";
    for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    if (!codeTaken(db, gameId, code)) return code;
  }
}

export function issueJoinTicket(
  app: FastifyInstance,
  request: FastifyRequest,
  server: { id: string; connect_url: string; invite_code: string | null; room_id: string | null },
) {
  const ticket = app.jwt.sign(
    { typ: "join", sub: request.user.sub, name: request.user.name, sid: server.id, jti: randomUUID(), gid: request.gameId },
    { expiresIn: app.config.joinTicketTtl },
  );
  // Someone is on the way in: don't let the idle timer close the room under them.
  if (server.room_id) app.db.prepare("UPDATE rooms SET last_active_at = ? WHERE id = ?").run(now(), server.room_id);
  return {
    serverId: server.id,
    connectUrl: server.connect_url,
    ticket,
    expiresIn: app.config.joinTicketTtl,
    inviteCode: server.invite_code ?? "",
  };
}

/** Ends the server but keeps the room (code and launch parameters). The runner stops a process whose room is not active. */
export function stopRoom(db: Db, roomId: string, error = ""): void {
  db.prepare("DELETE FROM servers WHERE room_id = ?").run(roomId);
  db.prepare("UPDATE rooms SET status = 'stopped', error = ?, runner_id = NULL, key_hash = NULL, server_id = NULL, last_active_at = ? WHERE id = ?")
    .run(error.slice(0, 200), now(), roomId);
  db.prepare(
    `DELETE FROM rooms WHERE id IN (SELECT id FROM rooms WHERE status = 'stopped' AND game_id = (SELECT game_id FROM rooms WHERE id = ?)
     ORDER BY last_active_at DESC, rowid DESC LIMIT -1 OFFSET ${KEEP_STOPPED})`,
  ).run(roomId);
}

export function deleteRoom(db: Db, roomId: string): void {
  db.prepare("DELETE FROM servers WHERE room_id = ?").run(roomId);
  db.prepare("DELETE FROM rooms WHERE id = ?").run(roomId);
}

export function failRoom(db: Db, roomId: string, error: string): void {
  db.prepare("DELETE FROM servers WHERE room_id = ?").run(roomId);
  db.prepare("UPDATE rooms SET status = 'failed', error = ?, key_hash = NULL, server_id = NULL, last_active_at = ? WHERE id = ?")
    .run(error.slice(0, 200), now(), roomId);
}

/** Called on every heartbeat of a managed server. */
export function roomHeartbeat(db: Db, roomId: string, players: number): void {
  if (players > 0) db.prepare("UPDATE rooms SET ever_joined = 1, last_active_at = ? WHERE id = ?").run(now(), roomId);
}

/** Times out starting rooms and closes empty or dead ones. The runner stops processes whose room is gone. */
export function sweepRooms(db: Db, config: Config): void {
  const t = now();
  const rooms = db.prepare("SELECT * FROM rooms WHERE status != 'stopped'").all() as unknown as RoomRow[];
  for (const room of rooms) {
    if (room.status === "starting") {
      if (t - room.created_at > config.roomStartTimeoutSeconds * 1000) failRoom(db, room.id, "The server did not start in time.");
    } else if (room.status === "failed") {
      if (t - room.last_active_at > FAILED_KEEP_MS) stopRoom(db, room.id, room.error);
    } else {
      const server = db.prepare("SELECT players, last_heartbeat FROM servers WHERE room_id = ?").get(room.id) as
        | { players: number; last_heartbeat: number }
        | undefined;
      if (!server || server.last_heartbeat < t - config.serverTtl * 1000) {
        stopRoom(db, room.id, "The server stopped responding.");
        continue;
      }
      if (room.pinned) continue;
      const limit = room.ever_joined ? idleSeconds(db, config, room.game_id) : config.roomJoinTimeoutSeconds;
      if (server.players === 0 && t - room.last_active_at > limit * 1000) stopRoom(db, room.id);
    }
  }
}

/** Seconds a room may stay empty after its last player left: the game's own value, else ROOM_IDLE_SECONDS. */
export function idleSeconds(db: Db, config: Config, gameId: string): number {
  const game = db.prepare("SELECT idle_seconds FROM games WHERE id = ?").get(gameId) as { idle_seconds: number | null } | undefined;
  return game?.idle_seconds ?? config.roomIdleSeconds;
}

export interface NewRoom {
  gameId: string;
  createdBy: string;
  public: boolean;
  maxPlayers: number | null;
  pinned: boolean;
  launchArgs?: string | null;
}

type Refusal = { status: number; error: string; message: string };

/**
 * The launch parameters a server of this game gets: its own, else the newest build's, else the game's default, else
 * ROOM_LAUNCH_ARGS. Without a platform (dashboards) the newest build of either one counts.
 */
export function launchArgs(db: Db, config: Config, gameId: string, own: string | null, platform?: Platform): string {
  const build = db
    .prepare("SELECT launch_args FROM server_builds WHERE game_id = ? AND platform = COALESCE(?, platform) AND status = 'ready' ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .get(gameId, platform ?? null) as { launch_args: string | null } | undefined;
  const game = db.prepare("SELECT launch_args FROM games WHERE id = ?").get(gameId) as { launch_args: string | null } | undefined;
  return own ?? build?.launch_args ?? game?.launch_args ?? config.roomLaunchArgs;
}

/** Queues a room for a runner, or says why none can be started right now. */
export function createRoom(app: FastifyInstance, options: NewRoom): { room: RoomRow } | Refusal {
  const { db } = app;
  const refused = cannotStart(app, options.gameId);
  if (refused) return refused;
  const id = randomUUID();
  const t = now();
  db.prepare("INSERT INTO rooms (id, game_id, code, created_by, public, max_players, pinned, launch_args, created_at, last_active_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    id, options.gameId, newInviteCode(db, options.gameId), options.createdBy,
    options.public ? 1 : 0, options.maxPlayers, options.pinned ? 1 : 0, options.launchArgs ?? null, t, t,
  );
  const room = db.prepare("SELECT * FROM rooms WHERE id = ?").get(id) as unknown as RoomRow;
  app.roomLogs.open(id, room.game_id, room.code);
  return { room };
}

/** Queues a stopped or failed room again: same invite code and launch parameters. */
export function restartRoom(app: FastifyInstance, room: RoomRow): Refusal | undefined {
  const refused = cannotStart(app, room.game_id);
  if (refused) return refused;
  const t = now();
  // created_at is the start time: the start timeout counts from it.
  app.db.prepare("UPDATE rooms SET status = 'starting', error = '', ever_joined = 0, runner_id = NULL, key_hash = NULL, created_at = ?, last_active_at = ? WHERE id = ?")
    .run(t, t, room.id);
  app.roomLogs.append(room.id, room.game_id, room.code, "--- started again ---\n");
  return undefined;
}

function cannotStart(app: FastifyInstance, gameId: string): Refusal | undefined {
  const { db, config } = app;
  if (!roomsEnabled(db, config, gameId)) {
    return { status: 403, error: "rooms_disabled", message: "This game does not use managed servers." };
  }
  const active = (db.prepare("SELECT COUNT(*) AS n FROM rooms WHERE status IN ('starting', 'ready')").get() as { n: number }).n;
  if (active >= config.roomMaxTotal) return { status: 503, error: "no_capacity", message: "All game servers are busy. Try again shortly." };
  const quotas = quotasFor(app, gameId);
  if (quotas) {
    const starting = (db.prepare("SELECT COUNT(*) AS n FROM rooms WHERE game_id = ? AND status = 'starting'").get(gameId) as { n: number }).n;
    if (countServers(db, gameId) + starting >= quotas.maxServers) {
      return { status: 429, error: "quota_exceeded", message: "This game has reached its server limit." };
    }
  }
  if (!liveRunners(app).some((r) => runnerCanServe(db, r, gameId))) {
    return { status: 503, error: "no_runner", message: "No server host is available for this game right now." };
  }
  return undefined;
}

/** May players of this game create rooms? Hosted: the developer chose "managed" and the operator allowed it. */
export function roomsEnabled(db: Db, config: Config, gameId: string): boolean {
  if (!config.runnerKey) return false;
  if (!config.hostedMode) return true;
  const game = db.prepare("SELECT server_mode, managed_allowed FROM games WHERE id = ?").get(gameId) as
    | { server_mode: string; managed_allowed: number }
    | undefined;
  return !!game && game.server_mode === "managed" && game.managed_allowed === 1;
}

export const latestBuild = (db: Db, gameId: string, platform: Platform): { id: string; size: number } | undefined =>
  db
    .prepare("SELECT id, size FROM server_builds WHERE game_id = ? AND platform = ? AND status = 'ready' ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .get(gameId, platform) as { id: string; size: number } | undefined;

export const runnerCanServe = (db: Db, runner: RunnerInfo, gameId: string): boolean =>
  !!latestBuild(db, gameId, runner.platform) || runner.localGames.includes("*") || runner.localGames.includes(gameId);

export const liveRunners = (app: FastifyInstance): RunnerInfo[] =>
  [...app.runners.values()].filter((r) => r.lastSeen >= now() - RUNNER_TTL_MS);

/** The uploaded archive. The name says .tar.gz for old uploads' sake; it may hold a zip (the runner looks inside). */
export const buildFile = (config: Config, gameId: string, buildId: string): string =>
  join(config.buildsDir, gameId, `${buildId}.tar.gz`);

export function removeGameBuildFiles(config: Config, gameId: string): void {
  // "." and ".." are valid game id characters: never let them reach a recursive delete.
  if (gameId === "." || gameId === "..") return;
  rmSync(join(config.buildsDir, gameId), { recursive: true, force: true });
}
