import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  type JoinTicketClaims,
  randomToken,
  requirePlayer,
  safeEqual,
  serverKeyHeader,
  serverTokenHeader,
  sha256,
} from "../auth.js";
import { splitKey } from "../config.js";
import { countServers } from "../data.js";
import { now } from "../db.js";
import { quotasFor, sameGame } from "../game.js";
import { closeRoom, issueJoinTicket, newInviteCode, type RoomRow, roomHeartbeat } from "../rooms.js";
import { lookupKey, serverKeyOk, touchKey } from "../secrets.js";

interface ServerRow {
  id: string;
  token_hash: string;
  name: string;
  region: string;
  map: string;
  mode: string;
  version: string;
  connect_url: string;
  max_players: number;
  players: number;
  state: string;
  metadata: string;
  created_at: number;
  last_heartbeat: number;
  game_id: string;
  key_id: string | null;
  invite_code: string | null;
  private: number;
  room_id: string | null;
}

export function toPublicServer(row: ServerRow) {
  return {
    id: row.id,
    name: row.name,
    region: row.region,
    map: row.map,
    mode: row.mode,
    version: row.version,
    connectUrl: row.connect_url,
    players: row.players,
    maxPlayers: row.max_players,
    state: row.state,
    metadata: JSON.parse(row.metadata) as Record<string, unknown>,
    lastHeartbeat: row.last_heartbeat,
  };
}

const STATES = ["open", "in_progress", "full", "closed"] as const;

const serverFields = {
  name: { type: "string", minLength: 1, maxLength: 64 },
  region: { type: "string", minLength: 1, maxLength: 32 },
  map: { type: "string", maxLength: 128 },
  mode: { type: "string", maxLength: 64 },
  version: { type: "string", minLength: 1, maxLength: 32 },
  // Where players connect. For UE dedicated servers this is the UDP "host:port" (web clients reach it through the
  // WebSocket relay). A ws:// or wss:// URL is accepted too.
  connectUrl: {
    type: "string",
    pattern: "^(wss?://[A-Za-z0-9.\\-\\[\\]:_]+(/\\S*)?|(\\[[0-9A-Fa-f:]+\\]|[A-Za-z0-9.\\-_]+):[0-9]{1,5})$",
    maxLength: 256,
  },
  maxPlayers: { type: "integer", minimum: 1, maximum: 1000 },
  players: { type: "integer", minimum: 0, maximum: 1000 },
  state: { type: "string", enum: STATES },
  metadata: { type: "object", maxProperties: 32 },
} as const;

interface RegisterBody {
  name: string;
  region?: string;
  map?: string;
  mode?: string;
  version: string;
  connectUrl: string;
  maxPlayers: number;
  players?: number;
  state?: (typeof STATES)[number];
  metadata?: Record<string, unknown>;
  /** Hidden from the list; joinable only with the invite code. */
  private?: boolean;
  /** Code to keep when registering again; ignored when invalid or taken. */
  inviteCode?: string;
}

type HeartbeatBody = Partial<Omit<RegisterBody, "version" | "connectUrl" | "private" | "inviteCode">>;

const idParams = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", format: "uuid" } },
} as const;

