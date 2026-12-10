import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { type AdminClaims, safeEqual, sha256 } from "../auth.js";
import { now } from "../db.js";
import { startSampler, systemInfo } from "../metrics.js";
import { parseConnectUrl } from "../relay.js";
import { newRecoveryCodes, newSecret, otpauthUri, verifyTotp } from "../totp.js";
import { VERSION } from "../app.js";
import { type PageQuery, type PageSpec, likePattern, pagingProps, resolvePage } from "../paging.js";
import { registerHostedAdmin } from "./admin-hosted.js";
import { registerRoomControl } from "./room-control.js";

/**
 * Admin dashboard: static files in /public served under /admin/, plus a small JSON API under /v1/admin/.
 * Sign-in: ADMIN_KEY (the setup key) -> first time only: scan a QR code into an authenticator app (TOTP 2FA) ->
 * afterwards key + 6-digit code. The API accepts only the session token that last step returns (Authorization: Bearer).
 * With no ADMIN_KEY the API answers 503 and the page shows how to turn it on. The page uses no external scripts, fonts or styles, so a strict CSP is possible.
 */

export const PUBLIC_DIR = resolve(fileURLToPath(new URL("../../public/", import.meta.url)));

export const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
};

export const SECURITY_HEADERS = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cache-control": "no-cache",
};

interface ServerRow {
  id: string;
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
}

const FAIL_LIMIT = 10; // wrong keys or codes per IP ...
const FAIL_WINDOW_MS = 5 * 60_000; // ... within this window, then locked out until it passes

