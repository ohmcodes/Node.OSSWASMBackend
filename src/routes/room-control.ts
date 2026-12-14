import type { FastifyInstance, FastifyReply, FastifyRequest, RouteShorthandOptions } from "fastify";
import { audit } from "../audit.js";
import { GAME_ID_PATTERN, getGame } from "../game.js";
import { createRoom, deleteRoom, launchArgs, liveRunners, restartRoom, type RoomRow, roomsEnabled, runnerCanServe, stopRoom } from "../rooms.js";
import { launchArgsProblem, MAX_LAUNCH_ARGS } from "../runner/launch-args.js";

/**
 * Managed servers by hand: list them, start one without a game client, stop, change, start again or delete one and read or clear its log. Registered twice:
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
  launchArgs: string | null;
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
  const getRoom = (id: string) => db.prepare("SELECT * FROM rooms WHERE id = ?").get(id) as unknown as RoomRow | undefined;
  /** The room, when this request may touch it. */
  const roomFor = (request: FastifyRequest, id: string) => {
    const game = allowedGame(request);
    const room = getRoom(id);
    return game === undefined || !room || (game && room.game_id !== game) ? undefined : room;
  };
  const badArgs = (reply: FastifyReply, message: string) => reply.code(400).send({ error: "bad_launch_args", message });
  const argsSchema = { type: ["string", "null"], maxLength: MAX_LAUNCH_ARGS } as const;
  const isOff = (room: RoomRow) => room.status === "stopped" || room.status === "failed";
  const stillRunning = (reply: FastifyReply) => reply.code(409).send({ error: "still_running", message: "Stop the server first." });
  const idProps = own ? { id: { type: "string", pattern: GAME_ID_PATTERN.source } } : {};
  const roomParams = { type: "object", properties: { ...idProps, roomId: { type: "string", format: "uuid" } } };

  app.get(`${base}/rooms`, routeOptions, async (request, reply) => {
    const game = allowedGame(request);
    if (game === undefined) return notFound(reply);
    const select = `SELECT r.id, r.game_id AS gameId, r.code, r.status, r.error, r.created_by AS createdBy, r.public, r.pinned,
      r.created_at AS createdAt, r.launch_args AS launchArgs, s.players, s.max_players AS maxPlayers FROM rooms r LEFT JOIN servers s ON s.room_id = r.id`;
    const rows = (game
      ? db.prepare(`${select} WHERE r.game_id = ? ORDER BY r.created_at DESC LIMIT 200`).all(game)
      : db.prepare(`${select} ORDER BY r.created_at DESC LIMIT 200`).all()) as unknown as Row[];
    const rooms = rows.map(({ createdBy, ...r }) => ({
      ...r,
      public: !!r.public,
      keepRunning: !!r.pinned,
      effectiveArgs: launchArgs(db, config, r.gameId, r.launchArgs),
      startedBy: createdBy === "operator" ? "operator" : createdBy.startsWith("developer:") ? "developer" : "player",
    }));
    const runners = liveRunners(app);
    return {
      available: !!config.runnerKey,
      runnerOnline: game ? runners.some((r) => runnerCanServe(db, r, game)) : runners.length > 0,
      enabled: game ? roomsEnabled(db, config, game) : !!config.runnerKey,
      defaultLaunchArgs: game ? launchArgs(db, config, game, null) : config.roomLaunchArgs,
      // Operator of a hosted backend: the games a server can be started for.
      ...(!own && config.hostedMode
        ? { games: db.prepare("SELECT id, name FROM games WHERE managed_allowed = 1 AND server_mode = 'managed' ORDER BY name").all() }
        : {}),
      rooms,
    };
  });

  app.post<{ Body: { gameId?: string; public?: boolean; maxPlayers?: number; keepRunning?: boolean; launchArgs?: string | null } }>(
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
            launchArgs: argsSchema,
          },
        },
      },
    },
    async (request, reply) => {
      const game = scope.gameId ? scope.gameId(request) : (request.body.gameId ?? "default");
      if (!game || (!own && config.hostedMode && !getGame(db, game))) return reply.code(404).send({ error: "not_found", message: "No such game." });
      const ownArgs = request.body.launchArgs?.trim() || null;
      const problem = ownArgs ? launchArgsProblem(ownArgs) : "";
      if (problem) return badArgs(reply, problem);
      const who = actor(request);
      const made = createRoom(app, {
        gameId: game,
        createdBy: own ? `developer:${request.developerId}` : "operator",
        public: request.body.public !== false,
        maxPlayers: request.body.maxPlayers ?? null,
        pinned: request.body.keepRunning !== false,
        launchArgs: ownArgs,
      });
      if (!("room" in made)) return reply.code(made.status).send({ error: made.error, message: made.message });
      audit(db, who, "room.start", game, { roomId: made.room.id, code: made.room.code });
      return reply.code(201).send({ roomId: made.room.id, code: made.room.code, status: made.room.status });
    },
  );

  app.post<{ Params: { roomId: string } }>(`${base}/rooms/:roomId/stop`, { ...routeOptions, schema: { params: roomParams } }, async (request, reply) => {
    const room = roomFor(request, request.params.roomId);
    if (!room) return notFound(reply);
    stopRoom(db, room.id);
    audit(db, actor(request), "room.stop", room.game_id, { roomId: room.id });
    return { ok: true };
  });

  app.patch<{ Params: { roomId: string }; Body: { launchArgs?: string | null; keepRunning?: boolean } }>(
    `${base}/rooms/:roomId`,
    {
      ...routeOptions,
      schema: {
        params: roomParams,
        body: {
          type: "object",
          minProperties: 1,
          additionalProperties: false,
          properties: { launchArgs: argsSchema, keepRunning: { type: "boolean" } },
        },
      },
    },
    async (request, reply) => {
      const room = roomFor(request, request.params.roomId);
      if (!room) return notFound(reply);
      if (!isOff(room)) return stillRunning(reply);
      const { launchArgs: wanted, keepRunning } = request.body;
      const problem = wanted ? launchArgsProblem(wanted) : "";
      if (problem) return badArgs(reply, problem);
      if (wanted !== undefined) db.prepare("UPDATE rooms SET launch_args = ? WHERE id = ?").run(wanted?.trim() || null, room.id);
      if (keepRunning !== undefined) db.prepare("UPDATE rooms SET pinned = ? WHERE id = ?").run(keepRunning ? 1 : 0, room.id);
      audit(db, actor(request), "room.change", room.game_id, { roomId: room.id });
      return { ok: true };
    },
  );

  app.post<{ Params: { roomId: string } }>(`${base}/rooms/:roomId/restart`, { ...routeOptions, schema: { params: roomParams } }, async (request, reply) => {
    const room = roomFor(request, request.params.roomId);
    if (!room) return notFound(reply);
    if (!isOff(room)) return stillRunning(reply);
    const refused = restartRoom(app, room);
    if (refused) return reply.code(refused.status).send({ error: refused.error, message: refused.message });
    audit(db, actor(request), "room.restart", room.game_id, { roomId: room.id, code: room.code });
    return { roomId: room.id, code: room.code, status: "starting" };
  });

  app.delete<{ Params: { roomId: string } }>(`${base}/rooms/:roomId`, { ...routeOptions, schema: { params: roomParams } }, async (request, reply) => {
    const room = roomFor(request, request.params.roomId);
    if (!room) return notFound(reply);
    deleteRoom(db, room.id); // a still running process is stopped on the runner's next sync
    app.roomLogs.delete(room.id);
    audit(db, actor(request), "room.delete", room.game_id, { roomId: room.id });
    return { ok: true };
  });

  app.get<{ Params: { roomId: string }; Querystring: { after?: number } }>(
    `${base}/rooms/:roomId/log`,
    { ...routeOptions, schema: { params: roomParams, querystring: { type: "object", properties: { after: { type: "integer", minimum: 0 } } } } },
    async (request, reply) => {
      const { roomId } = request.params;
      const room = roomFor(request, roomId);
      if (!room) return notFound(reply);
      const log = app.roomLogs.read(roomId, request.query.after ?? 0) ?? { text: "", next: 0 };
      return { ...log, closed: isOff(room) };
    },
  );

  app.delete<{ Params: { roomId: string } }>(`${base}/rooms/:roomId/log`, { ...routeOptions, schema: { params: roomParams } }, async (request, reply) => {
    const room = roomFor(request, request.params.roomId);
    if (!room) return notFound(reply);
    app.roomLogs.clear(room.id);
    audit(db, actor(request), "room.log_clear", room.game_id, { roomId: room.id });
    return { ok: true };
  });
}
