import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { playerClaims, safeEqual, serverTokenHeader, sha256 } from "../auth.js";
import { splitKey } from "../config.js";
import { playerInGame } from "../data.js";
import { now } from "../db.js";
import { lookupKey, serverKeyOk, touchKey } from "../secrets.js";

/**
 * Data-driven achievements. The game publishes its list (PUT, developer key); the backend never contains game
 * logic: it stores generic per-player stats and evaluates declarative conditions against them.
 *
 * Condition grammar (max depth 4, max 16 nodes):
 *   { "type": "unlock" }                                  only an explicit server unlock awards it
 *   { "type": "stat_gte", "stat": "kills", "value": 100 }  awarded when the player's stat reaches value
 *   { "type": "all_of" | "any_of", "of": [ ...conditions ] }
 *
 * Only dedicated servers (server id + token) report stats or unlock; clients can only read. Stats and ids that the
 * published list doesn't mention are rejected, so the list saved per game is the only thing that can be earned.
 */

export type Condition =
  | { type: "unlock" }
  | { type: "stat_gte"; stat: string; value: number }
  | { type: "all_of" | "any_of"; of: Condition[] };

interface DefInput {
  id: string;
  title: string;
  description?: string;
  icon?: string;
  hidden?: boolean;
  points?: number;
  condition?: Condition;
}

interface DefRow {
  id: string;
  title: string;
  description: string;
  icon: string;
  hidden: number;
  points: number;
  condition: string;
}

const NAME = "^[A-Za-z0-9_.-]{1,64}$";
const MAX_DEFS = 500;
const MAX_NODES = 16;
const MAX_DEPTH = 4;

class ConditionError extends Error {}

/** Throws ConditionError when the condition is malformed; returns the stats it references. */
export function validateCondition(c: unknown, depth = 1, counter = { n: 0 }): string[] {
  if (depth > MAX_DEPTH) throw new ConditionError(`condition nested deeper than ${MAX_DEPTH}`);
  if (++counter.n > MAX_NODES) throw new ConditionError(`condition has more than ${MAX_NODES} nodes`);
  if (!c || typeof c !== "object") throw new ConditionError("condition must be an object");
  const cond = c as Record<string, unknown>;
  switch (cond.type) {
    case "unlock":
      return [];
    case "stat_gte":
      if (typeof cond.stat !== "string" || !new RegExp(NAME).test(cond.stat)) throw new ConditionError("stat_gte needs a valid stat name");
      if (typeof cond.value !== "number" || !Number.isFinite(cond.value)) throw new ConditionError("stat_gte needs a numeric value");
      return [cond.stat];
    case "all_of":
    case "any_of": {
      if (!Array.isArray(cond.of) || cond.of.length === 0) throw new ConditionError(`${cond.type} needs a non-empty "of" list`);
      return cond.of.flatMap((child) => validateCondition(child, depth + 1, counter));
    }
    default:
      throw new ConditionError(`unknown condition type "${String(cond.type)}"`);
  }
}

/** Pure function of the player's stats. "unlock" is never satisfied by stats alone. */
export function evaluate(c: Condition, stats: Map<string, number>): boolean {
  switch (c.type) {
    case "unlock":
      return false;
    case "stat_gte":
      return (stats.get(c.stat) ?? 0) >= c.value;
    case "all_of":
      return c.of.every((x) => evaluate(x, stats));
    case "any_of":
      return c.of.some((x) => evaluate(x, stats));
  }
}

/** Progress of the simplest case (a single stat_gte) for progress bars; null otherwise. */
function progressOf(c: Condition, stats: Map<string, number>): { current: number; target: number } | null {
  if (c.type !== "stat_gte") return null;
  return { current: Math.min(stats.get(c.stat) ?? 0, c.value), target: c.value };
}

