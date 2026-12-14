import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteShorthandOptions } from "fastify";
import { audit } from "../audit.js";
import { GAME_ID_PATTERN, gameUsable, getGame } from "../game.js";
import { MIME, PUBLIC_DIR, SECURITY_HEADERS } from "./admin.js";
import type { GameRef } from "./game-manager.js";

/**
 * The public leaderboard page a game can link to: /leaderboards/<gameId>?board=<name>&player=<playerId>.
 * It reads /public/leaderboards/<gameId>, which is outside /v1 on purpose: a web page has no build key to send.
 * Hosted mode: off until the developer switches it on. Self-host: always on (/v1/leaderboards is open there anyway).
 * Only names, ranks, scores and dates leave through here, never player ids; banned players are left out.
 */

const PAGE_DIR = join(PUBLIC_DIR, "leaderboard");
const PAGE_SIZE = 50;
const idPattern = GAME_ID_PATTERN.source;

interface Row {
  rank: number;
  player_id: string;
  display_name: string;
  score: number;
  updated_at: number;
}

export default async function leaderboardPageRoutes(app: FastifyInstance) {
  const { db, config } = app;
  const limit = { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } };

  const file = (name: string) => async (_request: FastifyRequest, reply: FastifyReply) => {
    const body = await readFile(join(PAGE_DIR, name));
    const type = MIME[name.slice(name.lastIndexOf("."))] ?? "application/octet-stream";
    return reply.headers({ ...SECURITY_HEADERS, "cache-control": "no-cache", "content-type": type }).send(body);
  };
  app.get("/leaderboards/:gameId", file("index.html"));
  app.get("/leaderboards/assets/page.js", file("page.js"));
  app.get("/leaderboards/assets/page.css", file("page.css"));

  /** The game's name, or undefined when it has no public page. */
  const publicGame = (gameId: string): string | undefined => {
    if (!config.hostedMode) return gameId;
    const game = getGame(db, gameId);
    if (!gameUsable(game)) return undefined;
    const row = db.prepare("SELECT public_leaderboards FROM games WHERE id = ?").get(gameId) as { public_leaderboards: number };
    return row.public_leaderboards === 1 ? game.name : undefined;
  };

  const ranked = `
    SELECT RANK() OVER (ORDER BY s.score DESC) AS rank, s.player_id, p.display_name, s.score, s.updated_at
    FROM scores s JOIN players p ON p.id = s.player_id AND p.game_id = s.game_id
    WHERE s.game_id = ? AND s.board = ? AND p.banned_at IS NULL`;

  app.get<{ Params: { gameId: string }; Querystring: { board?: string; search?: string; player?: string; offset: number } }>(
    "/public/leaderboards/:gameId",
    {
      ...limit,
      schema: {
        params: { type: "object", properties: { gameId: { type: "string", pattern: idPattern } } },
        querystring: {
          type: "object",
          properties: {
            board: { type: "string", maxLength: 64 },
            search: { type: "string", maxLength: 32 },
            player: { type: "string", maxLength: 64 },
            offset: { type: "integer", minimum: 0, default: 0 },
          },
        },
      },
    },
    async (request, reply) => {
      const { gameId } = request.params;
      const name = publicGame(gameId);
      if (name === undefined) return reply.code(404).send({ error: "not_found", message: "This game has no public leaderboard page." });
      const boards = (db.prepare("SELECT DISTINCT board FROM scores WHERE game_id = ? ORDER BY board LIMIT 200").all(gameId) as { board: string }[]).map((r) => r.board);
      const board = request.query.board && boards.includes(request.query.board) ? request.query.board : (boards[0] ?? "");
      const search = request.query.search?.trim() ?? "";
      const like = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
      const filter = search ? " WHERE display_name LIKE ? ESCAPE '\\'" : "";
      const args = search ? [gameId, board, like] : [gameId, board];
      const total = (db.prepare(`SELECT COUNT(*) AS n FROM (${ranked})${filter}`).get(...args) as { n: number }).n;
      // Ranks are computed over the whole board first, so a searched player keeps their real place.
      const rows = db
        .prepare(`SELECT * FROM (${ranked})${filter} ORDER BY rank ASC, updated_at ASC LIMIT ? OFFSET ?`)
        .all(...args, PAGE_SIZE, request.query.offset) as unknown as Row[];
      const player = request.query.player ?? "";
      const mine = player ? (db.prepare(`SELECT * FROM (${ranked}) WHERE player_id = ?`).get(gameId, board, player) as Row | undefined) : undefined;
      const view = (r: Row) => ({ rank: r.rank, displayName: r.display_name, score: r.score, updatedAt: r.updated_at, you: r.player_id === player });
      reply.header("cache-control", "no-store");
      return { game: name, boards, board, total, pageSize: PAGE_SIZE, offset: request.query.offset, entries: rows.map(view), you: mine ? view(mine) : null };
    },
  );
}

/** Developer portal switch for the page (hosted mode). */
export function registerLeaderboardSwitch(
  app: FastifyInstance,
  scope: { base: string; routeOptions: RouteShorthandOptions; resolve: (request: FastifyRequest) => GameRef | undefined; actor: (request: FastifyRequest) => string },
): void {
  const { db, config } = app;
  const view = (gameId: string) => ({
    enabled: (db.prepare("SELECT public_leaderboards FROM games WHERE id = ?").get(gameId) as { public_leaderboards: number }).public_leaderboards === 1,
    url: `${config.publicUrl}/leaderboards/${encodeURIComponent(gameId)}`,
  });
  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "not_found", message: "No such game." });

  app.get(`${scope.base}/leaderboard-page`, scope.routeOptions, async (request, reply) => {
    const game = scope.resolve(request);
    return game ? view(game.id) : notFound(reply);
  });

  app.put<{ Body: { enabled: boolean } }>(
    `${scope.base}/leaderboard-page`,
    { ...scope.routeOptions, schema: { body: { type: "object", required: ["enabled"], additionalProperties: false, properties: { enabled: { type: "boolean" } } } } },
    async (request, reply) => {
      const game = scope.resolve(request);
      if (!game) return notFound(reply);
      db.prepare("UPDATE games SET public_leaderboards = ? WHERE id = ?").run(request.body.enabled ? 1 : 0, game.id);
      audit(db, scope.actor(request), "game.public_leaderboards", game.id, { enabled: request.body.enabled });
      return view(game.id);
    },
  );
}
