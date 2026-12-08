import { randomInt } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { AUDIT_PAGE, RANGES, queryAudit } from "../audit-query.js";
import { sha256 } from "../auth.js";
import { audit } from "../audit.js";
import { countPlayers, deleteDeveloperData, saveBytes } from "../data.js";
import { now } from "../db.js";
import { GAME_ID_PATTERN } from "../game.js";
import { type PageQuery, type PageSpec, likePattern, pagingProps, resolvePage } from "../paging.js";
import { effectiveQuotas, QUOTA_KEYS } from "../quotas.js";
import { closeRoom, removeGameBuildFiles } from "../rooms.js";
import { type GameRef, registerGameManager } from "./game-manager.js";

/**
 * Operator side of hosted mode, registered by adminRoutes behind the same admin session (key + authenticator).
 * Approve / reject / suspend / delete developers, reset their password, suspend / activate games, change quotas,
 * read the audit log, and read one game like its developer sees it (game manager API, read-only).
 */

interface Guard {
  requireAdmin: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  apiConfig: { config: { rateLimit: { max: number; timeWindow: string } } };
  noStore: (reply: FastifyReply) => unknown;
}

const STATUSES = ["pending", "approved", "rejected", "suspended"] as const;
const uuid = { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } } as const;
const noteBody = {
  type: ["object", "null"],
  additionalProperties: false,
  properties: { note: { type: "string", maxLength: 500 } },
} as const;

const DEVELOPER_COUNT = {
  games: "(SELECT COUNT(*) FROM games g WHERE g.developer_id = d.id)",
  servers: "(SELECT COUNT(*) FROM servers s WHERE s.game_id IN (SELECT id FROM games WHERE developer_id = d.id))",
  players: "(SELECT COUNT(*) FROM players p WHERE p.game_id IN (SELECT id FROM games WHERE developer_id = d.id))",
};
const DEVELOPER_PAGE: PageSpec = {
  sorts: {
    email: "d.email COLLATE NOCASE",
    status: "d.status",
    created: "d.created_at",
    decided: "COALESCE(d.decided_at, 0)",
    games: DEVELOPER_COUNT.games,
    servers: DEVELOPER_COUNT.servers,
    players: DEVELOPER_COUNT.players,
  },
  defaultSort: "created",
  defaultDir: "desc",
  defaultLimit: 100,
  maxLimit: 500,
  tieBreak: "d.id",
};

const GAME_PAGE: PageSpec = {
  sorts: {
    id: "g.id",
    name: "g.name COLLATE NOCASE",
    developer: "COALESCE(d.email, '') COLLATE NOCASE",
    status: "g.status",
    created: "g.created_at",
    players: "(SELECT COUNT(*) FROM players p WHERE p.game_id = g.id)",
    servers: "(SELECT COUNT(*) FROM servers s WHERE s.game_id = g.id)",
    saveBytes: "(SELECT COALESCE(SUM(length(data)), 0) FROM saves v WHERE v.game_id = g.id)",
  },
  defaultSort: "created",
  defaultDir: "desc",
  defaultLimit: 100,
  maxLimit: 500,
  tieBreak: "g.id",
};

const query = (spec: PageSpec, extra: Record<string, unknown> = {}) => ({ type: "object", properties: { ...pagingProps(spec), ...extra } });

/** 16 characters without look-alikes (no 0/O, 1/I), shown as XXXX-XXXX-XXXX-XXXX. About 80 bits, one hour, single use. */
const RESET_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const RESET_TTL_MS = 3_600_000;
function newResetCode(): string {
  let raw = "";
  for (let i = 0; i < 16; i++) raw += RESET_ALPHABET[randomInt(RESET_ALPHABET.length)];
  return raw;
}

