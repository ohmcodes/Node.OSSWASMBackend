import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { audit } from "../audit.js";
import { countPlayers, saveBytes } from "../data.js";
import { GAME_ID_PATTERN } from "../game.js";
import { effectiveQuotas, QUOTA_KEYS } from "../quotas.js";

/**
 * Operator side of hosted mode, registered by adminRoutes behind the same admin session (key + authenticator).
 * Approve / reject / suspend developers, suspend / activate games, change quotas, read the audit log.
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

export function registerHostedAdmin(app: FastifyInstance, { requireAdmin, apiConfig, noStore }: Guard): void {
  const { db, config } = app;
  const opts = { preHandler: requireAdmin, ...apiConfig };

  app.get<{ Querystring: { status?: (typeof STATUSES)[number] } }>(
    "/v1/admin/developers",
    { ...opts, schema: { querystring: { type: "object", properties: { status: { type: "string", enum: STATUSES } } } } },
    async (request, reply) => {
      noStore(reply);
      const rows = (
        request.query.status
          ? db.prepare("SELECT id, email, status, created_at, decided_at, note FROM developers WHERE status = ? ORDER BY created_at DESC LIMIT 1000").all(request.query.status)
          : db.prepare("SELECT id, email, status, created_at, decided_at, note FROM developers ORDER BY created_at DESC LIMIT 1000").all()
      ) as { id: string; email: string; status: string; created_at: number; decided_at: number | null; note: string }[];
      const gameCount = db.prepare("SELECT COUNT(*) AS n FROM games WHERE developer_id = ?");
      return {
        developers: rows.map((r) => ({
          id: r.id, email: r.email, status: r.status, createdAt: r.created_at, decidedAt: r.decided_at, note: r.note,
          games: (gameCount.get(r.id) as { n: number }).n,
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

  app.get("/v1/admin/games", opts, async (_request, reply) => {
    noStore(reply);
    const rows = db
      .prepare(
        `SELECT g.id, g.name, g.status, g.quotas, g.created_at, g.developer_id, d.email AS developer_email, d.status AS developer_status
         FROM games g LEFT JOIN developers d ON d.id = g.developer_id ORDER BY g.created_at DESC LIMIT 1000`,
      )
      .all() as { id: string; name: string; status: string; quotas: string; created_at: number; developer_id: string | null; developer_email: string | null; developer_status: string | null }[];
    return {
      defaults: effectiveQuotas(config, null), // what a game gets when it has no override (the dashboard shows it)
      games: rows.map((g) => ({
        id: g.id, name: g.name, status: g.status, createdAt: g.created_at,
        developer: g.developer_id ? { id: g.developer_id, email: g.developer_email, status: g.developer_status } : null,
        quotas: effectiveQuotas(config, g.quotas),
        usage: {
          players: countPlayers(db, g.id),
          servers: (db.prepare("SELECT COUNT(*) AS n FROM servers WHERE game_id = ?").get(g.id) as { n: number }).n,
          saveBytes: saveBytes(db, g.id),
          requestsThisMinute: app.requestCounter.usage(g.id).minute,
        },
      })),
    };
  });

  const setGame = (action: "suspend" | "activate", status: "active" | "suspended") =>
    app.post<{ Params: { id: string } }>(
      `/v1/admin/games/:id/${action}`,
      { ...opts, schema: { params: { type: "object", required: ["id"], properties: { id: { type: "string", pattern: GAME_ID_PATTERN.source } } } } },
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

  const quotaProps = Object.fromEntries(QUOTA_KEYS.map((k) => [k, { type: ["integer", "null"], minimum: 0 }]));
  app.patch<{ Params: { id: string }; Body: Record<string, number | null> }>(
    "/v1/admin/games/:id/quotas",
    {
      ...opts,
      schema: {
        params: { type: "object", required: ["id"], properties: { id: { type: "string", pattern: GAME_ID_PATTERN.source } } },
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

  app.get<{ Querystring: { limit?: number } }>(
    "/v1/admin/audit",
    { ...opts, schema: { querystring: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 500, default: 100 } } } } },
    async (request, reply) => {
      noStore(reply);
      const rows = db.prepare("SELECT id, at, actor, action, target, detail FROM audit_log ORDER BY id DESC LIMIT ?").all(request.query.limit ?? 100) as {
        id: number; at: number; actor: string; action: string; target: string; detail: string;
      }[];
      return { entries: rows.map((r) => ({ id: r.id, at: r.at, actor: r.actor, action: r.action, target: r.target, detail: JSON.parse(r.detail) as unknown })) };
    },
  );
}
