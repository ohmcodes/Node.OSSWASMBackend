import { createReadStream, existsSync } from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomToken, requirePlayer, safeEqual, sha256 } from "../auth.js";
import { now } from "../db.js";
import {
  buildFile,
  createRoom,
  failRoom,
  issueJoinTicket,
  latestBuild,
  launchArgs,
  liveRunners,
  normalizeCode,
  type Platform,
  type RoomRow,
  roomsEnabled,
  runnerCanServe,
  stopRoom,
  sweepRooms,
} from "../rooms.js";

const uuidParams = { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } } as const;
const SYNC_INTERVAL_SECONDS = 2;

interface SyncBody {
  runnerId: string;
  platform: Platform;
  capacity: number;
  localGames?: string[];
  instances?: { roomId: string; state: "running" | "exited"; error?: string }[];
  logs?: { roomId: string; text: string }[];
}

export default async function roomRoutes(app: FastifyInstance) {
  const { db, config } = app;

  const sweep = () => {
    db.prepare("DELETE FROM servers WHERE last_heartbeat < ?").run(now() - config.serverTtl * 1000);
    sweepRooms(db, config);
  };
  const timer = setInterval(sweep, 5000);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));

  const getRoom = (id: string) => db.prepare("SELECT * FROM rooms WHERE id = ?").get(id) as unknown as RoomRow | undefined;
  const roomView = (r: RoomRow) => ({ roomId: r.id, code: r.code, status: r.status, serverId: r.server_id ?? "", error: r.error });

  // ---- players ----------------------------------------------------------------------------------------------

  app.post<{ Body: { public?: boolean; maxPlayers?: number } | null }>(
    "/v1/rooms",
    {
      preHandler: requirePlayer,
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        body: {
          type: ["object", "null"],
          additionalProperties: false,
          properties: { public: { type: "boolean" }, maxPlayers: { type: "integer", minimum: 1, maximum: 100 } },
        },
      },
    },
    async (request, reply) => {
      if (!roomsEnabled(db, config, request.gameId)) {
        return reply.code(403).send({ error: "rooms_disabled", message: "This game does not use managed servers." });
      }
      sweep();
      // One room per player: asking again returns the one they already have.
      const mine = db
        .prepare("SELECT * FROM rooms WHERE game_id = ? AND created_by = ? AND status IN ('starting', 'ready')")
        .get(request.gameId, request.user.sub) as unknown as RoomRow | undefined;
      if (mine) return roomView(mine);

      const made = createRoom(app, {
        gameId: request.gameId,
        createdBy: request.user.sub,
        public: request.body?.public === true,
        maxPlayers: request.body?.maxPlayers ?? null,
        pinned: false,
      });
      if (!("room" in made)) return reply.code(made.status).send({ error: made.error, message: made.message });
      request.log.info({ roomId: made.room.id }, "room created");
      return reply.code(201).send(roomView(made.room));
    },
  );

  const ownRoom = (request: FastifyRequest<{ Params: { id: string } }>) => {
    const room = getRoom(request.params.id);
    return room && room.status !== "stopped" && room.game_id === request.gameId && room.created_by === request.user.sub ? room : undefined;
  };
  const noRoom = (reply: FastifyReply) => reply.code(404).send({ error: "not_found", message: "This game has closed." });

  app.get<{ Params: { id: string } }>("/v1/rooms/:id", { preHandler: requirePlayer, schema: { params: uuidParams } }, async (request, reply) => {
    const room = ownRoom(request);
    return room ? roomView(room) : noRoom(reply);
  });

  app.delete<{ Params: { id: string } }>("/v1/rooms/:id", { preHandler: requirePlayer, schema: { params: uuidParams } }, async (request, reply) => {
    const room = ownRoom(request);
    if (!room) return noRoom(reply);
    stopRoom(db, room.id);
    return reply.code(204).send();
  });

  /** Join by invite code: managed rooms and self-run servers (private or public) alike. */
  app.post<{ Body: { code: string } }>(
    "/v1/join-code",
    {
      preHandler: requirePlayer,
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } }, // slows down guessing
      schema: {
        body: { type: "object", required: ["code"], additionalProperties: false, properties: { code: { type: "string", minLength: 1, maxLength: 16 } } },
      },
    },
    async (request, reply) => {
      sweep();
      const badCode = () => reply.code(404).send({ error: "bad_code", message: "No game with this invite code." });
      const code = normalizeCode(request.body.code);
      if (!code) return badCode();
      const server = db.prepare("SELECT * FROM servers WHERE game_id = ? AND invite_code = ?").get(request.gameId, code) as
        | { id: string; connect_url: string; invite_code: string; room_id: string | null; players: number; max_players: number; state: string }
        | undefined;
      if (server) {
        if (server.state === "closed") return badCode();
        if (server.players >= server.max_players || server.state === "full") {
          return reply.code(409).send({ error: "server_full", message: "That game is full." });
        }
        return issueJoinTicket(app, request, server);
      }
      const room = db.prepare("SELECT * FROM rooms WHERE game_id = ? AND code = ?").get(request.gameId, code) as unknown as RoomRow | undefined;
      if (!room || room.status === "stopped") return badCode();
      if (room.status === "failed") return reply.code(409).send({ error: "room_failed", message: room.error });
      return reply.code(202).send(roomView(room));
    },
  );

  // ---- runner -----------------------------------------------------------------------------------------------

  const requireRunner = async (request: FastifyRequest, reply: FastifyReply) => {
    const key = request.headers["x-runner-key"];
    if (!config.runnerKey || typeof key !== "string" || !safeEqual(key, config.runnerKey)) {
      return reply.code(401).send({ error: "unauthorized", message: "Missing or wrong x-runner-key." });
    }
  };

  /**
   * The runner's main call: it reports its processes; the answer says which rooms to keep running (all others must be
   * stopped) and which to start. Each start carries a fresh one-room registration key.
   */
  app.post<{ Body: SyncBody }>(
    "/v1/runner/sync",
    {
      preHandler: requireRunner,
      bodyLimit: 4 * 1024 * 1024, // carries the new log lines of every running server
      schema: {
        body: {
          type: "object",
          required: ["runnerId", "platform", "capacity"],
          additionalProperties: false,
          properties: {
            runnerId: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,64}$" },
            platform: { type: "string", enum: ["windows", "linux"] },
            capacity: { type: "integer", minimum: 0, maximum: 1000 },
            localGames: { type: "array", maxItems: 100, items: { type: "string", maxLength: 64 } },
            logs: {
              type: "array",
              maxItems: 1000,
              items: {
                type: "object",
                required: ["roomId", "text"],
                additionalProperties: false,
                properties: { roomId: { type: "string", maxLength: 64 }, text: { type: "string", maxLength: 100000 } },
              },
            },
            instances: {
              type: "array",
              maxItems: 1000,
              items: {
                type: "object",
                required: ["roomId", "state"],
                additionalProperties: false,
                properties: {
                  roomId: { type: "string", maxLength: 64 },
                  state: { type: "string", enum: ["running", "exited"] },
                  error: { type: "string", maxLength: 500 },
                },
              },
            },
          },
        },
      },
    },
    async (request) => {
      const { runnerId, platform, capacity, localGames = [], instances = [], logs = [] } = request.body;
      // Logs first: the last lines of a server that just exited must be kept before its room is closed below.
      for (const { roomId, text } of logs) {
        const room = getRoom(roomId);
        if (room && room.runner_id === runnerId) app.roomLogs.append(roomId, room.game_id, room.code, text);
      }
      const runner = { platform, capacity, localGames, lastSeen: now() };
      app.runners.set(runnerId, runner);
      sweep();

      for (const i of instances) {
        if (i.state !== "exited") continue;
        const room = getRoom(i.roomId);
        if (!room || room.runner_id !== runnerId) continue;
        if (room.status === "starting") failRoom(db, room.id, i.error || "The server stopped while starting.");
        else if (room.status === "ready") stopRoom(db, room.id, i.error);
      }

      const running = new Set(instances.filter((i) => i.state === "running").map((i) => i.roomId));
      const keep: string[] = [];
      const start: unknown[] = [];
      const startRoom = (room: RoomRow) => {
        const key = randomToken();
        db.prepare("UPDATE rooms SET runner_id = ?, key_hash = ? WHERE id = ?").run(runnerId, sha256(key), room.id);
        start.push({
          roomId: room.id,
          gameId: room.game_id,
          code: room.code,
          key,
          maxPlayers: room.max_players,
          args: launchArgs(db, config, room.game_id, room.launch_args, platform),
          build: latestBuild(db, room.game_id, platform) ?? null,
        });
      };

      const mine = db.prepare("SELECT * FROM rooms WHERE runner_id = ? AND status IN ('starting', 'ready')").all(runnerId) as unknown as RoomRow[];
      let used = 0;
      for (const room of mine) {
        if (running.has(room.id)) keep.push(room.id);
        else if (room.status === "starting") startRoom(room); // the start order was lost: send it again
        else {
          stopRoom(db, room.id, "The server runner restarted."); // the process is gone
          continue;
        }
        used++;
      }
      const waiting = db.prepare("SELECT * FROM rooms WHERE runner_id IS NULL AND status = 'starting' ORDER BY created_at").all() as unknown as RoomRow[];
      for (const room of waiting) {
        if (used >= capacity) break;
        // Started again before the runner stopped the old process: let it do that first (it is not in "keep").
        if (instances.some((i) => i.roomId === room.id)) continue;
        if (!roomsEnabled(db, config, room.game_id) || !runnerCanServe(db, runner, room.game_id)) continue;
        startRoom(room);
        used++;
      }
      return { intervalSeconds: SYNC_INTERVAL_SECONDS, keep, start };
    },
  );

  app.get<{ Params: { id: string } }>("/v1/runner/builds/:id", { preHandler: requireRunner, schema: { params: uuidParams } }, async (request, reply) => {
    const build = db.prepare("SELECT game_id FROM server_builds WHERE id = ? AND status = 'ready'").get(request.params.id) as { game_id: string } | undefined;
    const file = build ? buildFile(config, build.game_id, request.params.id) : "";
    if (!file || !existsSync(file)) return reply.code(404).send({ error: "not_found" });
    return reply.type("application/gzip").send(createReadStream(file));
  });
}
