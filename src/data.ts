import type { Db } from "./db.js";

/**
 * Data helpers that always take a game id. Routes call these (or put game_id in their own queries) with request.gameId,
 * never with an id taken from a body or URL, so one game can't reach another game's rows.
 */

export const countPlayers = (db: Db, gameId: string): number =>
  (db.prepare("SELECT COUNT(*) AS n FROM players WHERE game_id = ?").get(gameId) as { n: number }).n;

export const countServers = (db: Db, gameId: string): number =>
  (db.prepare("SELECT COUNT(*) AS n FROM servers WHERE game_id = ?").get(gameId) as { n: number }).n;

export const saveBytes = (db: Db, gameId: string): number =>
  (db.prepare("SELECT COALESCE(SUM(length(data)), 0) AS n FROM saves WHERE game_id = ?").get(gameId) as { n: number }).n;

export const playerInGame = (db: Db, gameId: string, playerId: string): boolean =>
  db.prepare("SELECT 1 FROM players WHERE game_id = ? AND id = ?").get(gameId, playerId) !== undefined;

/** Deletes everything one player owns in one game (GDPR-style). Returns false when the player is not in that game. */
export function deletePlayerData(db: Db, gameId: string, playerId: string): boolean {
  if (!playerInGame(db, gameId, playerId)) return false;
  db.exec("BEGIN");
  try {
    for (const table of ["player_achievements", "player_stats", "scores", "saves", "identities", "installs"]) {
      db.prepare(`DELETE FROM ${table} WHERE game_id = ? AND player_id = ?`).run(gameId, playerId);
    }
    db.prepare("DELETE FROM players WHERE game_id = ? AND id = ?").run(gameId, playerId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return true;
}

/**
 * Moves one player's progress into another player of the same game and deletes the first. Cannot be undone.
 * Where both have something: the better score, the higher stat, the earlier unlock and the target's save win.
 * The device moves too (so its guest login opens the target) unless the target already has a device of its own.
 */
export function mergePlayers(db: Db, gameId: string, from: string, into: string): void {
  if (from === into) return;
  const move = (sql: string) => db.prepare(sql).run(into, gameId, from);
  db.exec("BEGIN");
  try {
    move(`INSERT INTO scores (game_id, board, player_id, score, updated_at)
          SELECT game_id, board, ?, score, updated_at FROM scores WHERE game_id = ? AND player_id = ?
          ON CONFLICT (game_id, board, player_id) DO UPDATE SET score = excluded.score, updated_at = excluded.updated_at
          WHERE excluded.score > scores.score`);
    move(`INSERT INTO player_stats (game_id, player_id, stat, value)
          SELECT game_id, ?, stat, value FROM player_stats WHERE game_id = ? AND player_id = ?
          ON CONFLICT (game_id, player_id, stat) DO UPDATE SET value = max(value, excluded.value)`);
    move(`INSERT INTO player_achievements (game_id, player_id, achievement_id, unlocked_at)
          SELECT game_id, ?, achievement_id, unlocked_at FROM player_achievements WHERE game_id = ? AND player_id = ?
          ON CONFLICT (game_id, player_id, achievement_id) DO UPDATE SET unlocked_at = min(unlocked_at, excluded.unlocked_at)`);
    move(`INSERT OR IGNORE INTO saves (game_id, player_id, slot, data, updated_at)
          SELECT game_id, ?, slot, data, updated_at FROM saves WHERE game_id = ? AND player_id = ?`);
    const device = db.prepare("SELECT device_hash FROM players WHERE game_id = ? AND id = ?").get(gameId, from) as { device_hash: string | null } | undefined;
    for (const table of ["player_achievements", "player_stats", "scores", "saves", "identities", "installs"]) {
      db.prepare(`DELETE FROM ${table} WHERE game_id = ? AND player_id = ?`).run(gameId, from);
    }
    db.prepare("DELETE FROM players WHERE game_id = ? AND id = ?").run(gameId, from);
    db.prepare("UPDATE players SET device_hash = COALESCE(device_hash, ?) WHERE game_id = ? AND id = ?").run(device?.device_hash ?? null, gameId, into);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** External logins linked to a player, e.g. ["itch"]. */
export const linkedProviders = (db: Db, gameId: string, playerId: string): string[] =>
  (db.prepare("SELECT provider FROM identities WHERE game_id = ? AND player_id = ? ORDER BY provider").all(gameId, playerId) as { provider: string }[])
    .map((r) => r.provider);

const GAME_TABLES = ["player_achievements", "player_stats", "achievement_defs", "scores", "saves", "identities", "installs", "servers", "players", "api_keys", "rooms", "server_builds"];

function deleteGameRows(db: Db, gameId: string): void {
  for (const table of GAME_TABLES) db.prepare(`DELETE FROM ${table} WHERE game_id = ?`).run(gameId);
  db.prepare("DELETE FROM games WHERE id = ?").run(gameId);
}

/** Deletes a game and ALL of its data: players, scores, saves, identities, installs, servers, achievements, keys. */
export function deleteGameData(db: Db, gameId: string): void {
  db.exec("BEGIN");
  try {
    deleteGameRows(db, gameId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Deletes a developer, every game they own and all of those games' data, in one transaction. Returns the game ids. */
export function deleteDeveloperData(db: Db, developerId: string): string[] {
  const games = (db.prepare("SELECT id FROM games WHERE developer_id = ?").all(developerId) as { id: string }[]).map((g) => g.id);
  db.exec("BEGIN");
  try {
    for (const id of games) deleteGameRows(db, id);
    db.prepare("DELETE FROM developers WHERE id = ?").run(developerId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return games;
}
