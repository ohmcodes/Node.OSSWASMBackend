import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DeveloperClaims } from "../auth.js";
import { audit } from "../audit.js";
import { countPlayers, deleteGameData, deletePlayerData, saveBytes } from "../data.js";
import { now } from "../db.js";
import { effectiveQuotas } from "../quotas.js";
import { burnPasswordTime, generateKey, hashPassword, type KeyRow, verifyPassword } from "../secrets.js";

/**
 * Developer API (hosted mode only). A developer signs up (status pending), the operator approves, then the developer
 * creates games and their keys. Tokens are JWTs with typ "dev" (12 h), separate from player and admin tokens.
 * A pending, rejected or suspended developer never gets a token and can't create anything.
 */

declare module "fastify" {
  interface FastifyRequest {
    /** Set by requireDeveloper. */
    developerId?: string;
  }
}

interface DeveloperRow {
  id: string;
  email: string;
  password_hash: string;
  status: "pending" | "approved" | "rejected" | "suspended";
  created_at: number;
}

interface GameDbRow {
  id: string;
  name: string;
  status: string;
  quotas: string;
  created_at: number;
}

const MAX_KEYS_PER_GAME = 50;
const MAX_OVERLAP_SECONDS = 7 * 24 * 3600;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

const idParam = { type: "string", pattern: "^[A-Za-z0-9_.-]{1,64}$" } as const;
const gameParams = { type: "object", required: ["id"], properties: { id: idParam } } as const;

const keyView = (r: KeyRow) => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  prefix: r.prefix,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  lastUsedAt: r.last_used_at,
  revokedAt: r.revoked_at,
});