export default async function achievementRoutes(app: FastifyInstance) {
  const { db, config } = app;

  // Hosted: the game in the URL must be the game of the request (X-Game-Id); the data below is keyed by the URL game.
  app.addHook("onRequest", async (request, reply) => {
    const gameId = (request.params as { gameId?: string } | undefined)?.gameId;
    if (config.hostedMode && gameId !== undefined && gameId !== request.gameId) {
      return reply.code(403).send({ error: "wrong_game", message: "The game in the URL does not match X-Game-Id." });
    }
  });

  const gameParams = {
    type: "object",
    required: ["gameId"],
    properties: { gameId: { type: "string", pattern: NAME } },
  } as const;

  const listDefs = db.prepare("SELECT * FROM achievement_defs WHERE game_id = ? ORDER BY sort");
  const getDef = db.prepare("SELECT * FROM achievement_defs WHERE game_id = ? AND id = ?");
  const deleteDefs = db.prepare("DELETE FROM achievement_defs WHERE game_id = ?");
  const insertDef = db.prepare(`
    INSERT INTO achievement_defs (game_id, id, title, description, icon, hidden, points, condition, sort, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const getStats = db.prepare("SELECT stat, value FROM player_stats WHERE game_id = ? AND player_id = ?");
  const upsertStat = db.prepare(`
    INSERT INTO player_stats (game_id, player_id, stat, value) VALUES (?, ?, ?, ?)
    ON CONFLICT (game_id, player_id, stat) DO UPDATE SET value = excluded.value`);
  const getUnlocked = db.prepare("SELECT achievement_id, unlocked_at FROM player_achievements WHERE game_id = ? AND player_id = ?");
  const insertUnlock = db.prepare("INSERT OR IGNORE INTO player_achievements (game_id, player_id, achievement_id, unlocked_at) VALUES (?, ?, ?, ?)");
  // Rarity = share of this game's players (anyone with a stat or an unlock) who unlocked it.
  const countPlayers = db.prepare(`
    SELECT COUNT(*) AS n FROM (
      SELECT player_id FROM player_stats WHERE game_id = ?
      UNION SELECT player_id FROM player_achievements WHERE game_id = ?)`);
  const countUnlocks = db.prepare("SELECT achievement_id AS id, COUNT(*) AS n FROM player_achievements WHERE game_id = ? GROUP BY achievement_id");
  const serverRow = db.prepare("SELECT token_hash, game_id, key_id FROM servers WHERE id = ?");

  const statsOf = (gameId: string, playerId: string) => {
    const map = new Map<string, number>();
    for (const r of getStats.all(gameId, playerId) as { stat: string; value: number }[]) map.set(r.stat, r.value);
    return map;
  };

  const shape = (r: DefRow, unlockedAt: number | undefined, stats: Map<string, number> | undefined, rarity: number) => {
    const secret = r.hidden === 1 && unlockedAt === undefined;
    const condition = JSON.parse(r.condition) as Condition;
    return {
      id: r.id,
      title: secret ? "Hidden achievement" : r.title,
      description: secret ? "" : r.description,
      icon: r.icon,
      hidden: r.hidden === 1,
      points: r.points,
      unlocked: unlockedAt !== undefined,
      unlockedAt: unlockedAt ?? null,
      progress: stats && !secret ? progressOf(condition, stats) : null,
      rarity,
    };
  };

  /** x-server-id + x-server-token must belong to a registered server of this game. */
  const requireGameServer = async (request: FastifyRequest<{ Params: { gameId: string } }>, reply: FastifyReply) => {
    const id = request.headers["x-server-id"];
    const token = serverTokenHeader(request);
    const row = typeof id === "string" ? (serverRow.get(id) as { token_hash: string; game_id: string; key_id: string | null } | undefined) : undefined;
    if (!row || !token || !safeEqual(sha256(token), row.token_hash) || !serverKeyOk(db, config.hostedMode, row.key_id)) {
      return reply.code(401).send({ error: "unauthorized", message: "Bad server credentials (x-server-id, x-server-token)." });
    }
    if (row.game_id !== request.params.gameId) {
      return reply.code(403).send({ error: "forbidden", message: "This server belongs to another game." });
    }
  };

  /** Unlocks, returns the achievement ids newly unlocked. */
  const award = (gameId: string, playerId: string, ids: string[]): string[] => {
    const fresh: string[] = [];
    for (const id of ids) {
      if (Number(insertUnlock.run(gameId, playerId, id, now()).changes) > 0) fresh.push(id);
    }
    return fresh;
  };

  // ---- publish (developer) ---------------------------------------------------------------------------------

  app.put<{ Params: { gameId: string }; Body: { achievements: DefInput[] } }>(
    "/v1/games/:gameId/achievements",
    {
      schema: {
        params: gameParams,
        body: {
          type: "object",
          required: ["achievements"],
          additionalProperties: false,
          properties: {
            achievements: {
              type: "array",
              maxItems: MAX_DEFS,
              items: {
                type: "object",
                required: ["id", "title"],
                additionalProperties: false,
                properties: {
                  id: { type: "string", pattern: NAME },
                  title: { type: "string", minLength: 1, maxLength: 80 },
                  description: { type: "string", maxLength: 300 },
                  icon: { type: "string", maxLength: 256 },
                  hidden: { type: "boolean" },
                  points: { type: "integer", minimum: 0, maximum: 10000 },
                  condition: { type: "object" },
                },
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const raw = request.headers["x-dev-key"];
      const { gameId } = request.params;
      if (config.hostedMode) {
        // Hosted: database keys of kind "dev", bound to one game.
        const key = lookupKey(db, typeof raw === "string" ? raw : undefined, "dev");
        if (!key) return reply.code(401).send({ error: "unauthorized", message: "Missing or wrong x-dev-key." });
        if (key.game_id !== gameId) {
          return reply.code(403).send({ error: "forbidden", message: "This developer key belongs to another game." });
        }
        touchKey(db, key);
      } else {
        const entry = typeof raw === "string" && raw ? config.devKeys.find((k) => safeEqual(splitKey(k).key, raw) || safeEqual(k, raw)) : undefined;
        if (!entry) return reply.code(401).send({ error: "unauthorized", message: "Missing or wrong x-dev-key." });
        if (splitKey(entry).gameId !== gameId) {
          return reply.code(403).send({ error: "forbidden", message: "This developer key belongs to another game." });
        }
      }

      const seen = new Set<string>();
      const stats = new Set<string>();
      const defs = request.body.achievements;
      for (const d of defs) {
        if (seen.has(d.id)) return reply.code(400).send({ error: "bad_request", message: `Duplicate achievement id "${d.id}".` });
        seen.add(d.id);
        try {
          for (const s of validateCondition(d.condition ?? { type: "unlock" })) stats.add(s);
        } catch (e) {
          return reply.code(400).send({ error: "bad_condition", message: `${d.id}: ${(e as Error).message}` });
        }
      }

      db.exec("BEGIN");
      try {
        deleteDefs.run(gameId);
        defs.forEach((d, i) =>
          insertDef.run(
            gameId, d.id, d.title, d.description ?? "", d.icon ?? "", d.hidden ? 1 : 0, d.points ?? 0,
            JSON.stringify(d.condition ?? { type: "unlock" }), i, now(),
          ),
        );
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      request.log.info({ gameId, count: defs.length }, "achievements published");
      return { count: defs.length, stats: [...stats].sort() };
    },
  );

  // ---- read (clients) ------------------------------------------------------------------------------------

  app.get<{ Params: { gameId: string } }>(
    "/v1/games/:gameId/achievements",
    { schema: { params: gameParams } },
    async (request) => {
      const { gameId } = request.params;
      let playerId: string | undefined;
      if (request.headers.authorization) {
        playerId = (await playerClaims(request))?.sub; // anonymous read when the token is missing, invalid or for another game
      }
      const unlocked = new Map<string, number>();
      let stats: Map<string, number> | undefined;
      if (playerId) {
        for (const r of getUnlocked.all(gameId, playerId) as { achievement_id: string; unlocked_at: number }[]) {
          unlocked.set(r.achievement_id, r.unlocked_at);
        }
        stats = statsOf(gameId, playerId);
      }
      const rows = listDefs.all(gameId) as unknown as DefRow[];
      const players = (countPlayers.get(gameId, gameId) as { n: number }).n;
      const counts = new Map((countUnlocks.all(gameId) as { id: string; n: number }[]).map((r) => [r.id, r.n]));
      const rarityOf = (id: string) => (players > 0 ? Math.min(100, Math.round(((counts.get(id) ?? 0) / players) * 1000) / 10) : 0);
      const achievements = rows.map((r) => shape(r, unlocked.get(r.id), stats, rarityOf(r.id)));
      return {
        gameId,
        players,
        achievements,
        unlockedCount: achievements.filter((a) => a.unlocked).length,
        pointsEarned: achievements.filter((a) => a.unlocked).reduce((n, a) => n + a.points, 0),
      };
    },
  );

  // ---- report (dedicated servers) -----------------------------------------------------------------------

  app.post<{ Params: { gameId: string }; Body: { playerId: string; stat: string; delta?: number; value?: number } }>(
    "/v1/games/:gameId/stats",
    {
      preHandler: requireGameServer,
      schema: {
        params: gameParams,
        body: {
          type: "object",
          required: ["playerId", "stat"],
          additionalProperties: false,
          properties: {
            playerId: { type: "string", format: "uuid" },
            stat: { type: "string", pattern: NAME },
            delta: { type: "number" },
            value: { type: "number" },
          },
        },
      },
    },
    async (request, reply) => {
      const { gameId } = request.params;
      const { playerId, stat, delta, value } = request.body;
      if ((delta === undefined) === (value === undefined)) {
        return reply.code(400).send({ error: "bad_request", message: "Send exactly one of delta or value." });
      }
      if (!playerInGame(db, request.gameId, playerId)) return reply.code(404).send({ error: "player_not_found" });

      const defs = listDefs.all(gameId) as unknown as DefRow[];
      const known = new Set<string>();
      for (const d of defs) for (const s of validateCondition(JSON.parse(d.condition))) known.add(s);
      if (!known.has(stat)) {
        return reply.code(400).send({ error: "unknown_stat", message: `"${stat}" is not used by any published achievement.` });
      }

      const stats = statsOf(gameId, playerId);
      const next = value !== undefined ? value : (stats.get(stat) ?? 0) + (delta as number);
      upsertStat.run(gameId, playerId, stat, next);
      stats.set(stat, next);

      const already = new Set((getUnlocked.all(gameId, playerId) as { achievement_id: string }[]).map((r) => r.achievement_id));
      const earned = defs
        .filter((d) => !already.has(d.id) && evaluate(JSON.parse(d.condition) as Condition, stats))
        .map((d) => d.id);
      const unlocked = award(gameId, playerId, earned);
      return { stat, value: next, unlocked };
    },
  );

  app.post<{ Params: { gameId: string; id: string }; Body: { playerId: string } }>(
    "/v1/games/:gameId/achievements/:id/unlock",
    {
      preHandler: requireGameServer,
      schema: {
        params: { type: "object", required: ["gameId", "id"], properties: { ...gameParams.properties, id: { type: "string", pattern: NAME } } },
        body: { type: "object", required: ["playerId"], additionalProperties: false, properties: { playerId: { type: "string", format: "uuid" } } },
      },
    },
    async (request, reply) => {
      const { gameId, id } = request.params;
      if (!getDef.get(gameId, id)) return reply.code(404).send({ error: "unknown_achievement", message: `"${id}" is not in the published list.` });
      if (!playerInGame(db, request.gameId, request.body.playerId)) return reply.code(404).send({ error: "player_not_found" });
      const unlocked = award(gameId, request.body.playerId, [id]);
      return { id, newlyUnlocked: unlocked.length > 0 };
    },
  );
}