export function registerHostedAdmin(app: FastifyInstance, { requireAdmin, apiConfig, noStore }: Guard): void {
  const { db, config } = app;
  const opts = { preHandler: requireAdmin, ...apiConfig };

  // ---- developers ----------------------------------------------------------------------------------------------

  interface DeveloperQuery extends PageQuery { status?: (typeof STATUSES)[number]; search?: string }
  app.get<{ Querystring: DeveloperQuery }>(
    "/v1/admin/developers",
    { ...opts, schema: { querystring: query(DEVELOPER_PAGE, { status: { type: "string", enum: STATUSES }, search: { type: "string", maxLength: 64 } }) } },
    async (request, reply) => {
      noStore(reply);
      const where: string[] = [];
      const p: string[] = [];
      if (request.query.status) { where.push("d.status = ?"); p.push(request.query.status); }
      if (request.query.search?.trim()) { where.push("(d.email LIKE ? ESCAPE '\\' OR d.note LIKE ? ESCAPE '\\')"); p.push(likePattern(request.query.search.trim()), likePattern(request.query.search.trim())); }
      const clause = where.length ? ` WHERE ${where.join(" AND ")}` : "";
      const page = resolvePage(DEVELOPER_PAGE, request.query);
      const total = (db.prepare(`SELECT COUNT(*) AS n FROM developers d${clause}`).get(...p) as { n: number }).n;
      const t = now();
      const rows = db
        .prepare(
          `SELECT d.id, d.email, d.status, d.created_at, d.decided_at, d.note, d.reset_hash, d.reset_expires,
             ${DEVELOPER_COUNT.games} AS games, ${DEVELOPER_COUNT.servers} AS servers, ${DEVELOPER_COUNT.players} AS players
           FROM developers d${clause}${page.orderSql}`,
        )
        .all(...p, ...page.params) as unknown as {
          id: string; email: string; status: string; created_at: number; decided_at: number | null; note: string;
          reset_hash: string | null; reset_expires: number | null; games: number; servers: number; players: number;
        }[];
      // Relay clients right now, per developer (sessions know their game; games know their developer).
      const owner = db.prepare("SELECT developer_id FROM games WHERE id = ?");
      const clients = new Map<string, number>();
      for (const s of app.relay.sessions.values()) {
        const dev = s.gameId ? ((owner.get(s.gameId) as { developer_id: string | null } | undefined)?.developer_id ?? null) : null;
        if (dev) clients.set(dev, (clients.get(dev) ?? 0) + 1);
      }
      return {
        total, limit: page.limit, offset: page.offset, sort: page.sort, dir: page.dir,
        developers: rows.map((r) => ({
          id: r.id, email: r.email, status: r.status, createdAt: r.created_at, decidedAt: r.decided_at, note: r.note,
          games: r.games, servers: r.servers, players: r.players, clients: clients.get(r.id) ?? 0,
          resetCodeActive: !!r.reset_hash && (r.reset_expires ?? 0) > t,
        })),
      };
    },
  );

  const decide = (action: "approve" | "reject" | "suspend", status: (typeof STATUSES)[number]) =>
    app.post<{ Params: { id: string }; Body: { note?: string } | null }>(
      `/v1/admin/developers/:id/${action}`,
      { ...opts, schema: { params: uuid, body: noteBody } },
      async (request, reply) => {
        noStore(reply);
        const row = db.prepare("SELECT id, status FROM developers WHERE id = ?").get(request.params.id) as { id: string; status: string } | undefined;
        if (!row) return reply.code(404).send({ error: "not_found" });
        const note = request.body?.note;
        db.prepare("UPDATE developers SET status = ?, decided_at = ?, note = COALESCE(?, note) WHERE id = ?").run(status, Date.now(), note ?? null, row.id);
        // Their games stop working at once (every request re-checks the game and its developer); keys stay stored.
        let games = 0;
        if (status !== "approved") games = Number(db.prepare("UPDATE games SET status = 'suspended' WHERE developer_id = ? AND status = 'active'").run(row.id).changes);
        audit(db, "admin", `developer.${action}`, row.id, { from: row.status, to: status, note: note ?? "", gamesSuspended: games });
        return { id: row.id, status, gamesSuspended: games };
      },
    );
  decide("approve", "approved");
  decide("reject", "rejected");
  decide("suspend", "suspended");

  /**
   * Permanently deletes a developer and everything under them: games, keys, players, scores, saves, achievements,
   * installs and registered servers. The body must repeat the developer's email. The audit entry stays (with the email).
   */
  app.delete<{ Params: { id: string }; Body: { confirm: string } }>(
    "/v1/admin/developers/:id",
    {
      ...opts,
      schema: {
        params: uuid,
        body: { type: "object", required: ["confirm"], additionalProperties: false, properties: { confirm: { type: "string", maxLength: 254 } } },
      },
    },
    async (request, reply) => {
      noStore(reply);
      const row = db.prepare("SELECT id, email FROM developers WHERE id = ?").get(request.params.id) as { id: string; email: string } | undefined;
      if (!row) return reply.code(404).send({ error: "not_found" });
      if (request.body.confirm.trim().toLowerCase() !== row.email) {
        return reply.code(400).send({ error: "confirm_required", message: "Send { \"confirm\": \"<developer email>\" } to delete the developer and all of their games and data." });
      }
      const gameIds = (db.prepare("SELECT id FROM games WHERE developer_id = ?").all(row.id) as { id: string }[]).map((g) => g.id);
      // Written first, with the email in the detail: the row keeps developer_id and developer_email after the delete.
      audit(db, "admin", "developer.delete", row.id, { email: row.email, games: gameIds.length, gameIds });
      deleteDeveloperData(db, row.id);
      for (const id of gameIds) removeGameBuildFiles(config, id);
      let relayClosed = 0;
      for (const id of gameIds) {
        app.requestCounter.forget(id);
        for (const session of [...app.relay.sessions.values()]) {
          if (session.gameId === id) {
            session.close("developer deleted");
            relayClosed++;
          }
        }
      }
      return { ok: true, games: gameIds.length, relayClosed };
    },
  );

  /**
   * One-time reset code for a developer (no email system: the operator passes it on over a trusted channel).
   * Returned once, valid one hour, single use; only its SHA-256 is stored. A newer code replaces an older one.
   */
  app.post<{ Params: { id: string } }>("/v1/admin/developers/:id/reset-password", { ...opts, schema: { params: uuid } }, async (request, reply) => {
    noStore(reply);
    const row = db.prepare("SELECT id, email FROM developers WHERE id = ?").get(request.params.id) as { id: string; email: string } | undefined;
    if (!row) return reply.code(404).send({ error: "not_found" });
    const raw = newResetCode();
    const expiresAt = now() + RESET_TTL_MS;
    db.prepare("UPDATE developers SET reset_hash = ?, reset_expires = ?, reset_attempts = 0 WHERE id = ?").run(sha256(raw), expiresAt, row.id);
    audit(db, "admin", "developer.reset_code", row.id, { email: row.email, expiresAt });
    return { id: row.id, email: row.email, code: raw.replace(/(.{4})(?=.)/g, "$1-"), expiresAt };
  });

  // ---- games ---------------------------------------------------------------------------------------------------

  interface GameListQuery extends PageQuery { developerId?: string; status?: string; search?: string }
  app.get<{ Querystring: GameListQuery }>(
    "/v1/admin/games",
    {
      ...opts,
      schema: {
        querystring: query(GAME_PAGE, {
          developerId: { type: "string", format: "uuid" },
          status: { type: "string", enum: ["active", "suspended"] },
          search: { type: "string", maxLength: 64 },
        }),
      },
    },
    async (request, reply) => {
      noStore(reply);
      const where: string[] = [];
      const p: string[] = [];
      if (request.query.developerId) { where.push("g.developer_id = ?"); p.push(request.query.developerId); }
      if (request.query.status) { where.push("g.status = ?"); p.push(request.query.status); }
      const search = request.query.search?.trim();
      if (search) {
        where.push("(g.id LIKE ? ESCAPE '\\' OR g.name LIKE ? ESCAPE '\\' OR d.email LIKE ? ESCAPE '\\')");
        p.push(likePattern(search), likePattern(search), likePattern(search));
      }
      const clause = where.length ? ` WHERE ${where.join(" AND ")}` : "";
      const page = resolvePage(GAME_PAGE, request.query);
      const total = (db.prepare(`SELECT COUNT(*) AS n FROM games g LEFT JOIN developers d ON d.id = g.developer_id${clause}`).get(...p) as { n: number }).n;
      const rows = db
        .prepare(
          `SELECT g.id, g.name, g.status, g.quotas, g.created_at, g.developer_id, g.server_mode, g.managed_allowed, d.email AS developer_email, d.status AS developer_status
           FROM games g LEFT JOIN developers d ON d.id = g.developer_id${clause}${page.orderSql}`,
        )
        .all(...p, ...page.params) as unknown as {
          id: string; name: string; status: string; quotas: string; created_at: number; developer_id: string | null; developer_email: string | null; developer_status: string | null; server_mode: string; managed_allowed: number;
        }[];
      return {
        total, limit: page.limit, offset: page.offset, sort: page.sort, dir: page.dir,
        defaults: effectiveQuotas(config, null), // what a game gets when it has no override (the dashboard shows it)
        games: rows.map((g) => ({
          id: g.id, name: g.name, status: g.status, createdAt: g.created_at,
          developer: g.developer_id ? { id: g.developer_id, email: g.developer_email, status: g.developer_status } : null,
          quotas: effectiveQuotas(config, g.quotas),
          serverMode: g.server_mode,
          managedAllowed: g.managed_allowed === 1,
          usage: {
            players: countPlayers(db, g.id),
            servers: (db.prepare("SELECT COUNT(*) AS n FROM servers WHERE game_id = ?").get(g.id) as { n: number }).n,
            saveBytes: saveBytes(db, g.id),
            requestsThisMinute: app.requestCounter.usage(g.id).minute,
          },
        })),
      };
    },
  );

  const gameParams = { type: "object", required: ["id"], properties: { id: { type: "string", pattern: GAME_ID_PATTERN.source } } } as const;

  const setGame = (action: "suspend" | "activate", status: "active" | "suspended") =>
    app.post<{ Params: { id: string } }>(
      `/v1/admin/games/:id/${action}`,
      { ...opts, schema: { params: gameParams } },
      async (request, reply) => {
        noStore(reply);
        const res = db.prepare("UPDATE games SET status = ? WHERE id = ?").run(status, request.params.id);
        if (Number(res.changes) === 0) return reply.code(404).send({ error: "not_found" });
        audit(db, "admin", `game.${action}`, request.params.id);
        return { id: request.params.id, status };
      },
    );
  setGame("suspend", "suspended");
  setGame("activate", "active");

  /**
   * Allows (or stops) managed servers for one game. Allowing it lets that developer upload a program this host will run:
   * only for developers you trust. Stopping it also closes the game's rooms.
   */
  app.put<{ Params: { id: string }; Body: { managedAllowed: boolean } }>(
    "/v1/admin/games/:id/hosting",
    {
      ...opts,
      schema: {
        params: gameParams,
        body: { type: "object", required: ["managedAllowed"], additionalProperties: false, properties: { managedAllowed: { type: "boolean" } } },
      },
    },
    async (request, reply) => {
      noStore(reply);
      const allowed = request.body.managedAllowed;
      const res = db
        .prepare("UPDATE games SET managed_allowed = ?, server_mode = CASE WHEN ? = 1 THEN server_mode ELSE 'own' END WHERE id = ?")
        .run(allowed ? 1 : 0, allowed ? 1 : 0, request.params.id);
      if (Number(res.changes) === 0) return reply.code(404).send({ error: "not_found" });
      if (!allowed) {
        for (const room of db.prepare("SELECT id FROM rooms WHERE game_id = ?").all(request.params.id) as { id: string }[]) closeRoom(db, room.id);
      }
      audit(db, "admin", "game.managed_servers", request.params.id, { allowed });
      return { id: request.params.id, managedAllowed: allowed };
    },
  );

  const quotaProps = Object.fromEntries(QUOTA_KEYS.map((k) => [k, { type: ["integer", "null"], minimum: 0 }]));
  app.patch<{ Params: { id: string }; Body: Record<string, number | null> }>(
    "/v1/admin/games/:id/quotas",
    {
      ...opts,
      schema: {
        params: gameParams,
        body: { type: "object", additionalProperties: false, properties: quotaProps },
      },
    },
    async (request, reply) => {
      noStore(reply);
      const row = db.prepare("SELECT quotas FROM games WHERE id = ?").get(request.params.id) as { quotas: string } | undefined;
      if (!row) return reply.code(404).send({ error: "not_found" });
      const own = JSON.parse(row.quotas || "{}") as Record<string, number>;
      for (const [key, value] of Object.entries(request.body ?? {})) {
        if (value === null) delete own[key]; // null = back to the default
        else own[key] = value;
      }
      db.prepare("UPDATE games SET quotas = ? WHERE id = ?").run(JSON.stringify(own), request.params.id);
      audit(db, "admin", "game.quotas", request.params.id, request.body ?? {});
      return { id: request.params.id, quotas: effectiveQuotas(config, JSON.stringify(own)) };
    },
  );

  /** Keys of a game, read-only: prefix and state only, never a secret or hash. */
  app.get<{ Params: { id: string } }>("/v1/admin/games/:id/keys", { ...opts, schema: { params: gameParams } }, async (request, reply) => {
    noStore(reply);
    if (!db.prepare("SELECT 1 FROM games WHERE id = ?").get(request.params.id)) return reply.code(404).send({ error: "not_found" });
    const t = now();
    const rows = db.prepare("SELECT id, kind, name, prefix, created_at, expires_at, revoked_at, last_used_at FROM api_keys WHERE game_id = ? ORDER BY created_at").all(request.params.id) as unknown as {
      id: string; kind: string; name: string; prefix: string; created_at: number; expires_at: number | null; revoked_at: number | null; last_used_at: number | null;
    }[];
    return {
      keys: rows.map((k) => ({
        id: k.id, kind: k.kind, name: k.name, prefix: k.prefix, createdAt: k.created_at, expiresAt: k.expires_at, lastUsedAt: k.last_used_at, revokedAt: k.revoked_at,
        state: k.revoked_at !== null ? "revoked" : k.expires_at !== null && k.expires_at <= t ? "expired" : "active",
      })),
    };
  });

  // Game manager API for the operator: the same read-only data the developer sees for their own game.
  registerGameManager(app, {
    base: "/v1/admin/games/:id",
    routeOptions: opts,
    resolve: (request) =>
      db.prepare("SELECT id, name, status, quotas, created_at FROM games WHERE id = ?").get((request.params as { id: string }).id) as unknown as GameRef | undefined,
    noStore,
  });

  // ---- audit ---------------------------------------------------------------------------------------------------

  interface AuditQuery extends PageQuery { developerId?: string; developer?: string; gameId?: string; action?: string; q?: string; range?: string; since?: number }
  app.get<{ Querystring: AuditQuery }>(
    "/v1/admin/audit",
    {
      ...opts,
      schema: {
        querystring: query(AUDIT_PAGE, {
          developerId: { type: "string", maxLength: 64 },
          developer: { type: "string", maxLength: 64 },
          gameId: { type: "string", pattern: GAME_ID_PATTERN.source },
          action: { type: "string", maxLength: 64 },
          q: { type: "string", maxLength: 64 },
          range: { type: "string", enum: ["1h", "24h", "7d", "all"] },
          since: { type: "integer", minimum: 0 },
        }),
      },
    },
    async (request, reply) => {
      noStore(reply);
      const qs = request.query;
      const span = qs.range ? RANGES[qs.range] : undefined;
      const result = queryAudit(
        db,
        {
          developerId: qs.developerId, developer: qs.developer?.trim(), gameId: qs.gameId, action: qs.action?.trim(), q: qs.q?.trim(),
          since: span ? now() - span : qs.since,
        },
        qs,
      );
      return { entries: result.entries, total: result.total, limit: result.limit, offset: result.offset, sort: result.sort, dir: result.dir };
    },
  );
}
