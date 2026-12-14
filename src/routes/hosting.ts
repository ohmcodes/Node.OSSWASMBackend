import { randomUUID } from "node:crypto";
import { appendFile, mkdir, open, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteShorthandOptions } from "fastify";
import { audit } from "../audit.js";
import { now } from "../db.js";
import { GAME_ID_PATTERN } from "../game.js";
import { automaticLaunchArgs, launchArgsProblem, MAX_LAUNCH_ARGS } from "../runner/launch-args.js";
import { buildFile, liveRunners, type Platform, runnerCanServe } from "../rooms.js";
import type { GameRef } from "./game-manager.js";

/**
 * Developer side of managed servers (hosted mode): choose own or managed servers, upload the server build and see the
 * running rooms. Uploads are chunked because proxies in front of the backend limit the size of one request (Cloudflare:
 * 100 MB). An uploaded build is a program the runner executes, so uploading needs the operator's permission per game.
 */

export const CHUNK_BYTES = 50 * 1024 * 1024;
const KEEP_BUILDS = 2; // per platform: the current one and one to fall back to

interface BuildRow {
  id: string;
  game_id: string;
  platform: Platform;
  size: number;
  status: "uploading" | "ready";
  created_at: number;
  launch_args: string | null;
}

interface Scope {
  base: string;
  routeOptions: RouteShorthandOptions;
  resolve: (request: FastifyRequest) => GameRef | undefined;
  actor: (request: FastifyRequest) => string;
}