export default async function developerRoutes(app: FastifyInstance) {
  const { db, config } = app;

  const strict = (max: number, timeWindow: string) => ({ config: { rateLimit: { max, timeWindow } } });

  const requireDeveloper = async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const claims = await request.jwtVerify<DeveloperClaims>();
      if (claims.typ !== "dev") throw new Error("wrong token type");
      const row = db.prepare("SELECT id, status FROM developers WHERE id = ?").get(claims.sub) as { id: string; status: string } | undefined;
      // Status is read on every call: suspending a developer cuts off a token that is still valid.
      if (!row || row.status !== "approved") {
        return reply.code(403).send({ error: "not_approved", message: "This developer account is not active." });
      }
      request.developerId = row.id;
    } catch {
      return reply.code(401).send({ error: "unauthorized", message: "Sign in again." });
    }
  };

  const ownGame = (request: FastifyRequest, id: string): GameDbRow | undefined =>
    db.prepare("SELECT id, name, status, quotas, created_at FROM games WHERE id = ? AND developer_id = ?").get(id, request.developerId ?? "") as unknown as GameDbRow | undefined;
  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "not_found", message: "No such game." });
  const gameView = (g: GameDbRow) => ({ id: g.id, name: g.name, status: g.status, createdAt: g.created_at, quotas: effectiveQuotas(config, g.quotas) });
  const actor = (request: FastifyRequest) => `dev:${request.developerId}`;

  // ---- account ---------------------------------------------------------------------------------------------

  app.post<{ Body: { email: string; password: string; name?: string } }>(
    "/v1/dev/signup",
    {
      ...strict(config.devSignupPerHour, "1 hour"),
      schema: {
        body: {
          type: "object",
          required: ["email", "password"],
          additionalProperties: false,
          properties: {
            email: { type: "string", maxLength: 254 },
            password: { type: "string", minLength: 10, maxLength: 200 },
            name: { type: "string", maxLength: 80 },
          },
        },
      },
    },
    async (request, reply) => {
      const email = request.body.email.trim().toLowerCase();
      if (!EMAIL.test(email)) return reply.code(400).send({ error: "bad_request", message: "That does not look like an email address." });
      if (db.prepare("SELECT 1 FROM developers WHERE email = ?").get(email)) {
        return reply.code(409).send({ error: "email_taken", message: "An account with this email already exists." });
      }
      const id = randomUUID();
      db.prepare("INSERT INTO developers (id, email, password_hash, status, created_at, note) VALUES (?, ?, ?, 'pending', ?, ?)").run(
        id, email, await hashPassword(request.body.password), now(), (request.body.name ?? "").trim(),
      );
      audit(db, `dev:${id}`, "developer.signup", id);
      return reply.code(201).send({ id, status: "pending", message: "Account created. The operator must approve it before you can sign in." });
    },
  );

  app.post<{ Body: { email: string; password: string } }>(
    "/v1/dev/login",
    {
      ...strict(10, "5 minutes"),
      schema: {
        body: {
          type: "object",
          required: ["email", "password"],
          additionalProperties: false,
          properties: { email: { type: "string", maxLength: 254 }, password: { type: "string", maxLength: 200 } },
        },
      },
    },
    async (request, reply) => {
      const email = request.body.email.trim().toLowerCase();
      const row = db.prepare("SELECT id, email, password_hash, status, created_at FROM developers WHERE email = ?").get(email) as DeveloperRow | undefined;
      if (!row) await burnPasswordTime(request.body.password);
      if (!row || !(await verifyPassword(request.body.password, row.password_hash))) {
        return reply.code(401).send({ error: "invalid_credentials", message: "Wrong email or password." });
      }
      if (row.status === "pending") return reply.code(403).send({ error: "pending_approval", message: "Your account is waiting for the operator's approval." });
      if (row.status === "rejected") return reply.code(403).send({ error: "rejected", message: "This signup was not approved." });
      if (row.status === "suspended") return reply.code(403).send({ error: "suspended", message: "This account is suspended." });
      const expiresIn = 12 * 3600;
      audit(db, `dev:${row.id}`, "developer.login", row.id);
      return { token: app.jwt.sign({ typ: "dev", sub: row.id }, { expiresIn }), expiresIn };
    },
  );

  app.get("/v1/dev/me", { preHandler: requireDeveloper }, async (request) => {
    const row = db.prepare("SELECT id, email, status, created_at FROM developers WHERE id = ?").get(request.developerId ?? "") as unknown as DeveloperRow;
    const games = (db.prepare("SELECT COUNT(*) AS n FROM games WHERE developer_id = ?").get(row.id) as { n: number }).n;
    return { id: row.id, email: row.email, status: row.status, createdAt: row.created_at, games, maxGames: config.devMaxGames };
  });

  // ---- games -----------------------------------------------------------------------------------------------

  app.post<{ Body: { name: string } }>(
    "/v1/dev/games",
    {
      preHandler: requireDeveloper,
      schema: { body: { type: "object", required: ["name"], additionalProperties: false, properties: { name: { type: "string", minLength: 1, maxLength: 64 } } } },
    },
    async (request, reply) => {
      const name = request.body.name.trim();
      if (!name) return reply.code(400).send({ error: "bad_request", message: "The game needs a name." });
      const owned = (db.prepare("SELECT COUNT(*) AS n FROM games WHERE developer_id = ?").get(request.developerId ?? "") as { n: number }).n;
      if (owned >= config.devMaxGames) {
        return reply.code(429).send({ error: "quota_exceeded", message: `You can have at most ${config.devMaxGames} games.` });
      }
      const id = `g_${randomBytes(9).toString("base64url")}`; // 12 url-safe characters
      db.prepare("INSERT INTO games (id, developer_id, name, status, quotas, created_at) VALUES (?, ?, ?, 'active', '{}', ?)").run(id, request.developerId ?? null, name, now());
      audit(db, actor(request), "game.create", id, { name });
      return reply.code(201).send(gameView(ownGame(request, id) as GameDbRow));
    },
  );

  app.get("/v1/dev/games", { preHandler: requireDeveloper }, async (request) => {
    const rows = db.prepare("SELECT id, name, status, quotas, created_at FROM games WHERE developer_id = ? ORDER BY created_at").all(request.developerId ?? "") as unknown as GameDbRow[];
    return { games: rows.map(gameView) };
  });

  app.get<{ Params: { id: string } }>("/v1/dev/games/:id", { preHandler: requireDeveloper, schema: { params: gameParams } }, async (request, reply) => {
    const game = ownGame(request, request.params.id);
    return game ? gameView(game) : notFound(reply);
  });

  /** Deletes the game and all of its data. The body must repeat the game id so a stray call can't do it. */
  app.delete<{ Params: { id: string }; Body: { confirm: string } }>(
    "/v1/dev/games/:id",
    {
      preHandler: requireDeveloper,
      schema: {
        params: gameParams,
        body: { type: "object", required: ["confirm"], additionalProperties: false, properties: { confirm: { type: "string", maxLength: 64 } } },
      },
    },
    async (request, reply) => {
      const game = ownGame(request, request.params.id);
      if (!game) return notFound(reply);
      if (request.body.confirm !== game.id) {
        return reply.code(400).send({ error: "confirm_required", message: "Send { \"confirm\": \"<game id>\" } to delete the game and all of its data." });
      }
      audit(db, actor(request), "game.delete", game.id, { name: game.name });
      deleteGameData(db, game.id);
      app.requestCounter.forget(game.id);
      return { ok: true };
    },
  );

  // ---- keys ------------------------------------------------------------------------------------------------

  const KINDS = ["server", "dev", "build"] as const;

  function createKey(gameId: string, kind: KeyRow["kind"], name: string) {
    const key = generateKey(kind);
    const id = randomUUID();
    const t = now();
    db.prepare("INSERT INTO api_keys (id, game_id, kind, name, prefix, key_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      id, gameId, kind, name, key.prefix, key.hash, t,
    );
    return { id, kind, name, prefix: key.prefix, createdAt: t, expiresAt: null, key: key.secret };
  }
  const activeKeys = (gameId: string) =>
    (db.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE game_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)").get(gameId, now()) as { n: number }).n;
  const keyOf = (gameId: string, keyId: string) => db.prepare("SELECT * FROM api_keys WHERE id = ? AND game_id = ?").get(keyId, gameId) as KeyRow | undefined;
  const noStore = (reply: FastifyReply) => reply.header("cache-control", "no-store");

  /** The secret is in this response and nowhere else, ever. */
  app.post<{ Params: { id: string }; Body: { kind: (typeof KINDS)[number]; name: string } }>(
    "/v1/dev/games/:id/keys",
    {
      preHandler: requireDeveloper,
      schema: {
        params: gameParams,
        body: {
          type: "object",
          required: ["kind", "name"],
          additionalProperties: false,
          properties: { kind: { type: "string", enum: KINDS }, name: { type: "string", minLength: 1, maxLength: 64 } },
        },
      },
    },
    async (request, reply) => {
      const game = ownGame(request, request.params.id);
      if (!game) return notFound(reply);
      if (activeKeys(game.id) >= MAX_KEYS_PER_GAME) return reply.code(429).send({ error: "quota_exceeded", message: "Too many active keys. Revoke some first." });
      const created = createKey(game.id, request.body.kind, request.body.name.trim());
      audit(db, actor(request), "key.create", game.id, { keyId: created.id, kind: created.kind, name: created.name });
      noStore(reply);
      return reply.code(201).send(created);
    },
  );

  app.get<{ Params: { id: string } }>("/v1/dev/games/:id/keys", { preHandler: requireDeveloper, schema: { params: gameParams } }, async (request, reply) => {
    const game = ownGame(request, request.params.id);
    if (!game) return notFound(reply);
    const rows = db.prepare("SELECT * FROM api_keys WHERE game_id = ? ORDER BY created_at").all(game.id) as unknown as KeyRow[];
    return { keys: rows.map(keyView) };
  });

  const keyParams = { type: "object", required: ["id", "keyId"], properties: { id: idParam, keyId: { type: "string", format: "uuid" } } } as const;

  app.delete<{ Params: { id: string; keyId: string } }>(
    "/v1/dev/games/:id/keys/:keyId",
    { preHandler: requireDeveloper, schema: { params: keyParams } },
    async (request, reply) => {
      const game = ownGame(request, request.params.id);
      const key = game ? keyOf(game.id, request.params.keyId) : undefined;
      if (!game || !key) return reply.code(404).send({ error: "not_found", message: "No such key." });
      if (key.revoked_at === null) {
        db.prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ?").run(now(), key.id);
        audit(db, actor(request), "key.revoke", game.id, { keyId: key.id, kind: key.kind });
      }
      return { ok: true };
    },
  );

  /** New key of the same kind and name; the old one keeps working for the overlap so servers can be restarted one by one. */
  app.post<{ Params: { id: string; keyId: string }; Body: { overlapSeconds?: number } | null }>(
    "/v1/dev/games/:id/keys/:keyId/rotate",
    {
      preHandler: requireDeveloper,
      schema: {
        params: keyParams,
        body: {
          type: ["object", "null"],
          additionalProperties: false,
          properties: { overlapSeconds: { type: "integer", minimum: 0, maximum: MAX_OVERLAP_SECONDS } },
        },
      },
    },
    async (request, reply) => {
      const game = ownGame(request, request.params.id);
      const old = game ? keyOf(game.id, request.params.keyId) : undefined;
      if (!game || !old) return reply.code(404).send({ error: "not_found", message: "No such key." });
      if (old.revoked_at !== null || (old.expires_at !== null && old.expires_at <= now())) {
        return reply.code(409).send({ error: "key_inactive", message: "This key is already revoked or expired." });
      }
      const overlap = request.body?.overlapSeconds ?? 3600;
      const until = now() + overlap * 1000;
      const created = createKey(game.id, old.kind, old.name);
      db.prepare("UPDATE api_keys SET expires_at = ? WHERE id = ? AND (expires_at IS NULL OR expires_at > ?)").run(until, old.id, until);
      audit(db, actor(request), "key.rotate", game.id, { oldKeyId: old.id, newKeyId: created.id, overlapSeconds: overlap });
      noStore(reply);
      return reply.code(201).send({ ...created, replaces: old.id, oldKeyExpiresAt: Math.min(until, old.expires_at ?? until) });
    },
  );

  // ---- players, installs, usage ------------------------------------------------------------------------------

  app.delete<{ Params: { id: string; playerId: string } }>(
    "/v1/dev/games/:id/players/:playerId",
    {
      preHandler: requireDeveloper,
      schema: { params: { type: "object", required: ["id", "playerId"], properties: { id: idParam, playerId: { type: "string", format: "uuid" } } } },
    },
    async (request, reply) => {
      const game = ownGame(request, request.params.id);
      if (!game) return notFound(reply);
      if (!deletePlayerData(db, game.id, request.params.playerId)) return reply.code(404).send({ error: "not_found", message: "No such player in this game." });
      audit(db, actor(request), "player.delete", game.id, { playerId: request.params.playerId });
      return { ok: true };
    },
  );

  /** Blocks one install: it can no longer refresh, and that player can't log in again until the player's data is deleted. */
  app.delete<{ Params: { id: string; installId: string } }>(
    "/v1/dev/games/:id/installs/:installId",
    {
      preHandler: requireDeveloper,
      schema: { params: { type: "object", required: ["id", "installId"], properties: { id: idParam, installId: { type: "string", format: "uuid" } } } },
    },
    async (request, reply) => {
      const game = ownGame(request, request.params.id);
      if (!game) return notFound(reply);
      const res = db.prepare("UPDATE installs SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND game_id = ?").run(now(), request.params.installId, game.id);
      if (Number(res.changes) === 0) return reply.code(404).send({ error: "not_found", message: "No such install." });
      audit(db, actor(request), "install.revoke", game.id, { installId: request.params.installId });
      return { ok: true };
    },
  );

  app.get<{ Params: { id: string } }>("/v1/dev/games/:id/usage", { preHandler: requireDeveloper, schema: { params: gameParams } }, async (request, reply) => {
    const game = ownGame(request, request.params.id);
    if (!game) return notFound(reply);
    const quotas = effectiveQuotas(config, game.quotas);
    const servers = (db.prepare("SELECT COUNT(*) AS n FROM servers WHERE game_id = ?").get(game.id) as { n: number }).n;
    const requests = app.requestCounter.usage(game.id);
    return {
      players: countPlayers(db, game.id),
      servers,
      saveBytes: saveBytes(db, game.id),
      requests: { thisMinute: requests.minute, today: requests.day },
      quotas,
    };
  });
}
