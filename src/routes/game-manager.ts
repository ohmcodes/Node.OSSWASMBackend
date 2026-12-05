import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { AUDIT_PAGE, RANGES, queryAudit } from "../audit-query.js";
import { audit } from "../audit.js";
import { saveBytes } from "../data.js";
import { now } from "../db.js";
import { type PageSpec, type PageQuery, likePattern, pagingProps, resolvePage } from "../paging.js";
import { effectiveQuotas } from "../quotas.js";
import { parseConnectUrl } from "../relay.js";

/**
 * "Game manager" API: what a developer (and, read-only, the operator) sees about one game.
 * The same handlers are mounted twice:
 *   /v1/dev/games/:id/...     owner only (developer session); also the mutating routes (remove server, ban, unban)
 *   /v1/admin/games/:id/...   operator session; read-only
 * Nothing here returns secrets, hashes or device identifiers.
 */

export interface GameRef {
  id: string;
  name: string;
  status: string;
  quotas: string;
  created_at: number;
}

export interface ManagerOptions {
  /** Route prefix, e.g. "/v1/dev/games/:id". */
  base: string;
  routeOptions: Record<string, unknown>;
  /** The game this request may manage, or undefined (answered with 404). Never trusts the URL alone. */
  resolve: (request: FastifyRequest) => GameRef | undefined;
  /** Present on the developer mount only: enables the mutating routes. */
  actor?: (request: FastifyRequest) => string;
  noStore?: (reply: FastifyReply) => unknown;
}

const ONLINE_MS = 5 * 60_000;

const PLAYER_PAGE: PageSpec = {
  sorts: {
    displayName: "p.display_name COLLATE NOCASE",
    createdAt: "p.created_at",
    lastSeenAt: "p.last_seen_at",
    saveSlots: "save_slots",
    scores: "score_count",
    achievements: "achievement_count",
    bannedAt: "COALESCE(p.banned_at, 0)",
  },
  defaultSort: "lastSeenAt",
  defaultDir: "desc",
  defaultLimit: 50,
  maxLimit: 200,
  tieBreak: "p.id",
};

const CLIENT_SORTS = ["since", "ip", "bytesUp", "bytesDown"] as const;
const CLIENT_PAGE: PageSpec = {
  sorts: Object.fromEntries(CLIENT_SORTS.map((k) => [k, k])),
  defaultSort: "since", defaultDir: "desc", defaultLimit: 100, maxLimit: 500, tieBreak: "id",
};

const pageQuery = (spec: PageSpec, extra: Record<string, unknown> = {}) => ({
  type: "object",
  properties: { ...pagingProps(spec), ...extra },
});