export default async function adminRoutes(app: FastifyInstance) {
  const { db, config } = app;

  const liveCount = db.prepare("SELECT COUNT(*) AS servers, COALESCE(SUM(players), 0) AS players FROM servers WHERE last_heartbeat >= ?");
  const sampler = startSampler({
    requests: () => app.httpStats.requests,
    relay: () => ({
      connections: app.relay.connections,
      bytesUp: app.relay.totals.bytesUp,
      bytesDown: app.relay.totals.bytesDown,
    }),
    servers: () => {
      const row = liveCount.get(now() - config.serverTtl * 1000) as { servers: number; players: number };
      return { servers: row.servers, players: row.players };
    },
  });
  app.addHook("onClose", async () => sampler.stop());

  // ---- static dashboard ---------------------------------------------------------------------

  app.get("/admin", async (_request, reply) => reply.redirect("/admin/", 302));

  app.get<{ Params: { "*": string } }>("/admin/*", async (request, reply) => {
    const rel = request.params["*"] || "index.html";
    const file = resolve(join(PUBLIC_DIR, normalize(rel.endsWith("/") ? `${rel}index.html` : rel)));
    const type = MIME[extname(file).toLowerCase()];
    if (!type || !(file === PUBLIC_DIR || file.startsWith(PUBLIC_DIR + sep))) return reply.code(404).send({ error: "not_found" });
    try {
      const body = await readFile(file);
      const etag = `"${createHash("sha1").update(body).digest("hex").slice(0, 20)}"`; // revalidated on every load
      if (request.headers["if-none-match"] === etag) return reply.headers({ ...SECURITY_HEADERS, etag }).code(304).send();
      return reply.headers({ ...SECURITY_HEADERS, "content-type": type, etag }).send(body);
    } catch {
      return reply.code(404).send({ error: "not_found" });
    }
  });

  // ---- admin API ----------------------------------------------------------------------------

  // ---- sign in: setup key -> (first time) authenticator enrollment -> key + code every time after ----------

  interface TwoFa {
    secret: string;
    enabled: number;
    last_step: number;
    recovery: string;
  }
  const getTwoFa = () => db.prepare("SELECT secret, enabled, last_step, recovery FROM admin_2fa WHERE id = 1").get() as TwoFa | undefined;
  const isEnrolled = () => getTwoFa()?.enabled === 1;

  if (config.adminReset2fa) {
    db.prepare("DELETE FROM admin_2fa").run();
    app.log.warn("ADMIN_RESET_2FA is set: the admin authenticator was cleared. Remove the setting after the next login.");
  }

  const failures = new Map<string, { count: number; first: number }>();
  const isLocked = (ip: string) => {
    const f = failures.get(ip);
    if (!f) return false;
    if (now() - f.first > FAIL_WINDOW_MS) {
      failures.delete(ip);
      return false;
    }
    return f.count >= FAIL_LIMIT;
  };
  const recordFailure = (ip: string) => {
    const f = failures.get(ip) ?? { count: 0, first: now() };
    f.count++;
    failures.set(ip, f);
  };

  /** Shared gate for every sign-in step: dashboard on, IP not locked out. */
  const gate = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!config.adminKey) {
      return reply.code(503).send({ error: "admin_disabled", message: "Set ADMIN_KEY on the backend to enable the dashboard." });
    }
    if (isLocked(request.ip)) {
      return reply.code(429).send({ error: "locked", message: "Too many failed attempts. Try again in a few minutes." });
    }
  };

  const bearer = (request: FastifyRequest): string | undefined => {
    const h = request.headers.authorization;
    return typeof h === "string" && h.startsWith("Bearer ") ? h.slice(7) : undefined;
  };

  /** Verify a token of the wanted type; returns false (after sending 401) when it is wrong. */
  const needToken = (type: AdminClaims["typ"]) => async (request: FastifyRequest, reply: FastifyReply) => {
    const denied = await gate(request, reply);
    if (denied) return denied;
    const token = bearer(request);
    try {
      if (!token) throw new Error("no token");
      const claims = app.jwt.verify<{ typ: string }>(token);
      if (claims.typ !== type) throw new Error("wrong token type");
    } catch {
      return reply.code(401).send({ error: "unauthorized", message: "Sign in again." });
    }
  };
  const requireAdmin = needToken("admin");

  const loginLimit = { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } };
  const issuer = "OSS WASM";
  const account = (() => {
    try {
      return new URL(config.publicUrl).host || "backend";
    } catch {
      return "backend";
    }
  })();

  const sessionToken = () => {
    const expiresIn = 12 * 3600;
    return { token: app.jwt.sign({ typ: "admin", sub: "admin" }, { expiresIn }), expiresIn };
  };

  /** Step 1: the setup key (ADMIN_KEY). Never issues a session by itself. */
  app.post<{ Body: { key: string } }>(
    "/v1/admin/login",
    {
      preHandler: gate,
      ...loginLimit,
      schema: {
        body: { type: "object", required: ["key"], additionalProperties: false, properties: { key: { type: "string", maxLength: 256 } } },
      },
    },
    async (request, reply) => {
      noStore(reply);
      if (!request.body.key || !safeEqual(request.body.key, config.adminKey)) {
        recordFailure(request.ip);
        return reply.code(401).send({ error: "unauthorized", message: "Wrong key." });
      }
      if (isEnrolled()) {
        return { step: "code", challenge: app.jwt.sign({ typ: "admin-challenge", sub: "admin" }, { expiresIn: 300 }) };
      }
      return { step: "enroll", enrollToken: app.jwt.sign({ typ: "admin-enroll", sub: "admin" }, { expiresIn: 600 }) };
    },
  );

  /** Step 2 (already enrolled): authenticator code, or one recovery code. */
  app.post<{ Body: { code: string } }>(
    "/v1/admin/verify",
    {
      preHandler: needToken("admin-challenge"),
      ...loginLimit,
      schema: {
        body: { type: "object", required: ["code"], additionalProperties: false, properties: { code: { type: "string", maxLength: 32 } } },
      },
    },
    async (request, reply) => {
      noStore(reply);
      const row = getTwoFa();
      if (!row || row.enabled !== 1) return reply.code(409).send({ error: "not_enrolled" });
      const code = request.body.code.trim();
      const step = verifyTotp(row.secret, code, now(), row.last_step);
      if (step !== null) {
        db.prepare("UPDATE admin_2fa SET last_step = ? WHERE id = 1").run(step);
        return { ...sessionToken(), method: "totp" };
      }
      const hashes = JSON.parse(row.recovery) as string[];
      const hash = sha256(code.toLowerCase());
      const idx = hashes.indexOf(hash);
      if (idx >= 0) {
        hashes.splice(idx, 1);
        db.prepare("UPDATE admin_2fa SET recovery = ? WHERE id = 1").run(JSON.stringify(hashes));
        return { ...sessionToken(), method: "recovery", recoveryLeft: hashes.length };
      }
      recordFailure(request.ip);
      return reply.code(401).send({ error: "bad_code", message: "Wrong code." });
    },
  );

  /** First-time setup: a fresh secret (not active until confirmed). */
  app.get("/v1/admin/2fa/setup", { preHandler: needToken("admin-enroll"), ...loginLimit }, async (_request, reply) => {
    noStore(reply);
    if (isEnrolled()) return reply.code(409).send({ error: "already_enrolled" });
    const secret = newSecret();
    db.prepare(
      `INSERT INTO admin_2fa (id, secret, enabled, last_step, recovery, created_at) VALUES (1, ?, 0, 0, '[]', ?)
       ON CONFLICT(id) DO UPDATE SET secret = excluded.secret, enabled = 0, last_step = 0, recovery = '[]', created_at = excluded.created_at`,
    ).run(secret, now());
    return { secret, uri: otpauthUri(secret, account, issuer), issuer, account };
  });

  /** Confirms the first code, turns 2FA on for good, returns recovery codes (shown once) and a session. */
  app.post<{ Body: { code: string } }>(
    "/v1/admin/2fa/enable",
    {
      preHandler: needToken("admin-enroll"),
      ...loginLimit,
      schema: {
        body: { type: "object", required: ["code"], additionalProperties: false, properties: { code: { type: "string", maxLength: 16 } } },
      },
    },
    async (request, reply) => {
      noStore(reply);
      const row = getTwoFa();
      if (!row || row.enabled === 1) return reply.code(409).send({ error: "no_pending_setup" });
      const step = verifyTotp(row.secret, request.body.code, now(), 0);
      if (step === null) {
        recordFailure(request.ip);
        return reply.code(401).send({ error: "bad_code", message: "Wrong code." });
      }
      const recoveryCodes = newRecoveryCodes();
      db.prepare("UPDATE admin_2fa SET enabled = 1, last_step = ?, recovery = ? WHERE id = 1").run(
        step,
        JSON.stringify(recoveryCodes.map((c) => sha256(c))),
      );
      request.log.info("admin two-factor enabled");
      return { ...sessionToken(), recoveryCodes };
    },
  );

  const apiConfig = { config: { rateLimit: { max: 240, timeWindow: "1 minute" } } };
  const noStore = (reply: FastifyReply) => reply.header("cache-control", "no-store");

  /** Cheap key check used by the login screen. */
  registerRoomControl(app, { base: "/v1/admin", routeOptions: { preHandler: requireAdmin, ...apiConfig }, actor: () => "operator" });

  app.get("/v1/admin/ping", { preHandler: requireAdmin, ...apiConfig }, async (_request, reply) => {
    noStore(reply);
    return { ok: true, version: VERSION };
  });

  app.get<{ Querystring: { gameId?: string; developerId?: string } }>(
    "/v1/admin/overview",
    {
      preHandler: requireAdmin,
      ...apiConfig,
      schema: {
        querystring: {
          type: "object",
          properties: { gameId: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,64}$" }, developerId: { type: "string", maxLength: 64 } },
        },
      },
    },
    async (request, reply) => {
    noStore(reply);
    const t = now();
    // Optional ?gameId= narrows servers, players and counts to one game; ?developerId= (hosted) to all games of one developer.
    const gameId = request.query.gameId;
    const developerId = config.hostedMode && !gameId ? request.query.developerId : undefined;
    const cond = gameId ? "game_id = ?" : developerId ? "game_id IN (SELECT id FROM games WHERE developer_id = ?)" : "1 = 1";
    const only = gameId || developerId ? ` WHERE ${cond}` : "";
    const gp: string[] = gameId ? [gameId] : developerId ? [developerId] : [];
    const gameInfo = gameLookup();
    const rows = db
      .prepare(`SELECT * FROM servers${only} ORDER BY last_heartbeat DESC, name ASC LIMIT 1000`)
      .all(...gp) as unknown as ServerRow[];
    const filtered = config.hostedMode && (gameId !== undefined || developerId !== undefined);
    const sessions = [...app.relay.sessions.values()].filter((s) => {
      if (!filtered) return true;
      if (!s.gameId) return false;
      return gameId ? s.gameId === gameId : gameInfo(s.gameId)?.developerId === developerId;
    });

    const servers = rows.map((row) => {
      const target = parseConnectUrl(row.connect_url);
      const hostIsIp = target ? /^\d+\.\d+\.\d+\.\d+$/.test(target.host) : false;
      const relayClients = target
        ? sessions.filter((s) => s.port === target.port && (!hostIsIp || s.host === target.host)).length
        : 0;
      let metadata: Record<string, unknown> = {};
      try {
        metadata = JSON.parse(row.metadata) as Record<string, unknown>;
      } catch {
        /* keep empty */
      }
      return {
        id: row.id,
        name: row.name,
        gameId: row.game_id,
        gameName: gameInfo(row.game_id)?.name ?? null,
        developerId: gameInfo(row.game_id)?.developerId ?? null,
        developerEmail: gameInfo(row.game_id)?.developerEmail ?? null,
        region: row.region,
        map: row.map,
        mode: row.mode,
        version: row.version,
        connectUrl: row.connect_url,
        players: row.players,
        maxPlayers: row.max_players,
        state: row.state,
        metadata,
        createdAt: row.created_at,
        lastHeartbeat: row.last_heartbeat,
        alive: row.last_heartbeat >= t - config.serverTtl * 1000,
        relayClients,
      };
    });

    const nameFor = (host: string, port: number) =>
      servers.find((s) => {
        const target = parseConnectUrl(s.connectUrl);
        return target && target.port === port && target.host === host;
      })?.name ?? null;

    const count = (table: string, extra = "", ...params: number[]) =>
      (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${cond}${extra}`).get(...gp, ...params) as { n: number }).n;
    const recent = db
      .prepare(`SELECT id, display_name, created_at, last_seen_at FROM players${only} ORDER BY last_seen_at DESC LIMIT 25`)
      .all(...gp) as { id: string; display_name: string; created_at: number; last_seen_at: number }[];

    return {
      version: VERSION,
      now: t,
      uptime: process.uptime(),
      config: {
        serverTtl: config.serverTtl,
        relayEnabled: config.relayEnabled,
        relayMaxTotal: config.relayMaxTotal,
        relayMaxPerIp: config.relayMaxPerIp,
        itchLogin: config.itchClientId !== "",
        clientScoreSubmit: config.clientScoreSubmit,
        production: config.production,
        publicUrl: config.publicUrl,
      },
      servers,
      relay: {
        enabled: config.relayEnabled,
        connections: app.relay.connections,
        /** Sessions that match the current ?gameId= / ?developerId= filter (all of them without a filter). */
        shown: sessions.length,
        totals: app.relay.totals,
        sessions: sessions
          .sort((a, b) => a.since - b.since)
          .slice(0, 500)
          .map((s) => ({
            id: s.id,
            gameId: s.gameId,
            gameName: s.gameId ? (gameInfo(s.gameId)?.name ?? null) : null,
            developerEmail: s.gameId ? (gameInfo(s.gameId)?.developerEmail ?? null) : null,
            ip: s.ip,
            origin: s.origin,
            target: `${s.host}:${s.port}`,
            serverName: nameFor(s.host, s.port),
            since: s.since,
            datagramsUp: s.datagramsUp,
            datagramsDown: s.datagramsDown,
            bytesUp: s.bytesUp,
            bytesDown: s.bytesDown,
          })),
      },
      players: {
        total: count("players"),
        active5m: count("players", " AND last_seen_at >= ?", t - 5 * 60_000),
        active24h: count("players", " AND last_seen_at >= ?", t - 24 * 3600_000),
        recent: recent.map((p) => ({ id: p.id, name: p.display_name, createdAt: p.created_at, lastSeen: p.last_seen_at })),
      },
      counts: {
        scores: count("scores"),
        saves: count("saves"),
        achievements: count("achievement_defs"),
        unlocks: count("player_achievements"),
      },
      system: systemInfo(config.databasePath, sampler.container),
      hostedMode: config.hostedMode,
      gameId: gameId ?? null,
      developerId: developerId ?? null,
    };
  });

  /** game id -> {name, developer} for the rows of one response (hosted mode; undefined for unknown games). */
  function gameLookup() {
    const cache = new Map<string, { name: string; developerId: string | null; developerEmail: string | null } | undefined>();
    const stmt = db.prepare("SELECT g.name, g.developer_id, d.email FROM games g LEFT JOIN developers d ON d.id = g.developer_id WHERE g.id = ?");
    return (id: string) => {
      if (!cache.has(id)) {
        const r = stmt.get(id) as { name: string; developer_id: string | null; email: string | null } | undefined;
        cache.set(id, r ? { name: r.name, developerId: r.developer_id, developerEmail: r.email } : undefined);
      }
      return cache.get(id);
    };
  }

  /** Players across games (paged, sortable); ?gameId= or ?developerId= narrow it. Works in both modes. */
  const PLAYERS_PAGE: PageSpec = {
    sorts: {
      name: "p.display_name COLLATE NOCASE", game: "COALESCE(g.name, p.game_id) COLLATE NOCASE", developer: "COALESCE(d.email, '') COLLATE NOCASE",
      createdAt: "p.created_at", lastSeen: "p.last_seen_at",
    },
    defaultSort: "lastSeen", defaultDir: "desc", defaultLimit: 25, maxLimit: 200, tieBreak: "p.id",
  };
  app.get<{ Querystring: PageQuery & { gameId?: string; developerId?: string; search?: string } }>(
    "/v1/admin/players",
    {
      preHandler: requireAdmin,
      ...apiConfig,
      schema: {
        querystring: {
          type: "object",
          properties: {
            ...pagingProps(PLAYERS_PAGE),
            gameId: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,64}$" },
            developerId: { type: "string", maxLength: 64 },
            search: { type: "string", maxLength: 64 },
          },
        },
      },
    },
    async (request, reply) => {
      noStore(reply);
      const where: string[] = [];
      const p: string[] = [];
      if (request.query.gameId) { where.push("p.game_id = ?"); p.push(request.query.gameId); }
      else if (request.query.developerId && config.hostedMode) { where.push("g.developer_id = ?"); p.push(request.query.developerId); }
      const search = request.query.search?.trim();
      if (search) { where.push("(p.display_name LIKE ? ESCAPE '\\' OR p.id LIKE ? ESCAPE '\\')"); p.push(likePattern(search), likePattern(search)); }
      const clause = where.length ? ` WHERE ${where.join(" AND ")}` : "";
      const join = "FROM players p LEFT JOIN games g ON g.id = p.game_id LEFT JOIN developers d ON d.id = g.developer_id";
      const page = resolvePage(PLAYERS_PAGE, request.query);
      const total = (db.prepare(`SELECT COUNT(*) AS n ${join}${clause}`).get(...p) as { n: number }).n;
      const rows = db
        .prepare(`SELECT p.id, p.display_name, p.game_id, p.created_at, p.last_seen_at, p.banned_at, g.name AS game_name, d.id AS developer_id, d.email AS developer_email ${join}${clause}${page.orderSql}`)
        .all(...p, ...page.params) as unknown as {
          id: string; display_name: string; game_id: string; created_at: number; last_seen_at: number; banned_at: number | null;
          game_name: string | null; developer_id: string | null; developer_email: string | null;
        }[];
      return {
        now: now(), total, limit: page.limit, offset: page.offset, sort: page.sort, dir: page.dir,
        items: rows.map((r) => ({
          id: r.id, name: r.display_name, gameId: r.game_id, gameName: r.game_name, developerId: r.developer_id, developerEmail: r.developer_email,
          createdAt: r.created_at, lastSeen: r.last_seen_at, banned: r.banned_at !== null,
        })),
      };
    },
  );

  /** Metric samples newer than ?since=<ms epoch> (omit for the last hour). One sample every 10 s. */
  app.get<{ Querystring: { since?: number } }>(
    "/v1/admin/metrics",
    {
      preHandler: requireAdmin,
      ...apiConfig,
      schema: { querystring: { type: "object", properties: { since: { type: "integer", minimum: 0 } } } },
    },
    async (request, reply) => {
      noStore(reply);
      const since = request.query.since;
      return { intervalSeconds: 10, samples: since ? sampler.since(since) : sampler.history() };
    },
  );

  /** Remove a server from the list and disconnect browser clients relayed to it. */
  app.delete<{ Params: { id: string } }>(
    "/v1/admin/servers/:id",
    {
      preHandler: requireAdmin,
      ...apiConfig,
      schema: { params: { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } } },
    },
    async (request, reply) => {
      const row = db.prepare("SELECT connect_url, name FROM servers WHERE id = ?").get(request.params.id) as
        | { connect_url: string; name: string }
        | undefined;
      if (!row) return reply.code(404).send({ error: "not_found" });
      db.prepare("DELETE FROM servers WHERE id = ?").run(request.params.id);
      const target = parseConnectUrl(row.connect_url);
      let closed = 0;
      if (target) {
        for (const session of [...app.relay.sessions.values()]) {
          if (session.port === target.port && (session.host === target.host || !/^\d+\.\d+\.\d+\.\d+$/.test(target.host))) {
            session.close("server removed by admin");
            closed++;
          }
        }
      }
      request.log.info({ serverId: request.params.id, name: row.name, relayClosed: closed }, "server removed by admin");
      return reply.code(200).send({ ok: true, relayClosed: closed });
    },
  );

  /** Disconnect one relay client. */
  app.delete<{ Params: { id: string } }>(
    "/v1/admin/relay/:id",
    {
      preHandler: requireAdmin,
      ...apiConfig,
      schema: { params: { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } } },
    },
    async (request, reply) => {
      const session = app.relay.sessions.get(request.params.id);
      if (!session) return reply.code(404).send({ error: "not_found" });
      session.close("closed by admin");
      return { ok: true };
    },
  );

  if (config.hostedMode) registerHostedAdmin(app, { requireAdmin, apiConfig, noStore });
}