export default async function serverRoutes(app: FastifyInstance) {
  const { db, config } = app;

  const getServer = db.prepare("SELECT * FROM servers WHERE id = ?");
  const insertServer = db.prepare(`
    INSERT INTO servers (id, token_hash, name, region, map, mode, version, connect_url,
                         max_players, players, state, metadata, created_at, last_heartbeat, game_id, key_id,
                         invite_code, private, room_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const deleteServer = db.prepare("DELETE FROM servers WHERE id = ?");
  const deleteExpired = db.prepare("DELETE FROM servers WHERE last_heartbeat < ?");
  const deleteUsedTickets = db.prepare("DELETE FROM used_tickets WHERE expires_at < ?");
  const insertTicket = db.prepare("INSERT OR IGNORE INTO used_tickets (jti, expires_at) VALUES (?, ?)");

  const isAlive = (row: ServerRow) => row.last_heartbeat >= now() - config.serverTtl * 1000;
  const metadataJson = (m: Record<string, unknown> | undefined) => {
    const json = JSON.stringify(m ?? {});
    if (json.length > 4096) throw Object.assign(new Error("metadata too large (max 4 KB)"), { statusCode: 400 });
    return json;
  };

  /** Remove expired servers and used tickets. Runs on a timer and before listing. */
  const sweep = () => {
    deleteExpired.run(now() - config.serverTtl * 1000);
    deleteUsedTickets.run(now());
  };
  const timer = setInterval(sweep, Math.max(5, config.serverTtl / 2) * 1000);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));

  /** preHandler for server-owned routes: x-server-token must match the server in :id. */
  const requireServer = async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const token = serverTokenHeader(request);
    const row = getServer.get(request.params.id) as ServerRow | undefined;
    if (!token || !row || !safeEqual(sha256(token), row.token_hash) || !sameGame(request, row.game_id)) {
      return reply.code(401).send({ error: "unauthorized", message: "Unknown server or bad x-server-token." });
    }
    // Hosted: revoking the server key that registered this server shuts it out too.
    if (!serverKeyOk(db, config.hostedMode, row.key_id)) {
      return reply.code(401).send({ error: "unauthorized", message: "Unknown server or bad x-server-token." });
    }
    request.serverId = row.id;
  };

  // ---- Dedicated server side --------------------------------------------------------------

  app.post<{ Body: RegisterBody }>(
    "/v1/servers/register",
    {
      schema: {
        body: {
          type: "object",
          required: ["name", "version", "connectUrl", "maxPlayers"],
          additionalProperties: false,
          properties: { ...serverFields, private: { type: "boolean" }, inviteCode: { type: "string", maxLength: 16 } },
        },
      },
    },
    async (request, reply) => {
      const key = serverKeyHeader(request);
      let gameId: string;
      let keyId: string | null = null;
      // A managed server registers with the one-room key the runner was given.
      const room = key
        ? (db.prepare("SELECT * FROM rooms WHERE key_hash = ? AND status != 'failed'").get(sha256(key)) as unknown as RoomRow | undefined)
        : undefined;
      if (room) {
        if (config.hostedMode && room.game_id !== request.gameId) {
          return reply.code(403).send({ error: "wrong_game", message: "This server key belongs to another game." });
        }
        gameId = room.game_id;
        // Registering again (after a blip) replaces the old entry.
        db.prepare("DELETE FROM servers WHERE room_id = ?").run(room.id);
      } else if (config.hostedMode) {
        // Hosted: only database keys of kind "server" work, and only for the game they were created for.
        const row = lookupKey(db, key, "server");
        if (!row) return reply.code(401).send({ error: "unauthorized", message: "Missing or wrong x-server-key." });
        if (row.game_id !== request.gameId) {
          return reply.code(403).send({ error: "wrong_game", message: "This server key belongs to another game." });
        }
        touchKey(db, row);
        gameId = row.game_id;
        keyId = row.id;
      } else {
        // Entries may be "gameId@key"; the server sends either the full entry or only the key part.
        const entry = key ? config.serverKeys.find((k) => safeEqual(k, key) || safeEqual(splitKey(k).key, key)) : undefined;
        if (!key || !entry) {
          return reply.code(401).send({ error: "unauthorized", message: "Missing or wrong x-server-key." });
        }
        gameId = splitKey(entry).gameId;
      }
      const quotas = room ? undefined : quotasFor(app, gameId); // rooms are limited when they are created
      if (quotas) sweep();
      if (quotas && countServers(db, gameId) >= quotas.maxServers) {
        return reply.code(429).send({ error: "quota_exceeded", message: "This game has reached its server limit." });
      }
      const b = request.body;
      const id = randomUUID();
      const token = randomToken();
      const t = now();
      const inviteCode = room ? room.code : newInviteCode(db, gameId, b.inviteCode);
      const isPrivate = room ? !room.public : b.private === true;
      insertServer.run(
        id, sha256(token), b.name, b.region ?? "default", b.map ?? "", b.mode ?? "", b.version,
        b.connectUrl, room?.max_players ?? b.maxPlayers, b.players ?? 0, b.state ?? "open", metadataJson(b.metadata), t, t,
        gameId, keyId, inviteCode, isPrivate ? 1 : 0, room?.id ?? null,
      );
      if (room) {
        db.prepare("UPDATE rooms SET status = 'ready', server_id = ?, last_active_at = ? WHERE id = ?").run(id, t, room.id);
      }
      request.log.info({ serverId: id, name: b.name, connectUrl: b.connectUrl }, "server registered");
      return reply.code(201).send({
        serverId: id,
        serverToken: token,
        heartbeatIntervalSeconds: Math.max(1, Math.floor(config.serverTtl / 3)),
        ttlSeconds: config.serverTtl,
        inviteCode,
      });
    },
  );

  app.post<{ Params: { id: string }; Body: HeartbeatBody }>(
    "/v1/servers/:id/heartbeat",
    {
      preHandler: requireServer,
      schema: {
        params: idParams,
        body: {
          type: ["object", "null"],
          additionalProperties: false,
          properties: {
            name: serverFields.name,
            region: serverFields.region,
            map: serverFields.map,
            mode: serverFields.mode,
            maxPlayers: serverFields.maxPlayers,
            players: serverFields.players,
            state: serverFields.state,
            metadata: serverFields.metadata,
          },
        },
      },
    },
    async (request) => {
      const row = getServer.get(request.params.id) as unknown as ServerRow; // requireServer checked it exists
      const b = request.body ?? {};
      db.prepare(`
        UPDATE servers SET name = ?, region = ?, map = ?, mode = ?, max_players = ?, players = ?,
                           state = ?, metadata = ?, last_heartbeat = ?
        WHERE id = ?`).run(
        b.name ?? row.name, b.region ?? row.region, b.map ?? row.map, b.mode ?? row.mode,
        b.maxPlayers ?? row.max_players, b.players ?? row.players, b.state ?? row.state,
        b.metadata ? metadataJson(b.metadata) : row.metadata, now(), row.id,
      );
      if (row.room_id) roomHeartbeat(db, row.room_id, b.players ?? row.players);
      return { ok: true };
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/v1/servers/:id",
    { preHandler: requireServer, schema: { params: idParams } },
    async (request, reply) => {
      const row = getServer.get(request.params.id) as unknown as ServerRow;
      deleteServer.run(request.params.id);
      if (row.room_id) closeRoom(db, row.room_id); // a managed server that shuts down ends its room
      request.log.info({ serverId: request.params.id }, "server unregistered");
      return reply.code(204).send();
    },
  );

  /** The dedicated server checks a player's join ticket (from PreLogin). Each ticket works once. */
  app.post<{ Params: { id: string }; Body: { ticket: string } }>(
    "/v1/servers/:id/verify-ticket",
    {
      preHandler: requireServer,
      schema: {
        params: idParams,
        body: {
          type: "object",
          required: ["ticket"],
          additionalProperties: false,
          properties: { ticket: { type: "string", minLength: 1, maxLength: 4096 } },
        },
      },
    },
    async (request) => {
      let claims: JoinTicketClaims;
      try {
        const decoded = app.jwt.verify<JoinTicketClaims | { typ: string }>(request.body.ticket);
        if (decoded.typ !== "join") throw new Error("wrong token type");
        claims = decoded as JoinTicketClaims;
      } catch {
        return { valid: false, reason: "invalid_or_expired" };
      }
      if (claims.sid !== request.params.id) return { valid: false, reason: "wrong_server" };
      const server = getServer.get(request.params.id) as unknown as ServerRow; // requireServer checked it exists
      if ((claims.gid ?? (config.hostedMode ? undefined : "default")) !== server.game_id) return { valid: false, reason: "wrong_game" };
      const used = insertTicket.run(claims.jti, now() + config.joinTicketTtl * 1000);
      if (used.changes === 0) return { valid: false, reason: "already_used" };
      return { valid: true, playerId: claims.sub, displayName: claims.name };
    },
  );

  // ---- Player side ------------------------------------------------------------------------

  app.get<{ Querystring: { version?: string; region?: string; includeFull?: boolean } }>(
    "/v1/servers",
    {
      schema: {
        querystring: {
          type: "object",
          properties: {
            version: { type: "string", maxLength: 32 },
            region: { type: "string", maxLength: 32 },
            includeFull: { type: "boolean", default: true },
          },
        },
      },
    },
    async (request) => {
      sweep();
      const { version, region, includeFull } = request.query;
      const where = ["state != 'closed'", "game_id = ?", "private = 0"];
      const params: string[] = [request.gameId];
      if (version) { where.push("version = ?"); params.push(version); }
      if (region) { where.push("region = ?"); params.push(region); }
      if (!includeFull) where.push("players < max_players AND state != 'full'");
      const rows = db
        .prepare(`SELECT * FROM servers WHERE ${where.join(" AND ")} ORDER BY players DESC, name ASC LIMIT 500`)
        .all(...params) as unknown as ServerRow[];
      return { servers: rows.map(toPublicServer) };
    },
  );

  app.get<{ Params: { id: string } }>("/v1/servers/:id", { schema: { params: idParams } }, async (request, reply) => {
    const row = getServer.get(request.params.id) as ServerRow | undefined;
    if (!row || row.private || row.game_id !== request.gameId || !isAlive(row)) return reply.code(404).send({ error: "not_found" });
    return toPublicServer(row);
  });

  /** Player asks to join: returns where to connect plus a one-time ticket for the server. */
  app.post<{ Params: { id: string } }>(
    "/v1/servers/:id/join",
    { preHandler: requirePlayer, schema: { params: idParams } },
    async (request, reply) => {
      const row = getServer.get(request.params.id) as ServerRow | undefined;
      // Private servers are joined with their code (/v1/join-code), never by id.
      if (!row || row.private || row.game_id !== request.gameId || !isAlive(row) || row.state === "closed") return reply.code(404).send({ error: "not_found" });
      if (row.players >= row.max_players || row.state === "full") return reply.code(409).send({ error: "server_full" });
      return issueJoinTicket(app, request, row);
    },
  );
}