export function registerHosting(app: FastifyInstance, scope: Scope): void {
  const { db, config } = app;
  const { base, routeOptions, resolve, actor } = scope;
  const idParam = { type: "string", pattern: GAME_ID_PATTERN.source } as const;
  const gameParams = { type: "object", required: ["id"], properties: { id: idParam } } as const;
  const buildParams = { type: "object", required: ["id", "buildId"], properties: { id: idParam, buildId: { type: "string", format: "uuid" } } } as const;

  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "not_found", message: "No such game." });
  const settings = (gameId: string) =>
    db.prepare("SELECT server_mode, managed_allowed, idle_seconds, launch_args FROM games WHERE id = ?").get(gameId) as {
      server_mode: string;
      managed_allowed: number;
      idle_seconds: number | null;
      launch_args: string | null;
    };
  const allowed = (gameId: string) => settings(gameId).managed_allowed === 1;
  const notAllowed = (reply: FastifyReply) =>
    reply.code(403).send({ error: "managed_not_allowed", message: "The operator has not enabled managed servers for this game." });
  const getBuild = (gameId: string, buildId: string) =>
    db.prepare("SELECT * FROM server_builds WHERE id = ? AND game_id = ?").get(buildId, gameId) as unknown as BuildRow | undefined;
  const argsSchema = { type: ["string", "null"], maxLength: MAX_LAUNCH_ARGS } as const;
  const badArgs = (reply: FastifyReply, message: string) => reply.code(400).send({ error: "bad_launch_args", message });
  const sizeOf = (file: string) => stat(file).then((s) => s.size, () => 0);
  const removeBuild = async (build: BuildRow) => {
    db.prepare("DELETE FROM server_builds WHERE id = ?").run(build.id);
    await rm(buildFile(config, build.game_id, build.id), { force: true });
  };

  // Raw chunk bodies; the parser lives only in the plugin scope these routes are registered in.
  if (!app.hasContentTypeParser("application/octet-stream")) {
    app.addContentTypeParser("application/octet-stream", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
  }

  app.get(`${base}/hosting`, { ...routeOptions, schema: { params: gameParams } }, async (request, reply) => {
    const game = resolve(request);
    if (!game) return notFound(reply);
    const row = settings(game.id);
    const builds = db.prepare("SELECT * FROM server_builds WHERE game_id = ? ORDER BY created_at DESC, rowid DESC").all(game.id) as unknown as BuildRow[];
    const rooms = db
      .prepare(
        `SELECT r.id, r.code, r.status, r.error, r.created_at AS createdAt, s.players, s.max_players AS maxPlayers
         FROM rooms r LEFT JOIN servers s ON s.room_id = r.id WHERE r.game_id = ? AND r.status != 'stopped' ORDER BY r.created_at DESC LIMIT 100`,
      )
      .all(game.id);
    return {
      serverMode: row.server_mode,
      managedAllowed: row.managed_allowed === 1,
      managedAvailable: !!config.runnerKey,
      runnerOnline: liveRunners(app).some((r) => runnerCanServe(db, r, game.id)),
      // The build's platform must be the runner machine's operating system.
      runnerPlatforms: [...new Set(liveRunners(app).map((r) => r.platform))],
      idleSeconds: row.idle_seconds,
      defaultIdleSeconds: config.roomIdleSeconds,
      launchArgs: row.launch_args,
      backendLaunchArgs: config.roomLaunchArgs,
      automaticArgs: automaticLaunchArgs(game.id),
      chunkBytes: CHUNK_BYTES,
      maxBuildBytes: config.maxBuildBytes,
      builds: builds.map((b) => ({ id: b.id, platform: b.platform, size: b.size, status: b.status, createdAt: b.created_at, launchArgs: b.launch_args })),
      rooms,
    };
  });

  app.put<{ Body: { serverMode?: "own" | "managed"; idleSeconds?: number | null; launchArgs?: string | null } }>(
    `${base}/hosting`,
    {
      ...routeOptions,
      schema: {
        params: gameParams,
        body: {
          type: "object",
          minProperties: 1,
          additionalProperties: false,
          properties: {
            serverMode: { type: "string", enum: ["own", "managed"] },
            idleSeconds: { type: ["integer", "null"], minimum: 10, maximum: 86400 },
            launchArgs: argsSchema,
          },
        },
      },
    },
    async (request, reply) => {
      const game = resolve(request);
      if (!game) return notFound(reply);
      const { serverMode, idleSeconds, launchArgs } = request.body;
      const problem = launchArgs ? launchArgsProblem(launchArgs) : "";
      if (problem) return badArgs(reply, problem);
      if (serverMode === "managed" && !allowed(game.id)) return notAllowed(reply);
      if (serverMode) {
        db.prepare("UPDATE games SET server_mode = ? WHERE id = ?").run(serverMode, game.id);
        audit(db, actor(request), "game.server_mode", game.id, { serverMode });
      }
      if (idleSeconds !== undefined) {
        db.prepare("UPDATE games SET idle_seconds = ? WHERE id = ?").run(idleSeconds, game.id);
        audit(db, actor(request), "game.idle_seconds", game.id, { idleSeconds });
      }
      if (launchArgs !== undefined) {
        db.prepare("UPDATE games SET launch_args = ? WHERE id = ?").run(launchArgs?.trim() || null, game.id);
        audit(db, actor(request), "game.launch_args", game.id, {});
      }
      const row = settings(game.id);
      return { serverMode: row.server_mode, idleSeconds: row.idle_seconds, launchArgs: row.launch_args };
    },
  );

  app.post<{ Body: { platform: Platform; size: number; launchArgs?: string | null } }>(
    `${base}/builds`,
    {
      ...routeOptions,
      schema: {
        params: gameParams,
        body: {
          type: "object",
          required: ["platform", "size"],
          additionalProperties: false,
          properties: { platform: { type: "string", enum: ["windows", "linux"] }, size: { type: "integer", minimum: 1 }, launchArgs: argsSchema },
        },
      },
    },
    async (request, reply) => {
      const game = resolve(request);
      if (!game) return notFound(reply);
      if (!allowed(game.id)) return notAllowed(reply);
      const { platform, size } = request.body;
      const args = request.body.launchArgs?.trim() || null;
      const problem = args ? launchArgsProblem(args) : "";
      if (problem) return badArgs(reply, problem);
      if (size > config.maxBuildBytes) return reply.code(413).send({ error: "too_large", message: "The build is larger than this backend accepts." });
      // One upload at a time per game: starting again drops the unfinished one.
      for (const old of db.prepare("SELECT * FROM server_builds WHERE game_id = ? AND status = 'uploading'").all(game.id) as unknown as BuildRow[]) {
        await removeBuild(old);
      }
      const id = randomUUID();
      await mkdir(dirname(buildFile(config, game.id, id)), { recursive: true });
      db.prepare("INSERT INTO server_builds (id, game_id, platform, size, launch_args, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, game.id, platform, size, args, now());
      return reply.code(201).send({ buildId: id, chunkBytes: CHUNK_BYTES });
    },
  );

  app.put<{ Params: { id: string; buildId: string }; Querystring: { offset: number }; Body: Buffer }>(
    `${base}/builds/:buildId/data`,
    {
      ...routeOptions,
      bodyLimit: CHUNK_BYTES,
      schema: {
        params: buildParams,
        querystring: { type: "object", required: ["offset"], properties: { offset: { type: "integer", minimum: 0 } } },
      },
    },
    async (request, reply) => {
      const game = resolve(request);
      const build = game ? getBuild(game.id, request.params.buildId) : undefined;
      if (!game || !build || build.status !== "uploading") return reply.code(404).send({ error: "not_found", message: "No such upload." });
      if (!allowed(game.id)) return notAllowed(reply);
      const chunk = request.body;
      if (!Buffer.isBuffer(chunk) || chunk.length === 0) return reply.code(400).send({ error: "empty_chunk", message: "Send the bytes as application/octet-stream." });
      const file = buildFile(config, game.id, build.id);
      const received = await sizeOf(file);
      if (request.query.offset !== received) return reply.code(409).send({ error: "wrong_offset", message: "Continue from the bytes already received.", received });
      if (received + chunk.length > build.size) return reply.code(400).send({ error: "too_long", message: "More bytes than announced." });
      await appendFile(file, chunk);
      return { received: received + chunk.length };
    },
  );

  app.post<{ Params: { id: string; buildId: string } }>(
    `${base}/builds/:buildId/complete`,
    { ...routeOptions, schema: { params: buildParams } },
    async (request, reply) => {
      const game = resolve(request);
      const build = game ? getBuild(game.id, request.params.buildId) : undefined;
      if (!game || !build || build.status !== "uploading") return reply.code(404).send({ error: "not_found", message: "No such upload." });
      const file = buildFile(config, game.id, build.id);
      if ((await sizeOf(file)) !== build.size) return reply.code(409).send({ error: "incomplete", message: "The upload is not complete." });
      const handle = await open(file, "r");
      const magic = Buffer.alloc(2);
      await handle.read(magic, 0, 2, 0).finally(() => handle.close());
      const gzip = magic[0] === 0x1f && magic[1] === 0x8b;
      const zip = magic[0] === 0x50 && magic[1] === 0x4b;
      if (!gzip && !zip) {
        await removeBuild(build);
        return reply.code(400).send({ error: "not_archive", message: "The file is not a .zip or .tar.gz archive." });
      }
      db.prepare("UPDATE server_builds SET status = 'ready', created_at = ? WHERE id = ?").run(now(), build.id);
      const ready = db
        .prepare("SELECT * FROM server_builds WHERE game_id = ? AND platform = ? AND status = 'ready' ORDER BY created_at DESC, rowid DESC")
        .all(game.id, build.platform) as unknown as BuildRow[];
      for (const old of ready.slice(KEEP_BUILDS)) await removeBuild(old);
      audit(db, actor(request), "build.upload", game.id, { buildId: build.id, platform: build.platform, size: build.size });
      return { id: build.id, status: "ready" };
    },
  );

  app.patch<{ Params: { id: string; buildId: string }; Body: { launchArgs: string | null } }>(
    `${base}/builds/:buildId`,
    {
      ...routeOptions,
      schema: {
        params: buildParams,
        body: { type: "object", required: ["launchArgs"], additionalProperties: false, properties: { launchArgs: argsSchema } },
      },
    },
    async (request, reply) => {
      const game = resolve(request);
      const build = game ? getBuild(game.id, request.params.buildId) : undefined;
      if (!game || !build) return reply.code(404).send({ error: "not_found", message: "No such build." });
      if (!allowed(game.id)) return notAllowed(reply);
      const args = request.body.launchArgs?.trim() || null;
      const problem = args ? launchArgsProblem(args) : "";
      if (problem) return badArgs(reply, problem);
      db.prepare("UPDATE server_builds SET launch_args = ? WHERE id = ?").run(args, build.id);
      audit(db, actor(request), "build.launch_args", game.id, { buildId: build.id });
      return { id: build.id, launchArgs: args };
    },
  );

  app.delete<{ Params: { id: string; buildId: string } }>(
    `${base}/builds/:buildId`,
    { ...routeOptions, schema: { params: buildParams } },
    async (request, reply) => {
      const game = resolve(request);
      const build = game ? getBuild(game.id, request.params.buildId) : undefined;
      if (!game || !build) return reply.code(404).send({ error: "not_found", message: "No such build." });
      await removeBuild(build);
      audit(db, actor(request), "build.delete", game.id, { buildId: build.id });
      return { ok: true };
    },
  );
}
