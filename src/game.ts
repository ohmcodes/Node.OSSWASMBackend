import type { FastifyInstance, FastifyRequest } from "fastify";
import { type Db, now } from "./db.js";
import { DEFAULT_GAME_ID } from "./config.js";
import { effectiveQuotas, RequestCounter } from "./quotas.js";
import { lookupKey, touchKey } from "./secrets.js";

/**
 * The single place that decides which game a request is about.
 *
 *   X-Game-Id    public id of the game (not a secret). Hosted mode: required on every /v1 request except
 *                /v1/dev/*, /v1/admin/* and the itch.io callback, and it must name an active game of an approved developer.
 *                Self-host mode: optional, missing means "default".
 *   X-Build-Key  optional public key of a client build (kind "build"). If the game has any active build key, hosted mode
 *                requires a valid one, so a leaked or old build can be blocked. Identification, not a secret.
 *
 * After this hook runs, routes read request.gameId and pass it to every query. Route code never reads the headers itself.
 */

declare module "fastify" {
  interface FastifyRequest {
    /** The game this request is about ("" on routes that are not game scoped). */
    gameId: string;
    /** True when the client sent X-Game-Id (self-host mode defaults to "default" otherwise). */
    gameExplicit: boolean;
  }
  interface FastifyInstance {
    requestCounter: RequestCounter;
  }
}

export const GAME_ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

export interface GameRow {
  id: string;
  developer_id: string | null;
  name: string;
  status: "active" | "suspended";
  quotas: string;
  created_at: number;
  dev_status: string | null;
}

const GAME_SQL = `SELECT g.*, d.status AS dev_status FROM games g LEFT JOIN developers d ON d.id = g.developer_id WHERE g.id = ?`;

export function getGame(db: Db, id: string): GameRow | undefined {
  return db.prepare(GAME_SQL).get(id) as GameRow | undefined;
}

/** A game works only while it is active and its developer is approved. */
export const gameUsable = (row: GameRow | undefined): row is GameRow =>
  !!row && row.status === "active" && row.dev_status === "approved";

const HOSTED_EXEMPT = ["/v1/dev/", "/v1/admin/", "/v1/runner/", "/v1/auth/itch/callback"];

export function registerGameScope(app: FastifyInstance): void {
  const { db, config } = app;
  app.decorateRequest("gameId", "");
  app.decorateRequest("gameExplicit", false);
  app.decorate("requestCounter", new RequestCounter());

  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    if (request.method === "OPTIONS" || !path.startsWith("/v1/")) return;

    const raw = request.headers["x-game-id"];
    const header = typeof raw === "string" ? raw.trim() : undefined;
    if (header !== undefined && header !== "" && !GAME_ID_PATTERN.test(header)) {
      return reply.code(400).send({ error: "bad_game_id", message: "X-Game-Id is not a valid game id." });
    }
    request.gameExplicit = !!header;

    if (!config.hostedMode) {
      request.gameId = header || DEFAULT_GAME_ID;
      return;
    }
    if (HOSTED_EXEMPT.some((p) => path.startsWith(p))) return;

    if (!header) {
      return reply.code(400).send({ error: "game_id_required", message: "Send your game id in the X-Game-Id header." });
    }
    const game = getGame(db, header);
    if (!game) return reply.code(400).send({ error: "unknown_game", message: "Unknown game id." });
    if (!gameUsable(game)) return reply.code(403).send({ error: "game_unavailable", message: "This game is suspended." });
    request.gameId = game.id;

    // Build key: if the game issued any, every client request must present a valid one.
    const issued = db
      .prepare("SELECT COUNT(*) AS n FROM api_keys WHERE game_id = ? AND kind = 'build' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)")
      .get(game.id, now()) as { n: number };
    if (issued.n > 0) {
      const presented = request.headers["x-build-key"];
      const key = lookupKey(db, typeof presented === "string" ? presented : undefined, "build");
      if (!key || key.game_id !== game.id) {
        return reply.code(403).send({ error: "build_not_allowed", message: "This build of the game is not allowed. Update the game." });
      }
      touchKey(db, key);
    }

    const limit = effectiveQuotas(config, game.quotas).requestsPerMinute;
    const hit = app.requestCounter.hit(game.id, limit);
    if (!hit.allowed) {
      return reply
        .code(429)
        .header("retry-after", String(hit.retryAfter))
        .send({ error: "quota_exceeded", message: "This game is over its request limit. Try again shortly." });
    }
  });
}

/**
 * May a request for request.gameId act on a row owned by `rowGameId` through a server credential?
 * Hosted: only the same game. Self-host: same game, or any game when the caller sent no X-Game-Id (dedicated
 * servers registered with a "gameId@key" never needed the header).
 */
export function sameGame(request: FastifyRequest, rowGameId: string): boolean {
  if (rowGameId === request.gameId) return true;
  return !request.server.config.hostedMode && !request.gameExplicit;
}

/** Quotas are enforced only in hosted mode; returns null in self-host mode. */
export function quotasFor(app: FastifyInstance, gameId: string) {
  if (!app.config.hostedMode) return null;
  const row = getGame(app.db, gameId);
  return row ? effectiveQuotas(app.config, row.quotas) : null;
}
