import type { FastifyInstance, FastifyReply, FastifyRequest, RouteShorthandOptions } from "fastify";
import { audit } from "../audit.js";
import { GAME_ID_PATTERN, getGame } from "../game.js";
import { closeRoom, createRoom, liveRunners, roomsEnabled, runnerCanServe } from "../rooms.js";

/**
 * Managed servers by hand: list them, start one without a game client, stop one and read its log. Registered twice:
 * for the operator (every game) and for a developer (their own game only).
 */

interface Scope {
  base: string;
  routeOptions: RouteShorthandOptions;
  /** Developer: the game in the URL, undefined when it is not theirs. Left out for the operator (all games). */
  gameId?: (request: FastifyRequest) => string | undefined;
  actor: (request: FastifyRequest) => string;
}

interface Row {
  id: string;
  gameId: string;
  code: string;
  status: string;
  error: string;
  createdBy: string;
  public: number;
  pinned: number;
  createdAt: number;
  players: number | null;
  maxPlayers: number | null;
}

export function registerRoomControl(app: FastifyInstance, scope: Scope): void {
  const { db, config } = app;
  const { base, routeOptions, actor } = scope;
  const own = !!scope.gameId;

  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "not_found", message: own ? "No such game or server." : "No such server." });
  /** The game this request may touch: "" = all (operator), undefined = none. */
  const allowedGame = (request: FastifyRequest) => (scope.gameId ? scope.gameId(request) : "");
  const roomGame = (id: string) =>
    (db.prepare("SELECT game_id FROM rooms WHERE id = ?").get(id) as { game_id: string } | undefined)?.game_id;
  const idProps = own ? { id: { type: "string", pattern: GAME_ID_PATTERN.source } } : {};
  const roomParams = { type: "object", properties: { ...idProps, roomId: { type: "string", format: "uuid" } } };

  app.get(`${base}/rooms`, routeOptions, async (request, reply) => {
    const game = allowedGame(request);
    if (game === undefined) return notFound(reply);
    const select = `SELECT r.id, r.game_id AS gameId, r.code, r.status, r.error, r.created_by AS createdBy, r.public, r.pinned,
      r.created_at AS createdAt, s.players, s.max_players AS maxPlayers FROM rooms r LEFT JOIN servers s ON s.room_id = r.id`;
    const rows = (game
      ? db.prepare(`${select} WHERE r.game_id = ? ORDER BY r.created_at DESC LIMIT 200`).all(game)
      : db.prepare(`${select} ORDER BY r.created_at DESC LIMIT 200`).all()) as unknown as Row[];
    const live = new Set(rows.map((r) => r.id));
    const rooms = [
      ...rows.map(({ createdBy, ...r }) => ({
        ...r,
        public: !!r.public,
        keepRunning: !!r.pinned,
        startedBy: createdBy === "operator" ? "operator" : createdBy.startsWith("developer:") ? "developer" : "player",
      })),
      // Closed ones whose log is still around.
      ...app.roomLogs
        .list(game || undefined)
        .filter((l) => !live.has(l.id))
        .slice(0, 20)
        .map((l) => ({ id: l.id, gameId: l.gameId, code: l.code, status: "closed", error: "", players: null, maxPlayers: null })),
    ];
    const runners = liveRunners(app);
    return {
      available: !!config.runnerKey,
      runnerOnline: game ? runners.some((r) => runnerCanServe(db, r, game)) : runners.length > 0,
      enabled: game ? roomsEnabled(db, config, game) : !!config.runnerKey,
      // Operator of a hosted backend: the games a server can be started for.
      ...(!own && config.hostedMode
        ? { games: db.prepare("SELECT id, name FROM games WHERE managed_allowed = 1 AND server_mode = 'managed' ORDER BY name").all() }
        : {}),
      rooms,
    };
  });

  app.post<{ Body: { gameId?: string; public?: boolean; maxPlayers?: number; keepRunning?: boolean } }>(
    `${base}/rooms`,
    {
      ...routeOptions,
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            ...(own ? {} : { gameId: { type: "string", pattern: GAME_ID_PATTERN.source } }),
            public: { type: "boolean" },
            maxPlayers: { type: "integer", minimum: 1, maximum: 100 },
            keepRunning: { type: "boolean" },
          },
        },
      },
    },
    async (request, reply) => {
      const game = scope.gameId ? scope.gameId(request) : (request.body.gameId ?? "default");
      if (!game || (!own && config.hostedMode && !getGame(db, game))) return reply.code(404).send({ error: "not_found", message: "No such game." });
      const who = actor(request);
      const made = createRoom(app, {
        gameId: game,
        createdBy: own ? `developer:${request.developerId}` : "operator",
        public: request.body.public !== false,
        maxPlayers: request.body.maxPlayers ?? null,
        pinned: request.body.keepRunning !== false,
      });
      if (!("room" in made)) return reply.code(made.status).send({ error: made.error, message: made.message });
      audit(db, who, "room.start", game, { roomId: made.room.id, code: made.room.code });
      return reply.code(201).send({ roomId: made.room.id, code: made.room.code, status: made.room.status });
    },
  );

  app.delete<{ Params: { roomId: string } }>(`${base}/rooms/:roomId`, { ...routeOptions, schema: { params: roomParams } }, async (request, reply) => {
    const game = allowedGame(request);
    const owner = roomGame(request.params.roomId);
    if (game === undefined || !owner || (game && owner !== game)) return notFound(reply);
    closeRoom(db, request.params.roomId); // the runner stops the process on its next sync
    audit(db, actor(request), "room.stop", owner, { roomId: request.params.roomId });
    return { ok: true };
  });

  app.get<{ Params: { roomId: string }; Querystring: { after?: number } }>(
    `${base}/rooms/:roomId/log`,
    { ...routeOptions, schema: { params: roomParams, querystring: { type: "object", properties: { after: { type: "integer", minimum: 0 } } } } },
    async (request, reply) => {
      const game = allowedGame(request);
      const { roomId } = request.params;
      const owner = roomGame(roomId) ?? app.roomLogs.gameOf(roomId);
      if (game === undefined || !owner || (game && owner !== game)) return notFound(reply);
      const log = app.roomLogs.read(roomId, request.query.after ?? 0) ?? { text: "", next: 0 };
      return { ...log, closed: !roomGame(roomId) };
    },
  );
}
