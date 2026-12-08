import { randomInt, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Config } from "./config.js";
import { type Db, now } from "./db.js";

/**
 * Invite codes, join tickets and the life cycle of managed rooms. A "room" is a player-created game: the runner starts a
 * dedicated server for it, that server registers like any other, and the room is closed when nobody is in it.
 */

// No 0/O or 1/I: codes are read out loud and typed by hand.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 6;
const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);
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
  status: "starting" | "ready" | "failed";
  runner_id: string | null;
  key_hash: string | null;
  server_id: string | null;
  ever_joined: number;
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

export function closeRoom(db: Db, roomId: string): void {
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
  const rooms = db.prepare("SELECT * FROM rooms").all() as unknown as RoomRow[];
  for (const room of rooms) {
    if (room.status === "starting") {
      if (t - room.created_at > config.roomStartTimeoutSeconds * 1000) failRoom(db, room.id, "The server did not start in time.");
    } else if (room.status === "failed") {
      if (t - room.last_active_at > FAILED_KEEP_MS) closeRoom(db, room.id);
    } else {
      const server = db.prepare("SELECT players, last_heartbeat FROM servers WHERE room_id = ?").get(room.id) as
        | { players: number; last_heartbeat: number }
        | undefined;
      if (!server || server.last_heartbeat < t - config.serverTtl * 1000) {
        closeRoom(db, room.id);
        continue;
      }
      const limit = room.ever_joined ? config.roomIdleSeconds : config.roomJoinTimeoutSeconds;
      if (server.players === 0 && t - room.last_active_at > limit * 1000) closeRoom(db, room.id);
    }
  }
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

export const buildFile = (config: Config, gameId: string, buildId: string): string =>
  join(config.buildsDir, gameId, `${buildId}.tar.gz`);

export function removeGameBuildFiles(config: Config, gameId: string): void {
  // "." and ".." are valid game id characters: never let them reach a recursive delete.
  if (gameId === "." || gameId === "..") return;
  rmSync(join(config.buildsDir, gameId), { recursive: true, force: true });
}