export function registerGameManager(app: FastifyInstance, o: ManagerOptions): void {
  const { db, config } = app;
  const noStore = (reply: FastifyReply) => o.noStore?.(reply);
  const params = { type: "object", required: ["id"], properties: { id: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,64}$" } } } as const;
  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "not_found", message: "No such game." });
  const count = (sql: string, ...p: (string | number)[]) => (db.prepare(sql).get(...p) as { n: number }).n;

  // ---- overview ----------------------------------------------------------------------------------------------

  app.get<{ Params: { id: string } }>(`${o.base}/overview`, { ...o.routeOptions, schema: { params } }, async (request, reply) => {
    const game = o.resolve(request);
    if (!game) return notFound(reply);
    noStore(reply);
    const t = now();
    const id = game.id;
    const alive = t - config.serverTtl * 1000;
    const usage = app.requestCounter.usage(id);
    const serverCounts = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN last_heartbeat >= ? THEN 1 ELSE 0 END), 0) AS live, COALESCE(SUM(CASE WHEN last_heartbeat >= ? THEN players ELSE 0 END), 0) AS players FROM servers WHERE game_id = ?").get(alive, alive, id) as { n: number; live: number; players: number };
    const boards = db.prepare("SELECT board, COUNT(*) AS entries FROM scores WHERE game_id = ? GROUP BY board ORDER BY entries DESC, board LIMIT 10").all(id) as { board: string; entries: number }[];
    const quotas = effectiveQuotas(config, game.quotas);
    const playerCount = count("SELECT COUNT(*) AS n FROM players WHERE game_id = ?", id);
    const serverTotal = serverCounts.n;
    return {
      now: t,
      game: { id, name: game.name, status: game.status, createdAt: game.created_at },
      players: {
        total: playerCount,
        new24h: count("SELECT COUNT(*) AS n FROM players WHERE game_id = ? AND created_at >= ?", id, t - 86_400_000),
        seen24h: count("SELECT COUNT(*) AS n FROM players WHERE game_id = ? AND last_seen_at >= ?", id, t - 86_400_000),
        online5m: count("SELECT COUNT(*) AS n FROM players WHERE game_id = ? AND last_seen_at >= ?", id, t - ONLINE_MS),
        banned: count("SELECT COUNT(*) AS n FROM players WHERE game_id = ? AND banned_at IS NOT NULL", id),
      },
      servers: { registered: serverTotal, live: serverCounts.live, playersOnServers: serverCounts.players },
      relay: { clientsNow: [...app.relay.sessions.values()].filter((s) => s.gameId === id).length },
      saves: {
        bytes: saveBytes(db, id),
        slots: count("SELECT COUNT(*) AS n FROM saves WHERE game_id = ?", id),
        players: count("SELECT COUNT(DISTINCT player_id) AS n FROM saves WHERE game_id = ?", id),
      },
      achievements: {
        defined: count("SELECT COUNT(*) AS n FROM achievement_defs WHERE game_id = ?", id),
        unlocked: count("SELECT COUNT(*) AS n FROM player_achievements WHERE game_id = ?", id),
      },
      leaderboards: {
        boards: count("SELECT COUNT(DISTINCT board) AS n FROM scores WHERE game_id = ?", id),
        entries: count("SELECT COUNT(*) AS n FROM scores WHERE game_id = ?", id),
        top: boards,
      },
      quotas,
      usage: {
        players: playerCount,
        servers: serverTotal,
        saveBytes: saveBytes(db, id),
        requestsThisMinute: usage.minute,
        requestsToday: usage.day,
      },
    };
  });

  // ---- players -----------------------------------------------------------------------------------------------

  interface PlayerQuery extends PageQuery { search?: string; banned?: boolean }
  app.get<{ Params: { id: string }; Querystring: PlayerQuery }>(
    `${o.base}/players`,
    {
      ...o.routeOptions,
      schema: { params, querystring: pageQuery(PLAYER_PAGE, { search: { type: "string", maxLength: 64 }, banned: { type: "boolean" } }) },
    },
    async (request, reply) => {
      const game = o.resolve(request);
      if (!game) return notFound(reply);
      noStore(reply);
      const where = ["p.game_id = ?"];
      const p: (string | number)[] = [game.id];
      const search = request.query.search?.trim();
      if (search) {
        where.push("(p.display_name LIKE ? ESCAPE '\\' OR p.id LIKE ? ESCAPE '\\')");
        p.push(likePattern(search), likePattern(search));
      }
      if (request.query.banned === true) where.push("p.banned_at IS NOT NULL");
      const clause = ` WHERE ${where.join(" AND ")}`;
      const page = resolvePage(PLAYER_PAGE, request.query);
      const total = count(`SELECT COUNT(*) AS n FROM players p${clause}`, ...p);
      const rows = db
        .prepare(
          `SELECT p.id, p.display_name, p.created_at, p.last_seen_at, p.banned_at,
             (SELECT group_concat(provider) FROM identities i WHERE i.game_id = p.game_id AND i.player_id = p.id) AS providers,
             (SELECT COUNT(*) FROM saves s WHERE s.game_id = p.game_id AND s.player_id = p.id) AS save_slots,
             (SELECT COUNT(*) FROM scores c WHERE c.game_id = p.game_id AND c.player_id = p.id) AS score_count,
             (SELECT COUNT(*) FROM player_achievements a WHERE a.game_id = p.game_id AND a.player_id = p.id) AS achievement_count
           FROM players p${clause}${page.orderSql}`,
        )
        .all(...p, ...page.params) as unknown as {
          id: string; display_name: string; created_at: number; last_seen_at: number; banned_at: number | null;
          providers: string | null; save_slots: number; score_count: number; achievement_count: number;
        }[];
      const t = now();
      return {
        total, limit: page.limit, offset: page.offset, sort: page.sort, dir: page.dir,
        items: rows.map((r) => ({
          id: r.id,
          displayName: r.display_name,
          createdAt: r.created_at,
          lastSeenAt: r.last_seen_at,
          providers: r.providers ? r.providers.split(",") : [],
          providerLinked: !!r.providers,
          online: t - r.last_seen_at < ONLINE_MS,
          saveSlots: r.save_slots,
          scores: r.score_count,
          achievementsUnlocked: r.achievement_count,
          banned: r.banned_at !== null,
          bannedAt: r.banned_at,
        })),
      };
    },
  );

  // ---- servers -----------------------------------------------------------------------------------------------

  app.get<{ Params: { id: string }; Querystring: PageQuery }>(
    `${o.base}/servers`,
    {
      ...o.routeOptions,
      schema: {
        params,
        querystring: pageQuery({ ...SERVER_PAGE, sorts: SERVER_PAGE.sorts }),
      },
    },
    async (request, reply) => {
      const game = o.resolve(request);
      if (!game) return notFound(reply);
      noStore(reply);
      const t = now();
      const alive = t - config.serverTtl * 1000;
      const spec: PageSpec = { ...SERVER_PAGE, sorts: { ...SERVER_PAGE.sorts, status: `(s.last_heartbeat >= ${Math.trunc(alive)})` } };
      const page = resolvePage(spec, request.query);
      const total = count("SELECT COUNT(*) AS n FROM servers WHERE game_id = ?", game.id);
      const rows = db
        .prepare(
          `SELECT s.id, s.name, s.region, s.map, s.mode, s.version, s.connect_url, s.max_players, s.players, s.state, s.created_at,
                  s.last_heartbeat, s.key_id, k.name AS key_name
           FROM servers s LEFT JOIN api_keys k ON k.id = s.key_id WHERE s.game_id = ?${page.orderSql}`,
        )
        .all(game.id, ...page.params) as unknown as {
          id: string; name: string; region: string; map: string; mode: string; version: string; connect_url: string;
          max_players: number; players: number; state: string; created_at: number; last_heartbeat: number; key_id: string | null; key_name: string | null;
        }[];
      return {
        total, limit: page.limit, offset: page.offset, sort: page.sort, dir: page.dir, now: t, serverTtlSeconds: config.serverTtl,
        items: rows.map((r) => ({
          id: r.id,
          name: r.name,
          status: r.last_heartbeat >= alive ? "live" : "stale",
          state: r.state,
          players: r.players,
          maxPlayers: r.max_players,
          map: r.map,
          mode: r.mode,
          version: r.version,
          region: r.region,
          connectUrl: r.connect_url,
          createdAt: r.created_at,
          lastHeartbeat: r.last_heartbeat,
          heartbeatAgeSeconds: Math.max(0, Math.round((t - r.last_heartbeat) / 1000)),
          keyId: r.key_id,
          keyName: r.key_name,
        })),
      };
    },
  );

  // ---- clients (browser <-> relay sessions right now) -------------------------------------------------------------

  app.get<{ Params: { id: string }; Querystring: PageQuery }>(
    `${o.base}/clients`,
    { ...o.routeOptions, schema: { params, querystring: pageQuery(CLIENT_PAGE) } },
    async (request, reply) => {
      const game = o.resolve(request);
      if (!game) return notFound(reply);
      noStore(reply);
      const page = resolvePage(CLIENT_PAGE, request.query);
      const serverRows = db.prepare("SELECT name, connect_url FROM servers WHERE game_id = ?").all(game.id) as { name: string; connect_url: string }[];
      const mine = [...app.relay.sessions.values()].filter((s) => s.gameId === game.id).map((s) => {
        const named = serverRows.find((r) => {
          const target = parseConnectUrl(r.connect_url);
          return target && target.port === s.port && target.host === s.host;
        });
        return {
          id: s.id, ip: s.ip, origin: s.origin, target: `${s.host}:${s.port}`, serverName: named?.name ?? null, since: s.since,
          datagramsUp: s.datagramsUp, datagramsDown: s.datagramsDown, bytesUp: s.bytesUp, bytesDown: s.bytesDown,
        };
      });
      const key = page.sort as (typeof CLIENT_SORTS)[number];
      const sign = page.dir === "asc" ? 1 : -1;
      mine.sort((a, b) => {
        const x = a[key], y = b[key];
        const cmp = typeof x === "string" && typeof y === "string" ? x.localeCompare(y) : Number(x) - Number(y);
        return cmp * sign || a.id.localeCompare(b.id);
      });
      return { total: mine.length, limit: page.limit, offset: page.offset, sort: page.sort, dir: page.dir, now: now(), items: mine.slice(page.offset, page.offset + page.limit) };
    },
  );

  // ---- audit (this game only) --------------------------------------------------------------------------------------

  interface GameAuditQuery extends PageQuery { action?: string; q?: string; range?: string }
  app.get<{ Params: { id: string }; Querystring: GameAuditQuery }>(
    `${o.base}/audit`,
    {
      ...o.routeOptions,
      schema: {
        params,
        querystring: pageQuery(AUDIT_PAGE, {
          action: { type: "string", maxLength: 64 }, q: { type: "string", maxLength: 64 },
          range: { type: "string", enum: ["1h", "24h", "7d", "all"] },
        }),
      },
    },
    async (request, reply) => {
      const game = o.resolve(request);
      if (!game) return notFound(reply);
      noStore(reply);
      const span = request.query.range ? RANGES[request.query.range] : undefined;
      const result = queryAudit(db, { gameId: game.id, action: request.query.action?.trim(), q: request.query.q?.trim(), since: span ? now() - span : undefined }, request.query);
      return { total: result.total, limit: result.limit, offset: result.offset, sort: result.sort, dir: result.dir, items: result.entries };
    },
  );

  // ---- mutating routes (developer mount only) ----------------------------------------------------------------------

  const actor = o.actor;
  if (!actor) return;

  /** Remove a stale or rogue server from the list and disconnect browsers relayed to it. */
  app.post<{ Params: { id: string; serverId: string } }>(
    `${o.base}/servers/:serverId/remove`,
    {
      ...o.routeOptions,
      schema: { params: { type: "object", required: ["id", "serverId"], properties: { ...params.properties, serverId: { type: "string", format: "uuid" } } } },
    },
    async (request, reply) => {
      const game = o.resolve(request);
      if (!game) return notFound(reply);
      const row = db.prepare("SELECT id, name, connect_url FROM servers WHERE id = ? AND game_id = ?").get(request.params.serverId, game.id) as
        | { id: string; name: string; connect_url: string }
        | undefined;
      if (!row) return reply.code(404).send({ error: "not_found", message: "No such server in this game." });
      db.prepare("DELETE FROM servers WHERE id = ? AND game_id = ?").run(row.id, game.id);
      const target = parseConnectUrl(row.connect_url);
      let closed = 0;
      if (target) {
        for (const session of [...app.relay.sessions.values()]) {
          if (session.gameId === game.id && session.port === target.port && (session.host === target.host || !/^\d+\.\d+\.\d+\.\d+$/.test(target.host))) {
            session.close("server removed by the developer");
            closed++;
          }
        }
      }
      audit(db, actor(request), "server.remove", game.id, { serverId: row.id, name: row.name, relayClosed: closed });
      return { ok: true, relayClosed: closed };
    },
  );

  const playerParams = { type: "object", required: ["id", "playerId"], properties: { ...params.properties, playerId: { type: "string", format: "uuid" } } } as const;
  const banBody = { type: ["object", "null"], additionalProperties: false, properties: { reason: { type: "string", maxLength: 200 } } } as const;

  const setBan = (action: "ban" | "unban") =>
    app.post<{ Params: { id: string; playerId: string }; Body: { reason?: string } | null }>(
      `${o.base}/players/:playerId/${action}`,
      { ...o.routeOptions, schema: { params: playerParams, body: banBody } },
      async (request, reply) => {
        const game = o.resolve(request);
        if (!game) return notFound(reply);
        const row = db.prepare("SELECT id, banned_at FROM players WHERE game_id = ? AND id = ?").get(game.id, request.params.playerId) as
          | { id: string; banned_at: number | null }
          | undefined;
        if (!row) return reply.code(404).send({ error: "not_found", message: "No such player in this game." });
        const bannedAt = action === "ban" ? (row.banned_at ?? now()) : null;
        db.prepare("UPDATE players SET banned_at = ? WHERE game_id = ? AND id = ?").run(bannedAt, game.id, row.id);
        if (action === "ban" || row.banned_at !== null) {
          audit(db, actor(request), `player.${action}`, game.id, { playerId: row.id, reason: request.body?.reason ?? "" });
        }
        return { ok: true, playerId: row.id, banned: action === "ban", bannedAt };
      },
    );
  setBan("ban");
  setBan("unban");
}

const SERVER_PAGE: PageSpec = {
  sorts: {
    name: "s.name COLLATE NOCASE",
    players: "s.players",
    maxPlayers: "s.max_players",
    map: "s.map COLLATE NOCASE",
    mode: "s.mode COLLATE NOCASE",
    region: "s.region COLLATE NOCASE",
    version: "s.version",
    lastHeartbeat: "s.last_heartbeat",
    createdAt: "s.created_at",
    status: "s.last_heartbeat",
  },
  defaultSort: "lastHeartbeat",
  defaultDir: "desc",
  defaultLimit: 100,
  maxLimit: 500,
  tieBreak: "s.id",
};
