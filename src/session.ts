import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { sha256 } from "./auth.js";
import { type Db, now } from "./db.js";
import { generateKey } from "./secrets.js";

export interface PlayerRow {
  id: string;
  display_name: string;
  created_at: number;
}

/** True when the developer of the game banned this player (hosted mode; the column is always NULL in self-host mode). */
export const isBanned = (db: Db, gameId: string, playerId: string): boolean =>
  db.prepare("SELECT 1 FROM players WHERE game_id = ? AND id = ? AND banned_at IS NOT NULL").get(gameId, playerId) !== undefined;

/** A short-lived access token for a player of one game. */
export function issueToken(app: FastifyInstance, gameId: string, row: PlayerRow) {
  const expiresIn = app.config.playerTokenTtl;
  return {
    token: app.jwt.sign({ typ: "player", sub: row.id, name: row.display_name, gid: gameId }, { expiresIn }),
    expiresIn,
    player: { id: row.id, displayName: row.display_name, createdAt: row.created_at },
  };
}

/**
 * The per-install credential: one per player and game. A login (guest or provider) rotates it, so the secret from an
 * earlier login stops working. The secret is returned once; only its hash is stored.
 * Returns undefined when the install was revoked: that player stays locked out of logging in.
 */
export function rotateInstall(db: Db, gameId: string, playerId: string): { id: string; secret: string } | undefined {
  const key = generateKey("install");
  const existing = db.prepare("SELECT id, revoked_at FROM installs WHERE game_id = ? AND player_id = ?").get(gameId, playerId) as
    | { id: string; revoked_at: number | null }
    | undefined;
  if (existing) {
    if (existing.revoked_at !== null) return undefined;
    db.prepare("UPDATE installs SET secret_hash = ?, last_used_at = ? WHERE id = ?").run(key.hash, now(), existing.id);
    return { id: existing.id, secret: key.secret };
  }
  const id = randomUUID();
  db.prepare("INSERT INTO installs (id, game_id, player_id, secret_hash, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?)").run(
    id, gameId, playerId, key.hash, now(), now(),
  );
  return { id, secret: key.secret };
}

/** Full login response: token + player + install credential. undefined = the player was revoked. */
export function issueLogin(app: FastifyInstance, gameId: string, row: PlayerRow) {
  if (isBanned(app.db, gameId, row.id)) return undefined;
  const install = rotateInstall(app.db, gameId, row.id);
  if (!install) return undefined;
  return { ...issueToken(app, gameId, row), install };
}
