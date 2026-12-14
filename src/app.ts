import cors from "@fastify/cors";
import jwt from "@fastify/jwt";
import rateLimit from "@fastify/rate-limit";
import { STATUS_CODES } from "node:http";
import Fastify, { type FastifyServerOptions } from "fastify";
import type { Config } from "./config.js";
import { originMatcher } from "./cors.js";
import { type Db, openDb } from "./db.js";
import { registerGameScope } from "./game.js";
import achievementRoutes from "./routes/achievements.js";
import authRoutes from "./routes/auth.js";
import developerRoutes from "./routes/developers.js";
import adminRoutes from "./routes/admin.js";
import portalRoutes from "./routes/portal.js";
import relayPlugin, { createRelayState } from "./relay.js";
import itchRoutes from "./routes/itch.js";
import leaderboardPageRoutes from "./routes/leaderboard-page.js";
import leaderboardRoutes from "./routes/leaderboards.js";
import saveRoutes from "./routes/saves.js";
import roomRoutes from "./routes/rooms.js";
import { RoomLogs } from "./room-logs.js";
import serverRoutes from "./routes/servers.js";
import siteRoutes from "./routes/site.js";

declare module "fastify" {
  interface FastifyInstance {
    db: Db;
    config: Config;
    httpStats: { requests: number };
  }
}

export const VERSION = "0.1.0";

export async function buildApp(config: Config, options: FastifyServerOptions = {}) {
  const app = Fastify({ trustProxy: config.trustProxy, ...options });
  const db = openDb(config.databasePath, { seedDefaultGame: !config.hostedMode });
  app.decorate("db", db);
  app.decorate("config", config);
  app.decorate("relay", createRelayState());
  app.decorate("runners", new Map());
  app.decorate("roomLogs", new RoomLogs());
  app.addHook("onClose", async () => db.close());
  app.decorate("httpStats", { requests: 0 });
  app.addHook("onResponse", async () => {
    app.httpStats.requests++;
  });

  // Game clients (UE engine HTTP, browser fetch) often send a Content-Type on body-less POST/DELETE, or a type
  // Fastify doesn't know. Accept an empty JSON body, and ignore bodies of unknown types (schemas still validate).
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_request, body, done) => {
    const text = (body as string).trim();
    if (!text) return done(null, undefined);
    try {
      done(null, JSON.parse(text));
    } catch {
      done(Object.assign(new Error("Body is not valid JSON"), { statusCode: 400 }), undefined);
    }
  });
  app.addContentTypeParser("*", { parseAs: "string" }, (_request, _body, done) => done(null, undefined));

  const allowOrigin = originMatcher(config.allowedOrigins);
  await app.register(cors, {
    origin: (origin, cb) => cb(null, !origin || allowOrigin(origin)),
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Server-Key", "X-Server-Token", "X-Server-Id", "X-Game-Id", "X-Build-Key", "X-Install-Id"],
    maxAge: 600,
  });
  await app.register(rateLimit, { max: config.rateLimitPerMinute, timeWindow: "1 minute" });
  await app.register(jwt, { secret: config.jwtSecret });
  registerGameScope(app);

  if (config.hostedMode) {
    // Hosted: never show internals of an unexpected failure to a caller; the details go to the log only.
    app.setErrorHandler((error: { statusCode?: number; code?: string; message: string }, request, reply) => {
      const status = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
      if (status >= 500) {
        request.log.error({ err: error }, "request failed");
        return reply.code(500).send({ error: "internal_error", message: "Something went wrong." });
      }
      return reply.code(status).send({ statusCode: status, code: error.code, error: STATUS_CODES[status], message: error.message });
    });
  }

  await app.register(relayPlugin);
  app.get("/health", async () => ({
    ok: true,
    version: VERSION,
    relay: { enabled: config.relayEnabled, connections: app.relay.connections },
  }));

  if (config.hostedMode) await app.register(developerRoutes);
  await app.register(authRoutes);
  await app.register(itchRoutes);
  await app.register(serverRoutes);
  await app.register(roomRoutes);
  await app.register(adminRoutes);
  await app.register(portalRoutes);
  await app.register(leaderboardRoutes);
  await app.register(leaderboardPageRoutes);
  await app.register(achievementRoutes);
  await app.register(saveRoutes);
  if (config.landingEnabled) await app.register(siteRoutes); // registered last: the website never shadows an API route

  return app;
}
