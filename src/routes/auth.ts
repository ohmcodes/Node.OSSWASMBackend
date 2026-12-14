import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { requirePlayer, safeEqual, sha256 } from "../auth.js";
import { countPlayers, linkedProviders } from "../data.js";
import { now } from "../db.js";
import { quotasFor } from "../game.js";
import { randomGuestName, sanitizeDisplayName } from "../names.js";
import { isBanned, issueLogin, issueToken, type PlayerRow } from "../session.js";

const displayName = { type: "string", minLength: 1, maxLength: 32 } as const;

export default async function authRoutes(app: FastifyInstance) {
  const { db, config } = app;

  const findByDevice = db.prepare("SELECT id, display_name, created_at FROM players WHERE game_id = ? AND device_hash = ?");
  const findById = db.prepare("SELECT id, display_name, created_at FROM players WHERE game_id = ? AND id = ?");
  const insert = db.prepare(
    "INSERT INTO players (id, game_id, display_name, device_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const touch = db.prepare("UPDATE players SET last_seen_at = ? WHERE game_id = ? AND id = ?");
  const rename = db.prepare("UPDATE players SET display_name = ? WHERE game_id = ? AND id = ?");

  /**
   * Guest login. The client sends a stable deviceId (browser: random id kept in browser storage;
   * PC: derived from the machine), so the same browser / PC gets the same player back.
   * New players get a random friendly name ("SwiftOtter4821") unless they send one.
   * Names are sanitized; a name that is empty after cleaning is ignored.
   */
  app.post<{ Body: { deviceId?: string; displayName?: string } }>(
    "/v1/auth/guest",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            deviceId: { type: "string", minLength: 16, maxLength: 128 },
            displayName,
          },
        },
      },
    },
    async (request, reply) => {
      const gameId = request.gameId;
      const { deviceId, displayName: rawName } = request.body ?? {};
      const name = rawName ? sanitizeDisplayName(rawName) || undefined : undefined;
      const deviceHash = deviceId ? sha256(deviceId) : null;

      let row = deviceHash ? (findByDevice.get(gameId, deviceHash) as PlayerRow | undefined) : undefined;
      if (row) {
        touch.run(now(), gameId, row.id);
        if (name && name !== row.display_name) {
          rename.run(name, gameId, row.id);
          row = { ...row, display_name: name };
        }
      } else {
        const quotas = quotasFor(app, gameId);
        if (quotas && countPlayers(db, gameId) >= quotas.maxPlayers) {
          return reply.code(429).send({ error: "quota_exceeded", message: "This game has reached its player limit." });
        }
        const id = randomUUID();
        const t = now();
        const finalName = name ?? randomGuestName();
        insert.run(id, gameId, finalName, deviceHash, t, t);
        row = { id, display_name: finalName, created_at: t };
      }
      const login = issueLogin(app, gameId, row);
      if (!login) return reply.code(403).send({ error: "player_revoked", message: "This player is blocked in this game." });
      return login;
    },
  );

  /** Trade the install credential for a fresh access token. The install stays valid until it is rotated or revoked. */
  app.post<{ Body: { installId: string; secret: string } }>(
    "/v1/auth/refresh",
    {
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
      schema: {
        body: {
          type: "object",
          required: ["installId", "secret"],
          additionalProperties: false,
          properties: { installId: { type: "string", format: "uuid" }, secret: { type: "string", minLength: 1, maxLength: 128 } },
        },
      },
    },
    async (request, reply) => {
      const denied = () => reply.code(401).send({ error: "unauthorized", message: "The install credential is not valid." });
      const row = db
        .prepare("SELECT id, player_id, secret_hash, revoked_at FROM installs WHERE id = ? AND game_id = ?")
        .get(request.body.installId, request.gameId) as { id: string; player_id: string; secret_hash: string; revoked_at: number | null } | undefined;
      if (!row || row.revoked_at !== null || !safeEqual(row.secret_hash, sha256(request.body.secret))) return denied();
      const player = findById.get(request.gameId, row.player_id) as PlayerRow | undefined;
      if (!player || isBanned(db, request.gameId, player.id)) return denied();
      db.prepare("UPDATE installs SET last_used_at = ? WHERE id = ?").run(now(), row.id);
      touch.run(now(), request.gameId, player.id);
      return issueToken(app, request.gameId, player);
    },
  );

  app.get("/v1/me", { preHandler: requirePlayer }, async (request, reply) => {
    const row = findById.get(request.gameId, request.user.sub) as PlayerRow | undefined;
    if (!row) return reply.code(404).send({ error: "not_found" });
    return { id: row.id, displayName: row.display_name, createdAt: row.created_at, linked: linkedProviders(db, request.gameId, row.id) };
  });

  /**
   * Unlinks an external login. The player keeps the id and all progress and is a guest again. A player who only ever
   * used the provider has no device yet: send this install's deviceId so guest login can find the account.
   */
  app.delete<{ Params: { provider: string }; Body: { deviceId?: string } | null }>(
    "/v1/me/identities/:provider",
    {
      preHandler: requirePlayer,
      schema: {
        params: { type: "object", properties: { provider: { type: "string", maxLength: 32 } } },
        body: { type: ["object", "null"], properties: { deviceId: { type: "string", minLength: 16, maxLength: 128 } } },
      },
    },
    async (request, reply) => {
      const { gameId } = request;
      const id = request.user.sub;
      const { provider } = request.params;
      if (!linkedProviders(db, gameId, id).includes(provider)) {
        return reply.code(404).send({ error: "not_linked", message: "This account is not linked." });
      }
      const row = db.prepare("SELECT device_hash FROM players WHERE game_id = ? AND id = ?").get(gameId, id) as { device_hash: string | null };
      if (!row.device_hash) {
        const deviceId = request.body?.deviceId;
        if (!deviceId) return reply.code(400).send({ error: "device_required", message: "Send deviceId so this account can still be opened as a guest." });
        const deviceHash = sha256(deviceId);
        if (findByDevice.get(gameId, deviceHash)) {
          return reply.code(409).send({ error: "device_in_use", message: "This device already has a guest account. Sign in as guest to use it." });
        }
        db.prepare("UPDATE players SET device_hash = ? WHERE game_id = ? AND id = ?").run(deviceHash, gameId, id);
      }
      db.prepare("DELETE FROM identities WHERE game_id = ? AND player_id = ? AND provider = ?").run(gameId, id, provider);
      return { linked: linkedProviders(db, gameId, id) };
    },
  );

  /** Rename and get a fresh token carrying the new name. */
  app.patch<{ Body: { displayName: string } }>(
    "/v1/me",
    {
      preHandler: requirePlayer,
      schema: {
        body: {
          type: "object",
          required: ["displayName"],
          additionalProperties: false,
          properties: { displayName },
        },
      },
    },
    async (request, reply) => {
      const clean = sanitizeDisplayName(request.body.displayName);
      if (!clean) return reply.code(400).send({ error: "bad_request", message: "Display name is empty after removing invalid characters." });
      rename.run(clean, request.gameId, request.user.sub);
      const row = findById.get(request.gameId, request.user.sub) as PlayerRow | undefined;
      if (!row) return reply.code(404).send({ error: "not_found" });
      return issueToken(app, request.gameId, row);
    },
  );
}
