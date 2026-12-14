import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { type Config, loadConfig } from "../src/config.js";
import { openDb } from "../src/db.js";
import { loggerOptions } from "../src/logging.js";
import { STEP_SECONDS, hotp } from "../src/totp.js";

const ADMIN_KEY = "test-admin-setup-key";
const PASSWORD = "correct horse battery";

function hostedConfig(overrides: Partial<Config> = {}): Config {
  return loadConfig(
    { JWT_SECRET: "test-secret", ADMIN_KEY, HOSTED_MODE: "true", SERVER_KEYS: "env-key-must-be-ignored", NODE_ENV: "test" },
    { databasePath: ":memory:", serverTtl: 30, devSignupPerHour: 100, ...overrides },
  );
}

let app: FastifyInstance;
let adminToken: string | undefined;

interface Opts {
  game?: string;
  token?: string;
  headers?: Record<string, string>;
  payload?: unknown;
}
type Res = { status: number; body: any; raw: string; headers: Record<string, unknown> };

async function call(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, o: Opts = {}): Promise<Res> {
  const headers: Record<string, string> = { ...o.headers };
  if (o.game) headers["x-game-id"] = o.game;
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  const res = await app.inject({ method, url, headers, payload: o.payload as object | undefined });
  return { status: res.statusCode, body: res.body ? safeJson(res.body) : undefined, raw: res.body, headers: res.headers };
}
function safeJson(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function admin(): Promise<string> {
  if (adminToken) return adminToken;
  const login = await call("POST", "/v1/admin/login", { payload: { key: ADMIN_KEY } });
  const enroll = login.body.enrollToken as string;
  const setup = await call("GET", "/v1/admin/2fa/setup", { token: enroll });
  const code = hotp(setup.body.secret, Math.floor(Date.now() / 1000 / STEP_SECONDS));
  const enable = await call("POST", "/v1/admin/2fa/enable", { token: enroll, payload: { code } });
  adminToken = enable.body.token as string;
  return adminToken;
}

/** Signup -> operator approves -> login. Returns the developer id and token. */
async function developer(email: string) {
  const signup = await call("POST", "/v1/dev/signup", { payload: { email, password: PASSWORD } });
  expect(signup.status).toBe(201);
  const id = signup.body.id as string;
  const approve = await call("POST", `/v1/admin/developers/${id}/approve`, { token: await admin(), payload: {} });
  expect(approve.status).toBe(200);
  const login = await call("POST", "/v1/dev/login", { payload: { email, password: PASSWORD } });
  expect(login.status).toBe(200);
  return { id, token: login.body.token as string };
}

async function newGame(token: string, name = "My Game") {
  const res = await call("POST", "/v1/dev/games", { token, payload: { name } });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function newKey(token: string, gameId: string, kind: "server" | "dev" | "build", name = "key") {
  const res = await call("POST", `/v1/dev/games/${gameId}/keys`, { token, payload: { kind, name } });
  expect(res.status).toBe(201);
  return res.body as { id: string; key: string; prefix: string };
}

async function guest(game: string, deviceId = "device-0123456789abcdef") {
  const res = await call("POST", "/v1/auth/guest", { game, payload: { deviceId } });
  expect(res.status).toBe(200);
  return res.body as { token: string; expiresIn: number; player: { id: string }; install: { id: string; secret: string } };
}

async function registerServer(game: string, key: string, name = "S1") {
  return call("POST", "/v1/servers/register", {
    game,
    headers: { "x-server-key": key },
    payload: { name, version: "1.0", connectUrl: "ws://localhost:7777", maxPlayers: 4 },
  });
}

/** A developer with one game, a server key and a dev key. */
async function setup(email = "dev@example.com") {
  const dev = await developer(email);
  const game = await newGame(dev.token);
  return { ...dev, game, serverKey: (await newKey(dev.token, game, "server")).key, devKey: (await newKey(dev.token, game, "dev")).key };
}

async function restart(config: Config) {
  await app.close();
  adminToken = undefined;
  app = await buildApp(config);
}

beforeEach(async () => {
  adminToken = undefined;
  app = await buildApp(hostedConfig());
});
afterEach(async () => {
  await app.close();
});

describe("developer accounts", () => {
  it("signup is pending, cannot log in, gets no token and cannot create anything", async () => {
    const signup = await call("POST", "/v1/dev/signup", { payload: { email: "New@Example.com", password: PASSWORD } });
    expect(signup.status).toBe(201);
    expect(signup.body.status).toBe("pending");
    const login = await call("POST", "/v1/dev/login", { payload: { email: "new@example.com", password: PASSWORD } });
    expect(login.status).toBe(403);
    expect(login.body.error).toBe("pending_approval");
    expect(login.body.token).toBeUndefined();
    expect((await call("POST", "/v1/dev/games", { payload: { name: "x" } })).status).toBe(401);
  });

  it("validates signup and login", async () => {
    expect((await call("POST", "/v1/dev/signup", { payload: { email: "a@example.com", password: "short" } })).status).toBe(400);
    expect((await call("POST", "/v1/dev/signup", { payload: { email: "not-an-email", password: PASSWORD } })).status).toBe(400);
    await call("POST", "/v1/dev/signup", { payload: { email: "a@example.com", password: PASSWORD } });
    expect((await call("POST", "/v1/dev/signup", { payload: { email: "A@EXAMPLE.com", password: PASSWORD } })).body.error).toBe("email_taken");
    expect((await call("POST", "/v1/dev/login", { payload: { email: "a@example.com", password: "wrong password!" } })).status).toBe(401);
    expect((await call("POST", "/v1/dev/login", { payload: { email: "nobody@example.com", password: PASSWORD } })).status).toBe(401);
  });

  it("stores only a salted scrypt hash", async () => {
    await call("POST", "/v1/dev/signup", { payload: { email: "a@example.com", password: PASSWORD } });
    const row = app.db.prepare("SELECT password_hash FROM developers").get() as { password_hash: string };
    expect(row.password_hash.startsWith("scrypt$")).toBe(true);
    expect(row.password_hash).not.toContain(PASSWORD);
  });

  it("rate limits signups per IP", async () => {
    await restart(hostedConfig({ devSignupPerHour: 2 }));
    const attempt = (n: number) => call("POST", "/v1/dev/signup", { payload: { email: `u${n}@example.com`, password: PASSWORD } });
    expect((await attempt(1)).status).toBe(201);
    expect((await attempt(2)).status).toBe(201);
    expect((await attempt(3)).status).toBe(429);
  });

  it("rejected developers cannot sign in; dev, player and admin tokens are separate", async () => {
    const a = await call("POST", "/v1/dev/signup", { payload: { email: "a@example.com", password: PASSWORD } });
    await call("POST", `/v1/admin/developers/${a.body.id}/reject`, { token: await admin(), payload: { note: "spam" } });
    expect((await call("POST", "/v1/dev/login", { payload: { email: "a@example.com", password: PASSWORD } })).body.error).toBe("rejected");
    const b = await developer("b@example.com");
    expect((await call("GET", "/v1/admin/ping", { token: b.token })).status).toBe(401); // dev token is not an admin token
    const c = await setup("c@example.com");
    const p = await guest(c.game);
    expect((await call("GET", "/v1/dev/me", { token: p.token })).status).toBe(401); // player token is not a dev token
    expect((await call("GET", "/v1/dev/me", { token: b.token })).body.email).toBe("b@example.com");
  });

  it("limits games per developer", async () => {
    await restart(hostedConfig({ devMaxGames: 2 }));
    const dev = await developer("a@example.com");
    await newGame(dev.token);
    await newGame(dev.token);
    expect((await call("POST", "/v1/dev/games", { token: dev.token, payload: { name: "third" } })).status).toBe(429);
  });

  it("a developer cannot see or change another developer's game", async () => {
    const a = await setup("a@example.com");
    const b = await developer("b@example.com");
    expect((await call("GET", `/v1/dev/games/${a.game}`, { token: b.token })).status).toBe(404);
    expect((await call("GET", `/v1/dev/games/${a.game}/keys`, { token: b.token })).status).toBe(404);
    expect((await call("POST", `/v1/dev/games/${a.game}/keys`, { token: b.token, payload: { kind: "server", name: "x" } })).status).toBe(404);
    expect((await call("DELETE", `/v1/dev/games/${a.game}`, { token: b.token, payload: { confirm: a.game } })).status).toBe(404);
    expect((await call("GET", "/v1/dev/games", { token: b.token })).body.games).toHaveLength(0);
  });
});

describe("game id header", () => {
  it("is required and must name an active game of an approved developer", async () => {
    const s = await setup();
    expect((await call("GET", "/v1/servers")).body.error).toBe("game_id_required");
    expect((await call("GET", "/v1/servers", { game: "g_doesnotexist" })).body.error).toBe("unknown_game");
    expect((await call("GET", "/v1/servers", { game: "bad id!" })).status).toBe(400);
    expect((await call("GET", "/v1/servers", { game: s.game })).status).toBe(200);
    // no game header needed for the developer portal, the admin API, health
    expect((await call("GET", "/v1/dev/me", { token: s.token })).status).toBe(200);
    expect((await call("GET", "/health")).status).toBe(200);
  });

  it("the built-in default game is not available in hosted mode", async () => {
    expect((await call("GET", "/v1/servers", { game: "default" })).status).toBe(400);
  });
});

describe("hosted flow", () => {
  it("developer creates game and keys, server registers with its key, players see only their game's servers", async () => {
    const dev = await developer("a@example.com");
    const gameA = await newGame(dev.token, "A");
    const gameB = await newGame(dev.token, "B");
    expect(gameA).toMatch(/^g_[A-Za-z0-9_-]{12}$/);
    const keyA = await newKey(dev.token, gameA, "server");
    expect(keyA.key).toMatch(/^oss_srv_[A-Za-z0-9_-]{43}$/);
    const keyB = await newKey(dev.token, gameB, "server");

    expect((await registerServer(gameA, keyA.key, "A-server")).status).toBe(201);
    expect((await registerServer(gameB, keyB.key, "B-server")).status).toBe(201);
    const listA = (await call("GET", "/v1/servers", { game: gameA })).body.servers as { name: string }[];
    const listB = (await call("GET", "/v1/servers", { game: gameB })).body.servers as { name: string }[];
    expect(listA.map((s) => s.name)).toEqual(["A-server"]);
    expect(listB.map((s) => s.name)).toEqual(["B-server"]);
    const row = app.db.prepare("SELECT game_id, key_id FROM servers WHERE name = 'A-server'").get() as { game_id: string; key_id: string };
    expect({ ...row }).toEqual({ game_id: gameA, key_id: keyA.id });
  });

  it("ignores SERVER_KEYS from the environment and rejects dev keys for registering", async () => {
    const s = await setup();
    expect((await registerServer(s.game, "env-key-must-be-ignored")).status).toBe(401);
    expect((await registerServer(s.game, s.devKey)).status).toBe(401);
    expect((await registerServer(s.game, "")).status).toBe(401);
    expect((await registerServer(s.game, s.serverKey)).status).toBe(201);
  });

  it("issues short player tokens (1 h) with an install credential and refreshes them", async () => {
    const s = await setup();
    const p = await guest(s.game);
    expect(p.expiresIn).toBe(3600);
    expect(p.install.secret).toMatch(/^oss_ins_/);
    expect((await call("GET", "/v1/me", { game: s.game, token: p.token })).status).toBe(200);
    const refreshed = await call("POST", "/v1/auth/refresh", { game: s.game, payload: { installId: p.install.id, secret: p.install.secret } });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.player.id).toBe(p.player.id);
    expect((await call("GET", "/v1/me", { game: s.game, token: refreshed.body.token })).status).toBe(200);
    // wrong secret, wrong game
    expect((await call("POST", "/v1/auth/refresh", { game: s.game, payload: { installId: p.install.id, secret: "oss_ins_nope" } })).status).toBe(401);
    const other = await newGame(s.token, "other");
    expect((await call("POST", "/v1/auth/refresh", { game: other, payload: { installId: p.install.id, secret: p.install.secret } })).status).toBe(401);
  });

  it("a new login rotates the install secret; revoking an install blocks refresh and login", async () => {
    const s = await setup();
    const first = await guest(s.game);
    const second = await guest(s.game); // same device
    expect(second.install.id).toBe(first.install.id);
    expect(second.install.secret).not.toBe(first.install.secret);
    expect((await call("POST", "/v1/auth/refresh", { game: s.game, payload: { installId: first.install.id, secret: first.install.secret } })).status).toBe(401);
    expect((await call("POST", "/v1/auth/refresh", { game: s.game, payload: { installId: second.install.id, secret: second.install.secret } })).status).toBe(200);

    const revoke = await call("DELETE", `/v1/dev/games/${s.game}/installs/${second.install.id}`, { token: s.token });
    expect(revoke.status).toBe(200);
    expect((await call("POST", "/v1/auth/refresh", { game: s.game, payload: { installId: second.install.id, secret: second.install.secret } })).status).toBe(401);
    expect((await call("POST", "/v1/auth/guest", { game: s.game, payload: { deviceId: "device-0123456789abcdef" } })).status).toBe(403);
  });

  it("the same device id is a different player in each game", async () => {
    const s = await setup();
    const other = await newGame(s.token, "other");
    const a = await guest(s.game);
    const b = await guest(other);
    expect(a.player.id).not.toBe(b.player.id);
  });
});

describe("cross-game isolation", () => {
  async function twoGames() {
    const a = await setup("a@example.com");
    const b = await setup("b@example.com");
    return { a, b };
  }

  it("a player token of game A is rejected in game B", async () => {
    const { a, b } = await twoGames();
    const p = await guest(a.game);
    expect((await call("GET", "/v1/me", { game: a.game, token: p.token })).status).toBe(200);
    expect((await call("GET", "/v1/me", { game: b.game, token: p.token })).status).toBe(401);
    expect((await call("GET", "/v1/saves", { game: b.game, token: p.token })).status).toBe(401);
    expect((await call("PUT", "/v1/saves/slot1", { game: b.game, token: p.token, payload: { data: "x" } })).status).toBe(401);
    expect((await call("POST", "/v1/leaderboards/top/scores", { game: b.game, token: p.token, payload: { score: 5 } })).status).toBe(401);
  });

  it("scores, saves and players of one game are invisible to the other", async () => {
    const { a, b } = await twoGames();
    const pa = await guest(a.game);
    const pb = await guest(b.game);
    expect((await call("POST", "/v1/leaderboards/top/scores", { game: a.game, token: pa.token, payload: { score: 99 } })).status).toBe(200);
    expect((await call("PUT", "/v1/saves/slot1", { game: a.game, token: pa.token, payload: { data: "secret-save" } })).status).toBe(200);

    expect((await call("GET", "/v1/leaderboards/top", { game: b.game })).body.entries).toHaveLength(0);
    expect((await call("GET", `/v1/leaderboards/top/players/${pa.player.id}`, { game: b.game })).status).toBe(404);
    expect((await call("GET", "/v1/saves/slot1", { game: b.game, token: pb.token })).status).toBe(404);
    expect((await call("GET", "/v1/saves", { game: b.game, token: pb.token })).body.slots).toHaveLength(0);

    // game B's server cannot submit a score for a player of game A
    const sb = await registerServer(b.game, b.serverKey);
    const submit = await call("POST", "/v1/leaderboards/top/scores", {
      game: b.game,
      headers: { "x-server-id": sb.body.serverId, "x-server-token": sb.body.serverToken },
      payload: { score: 1, playerId: pa.player.id },
    });
    expect(submit.status).toBe(404);
    // ... and a server of game A is refused when it talks to game B
    const sa = await registerServer(a.game, a.serverKey);
    const wrong = await call("POST", "/v1/leaderboards/top/scores", {
      game: b.game,
      headers: { "x-server-id": sa.body.serverId, "x-server-token": sa.body.serverToken },
      payload: { score: 1, playerId: pb.player.id },
    });
    expect(wrong.status).toBe(401);
  });

  it("server keys and servers of game A do not work for game B", async () => {
    const { a, b } = await twoGames();
    const reg = await registerServer(b.game, a.serverKey);
    expect(reg.status).toBe(403);
    expect(reg.body.error).toBe("wrong_game");
    const sa = await registerServer(a.game, a.serverKey);
    const headers = { "x-server-token": sa.body.serverToken };
    expect((await call("POST", `/v1/servers/${sa.body.serverId}/heartbeat`, { game: a.game, headers, payload: {} })).status).toBe(200);
    expect((await call("POST", `/v1/servers/${sa.body.serverId}/heartbeat`, { game: b.game, headers, payload: {} })).status).toBe(401);
    expect((await call("DELETE", `/v1/servers/${sa.body.serverId}`, { game: b.game, headers })).status).toBe(401);
    expect((await call("GET", `/v1/servers/${sa.body.serverId}`, { game: b.game })).status).toBe(404);
    const pb = await guest(b.game);
    expect((await call("POST", `/v1/servers/${sa.body.serverId}/join`, { game: b.game, token: pb.token })).status).toBe(404);
  });

  it("a join ticket of game A is rejected by a server of game B", async () => {
    const { a, b } = await twoGames();
    const sa = await registerServer(a.game, a.serverKey);
    const sb = await registerServer(b.game, b.serverKey);
    const pa = await guest(a.game);
    const join = await call("POST", `/v1/servers/${sa.body.serverId}/join`, { game: a.game, token: pa.token });
    expect(join.status).toBe(200);
    const ticket = join.body.ticket as string;
    const verifyAt = (game: string, server: { body: { serverId: string; serverToken: string } }, t: string) =>
      call("POST", `/v1/servers/${server.body.serverId}/verify-ticket`, {
        game,
        headers: { "x-server-token": server.body.serverToken },
        payload: { ticket: t },
      });
    expect((await verifyAt(b.game, sb, ticket)).body.valid).toBe(false);
    // Same ticket forged for B's server id: the game claim still blocks it.
    const forged = app.jwt.sign({ typ: "join", sub: pa.player.id, name: "x", sid: sb.body.serverId, jti: "j1", gid: a.game }, { expiresIn: 60 });
    expect((await verifyAt(b.game, sb, forged)).body).toMatchObject({ valid: false, reason: "wrong_game" });
    expect((await verifyAt(a.game, sa, ticket)).body.valid).toBe(true);
  });

  it("achievements: keys, lists and servers are per game", async () => {
    const { a, b } = await twoGames();
    const list = { achievements: [{ id: "first", title: "First", condition: { type: "stat_gte", stat: "kills", value: 1 } }] };
    expect((await call("PUT", `/v1/games/${a.game}/achievements`, { game: a.game, headers: { "x-dev-key": a.devKey }, payload: list })).status).toBe(200);
    // A's dev key cannot publish for B, with either header
    expect((await call("PUT", `/v1/games/${b.game}/achievements`, { game: b.game, headers: { "x-dev-key": a.devKey }, payload: list })).status).toBe(403);
    expect((await call("PUT", `/v1/games/${b.game}/achievements`, { game: a.game, headers: { "x-dev-key": a.devKey }, payload: list })).status).toBe(403);
    // reading A's list while claiming game B is refused; B's own list is empty
    expect((await call("GET", `/v1/games/${a.game}/achievements`, { game: b.game })).status).toBe(403);
    expect((await call("GET", `/v1/games/${b.game}/achievements`, { game: b.game })).body.achievements).toHaveLength(0);
    // stats: A's server works for A's players, not for a player of B
    const sa = await registerServer(a.game, a.serverKey);
    const pa = await guest(a.game);
    const pb = await guest(b.game);
    const hdr = { "x-server-id": sa.body.serverId, "x-server-token": sa.body.serverToken };
    const stat = (game: string, playerId: string) =>
      call("POST", `/v1/games/${game}/stats`, { game, headers: hdr, payload: { playerId, stat: "kills", delta: 1 } });
    expect((await stat(a.game, pa.player.id)).body.unlocked).toEqual(["first"]);
    expect((await stat(a.game, pb.player.id)).status).toBe(404);
    expect((await stat(b.game, pb.player.id)).status).toBe(403);
    const mine = await call("GET", `/v1/games/${a.game}/achievements`, { game: a.game, token: pa.token });
    expect(mine.body.unlockedCount).toBe(1);
  });

  it("the relay only allows destinations registered in the requested game", async () => {
    const { a, b } = await twoGames();
    await registerServer(a.game, a.serverKey);
    await app.listen({ host: "127.0.0.1", port: 0 });
    const WebSocket = (await import("ws")).default;
    const port = (app.server.address() as { port: number }).port;
    const openUrl = (path: string) =>
      new Promise<string>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
        ws.on("open", () => {
          ws.close();
          resolve("open");
        });
        ws.on("unexpected-response", (_req, res) => resolve(String(res.statusCode)));
        ws.on("error", () => undefined);
      });
    const open = (game: string | undefined) => openUrl(`/udp?to=127.0.0.1:7777${game ? `&game=${game}` : ""}`);
    // The registered connectUrl is ws://localhost:7777, which resolves to 127.0.0.1 here: allowed for game A only.
    expect(await open(a.game)).toBe("open");
    expect(await open(b.game)).toBe("403");
    expect(await open(undefined)).toBe("400");
    expect(await open("g_unknown")).toBe("403");
    // /g/<game>/udp: what a stock engine produces from -WebRelay=wss://host/g/<game>
    expect(await openUrl(`/g/${a.game}/udp?to=127.0.0.1:7777`)).toBe("open");
    expect(await openUrl(`/g/${b.game}/udp?to=127.0.0.1:7777`)).toBe("403");
  });
});

describe("keys", () => {
  it("shows a secret once; lists show prefix and metadata only", async () => {
    const s = await setup();
    const created = await newKey(s.token, s.game, "server", "eu-1");
    const list = await call("GET", `/v1/dev/games/${s.game}/keys`, { token: s.token });
    expect(list.raw).not.toContain(created.key);
    expect(list.raw).not.toContain(created.key.slice(8)); // the random part
    expect(list.raw).not.toContain("key_hash");
    const entry = (list.body.keys as { id: string; prefix: string; name: string; kind: string }[]).find((k) => k.id === created.id);
    expect(entry).toMatchObject({ name: "eu-1", kind: "server", prefix: created.key.slice(8, 16) });
    const stored = app.db.prepare("SELECT key_hash FROM api_keys WHERE id = ?").get(created.id) as { key_hash: string };
    expect(stored.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(app.db.prepare("SELECT * FROM api_keys").all())).not.toContain(created.key);
  });

  it("revoking a key stops it at once, including servers it registered", async () => {
    const s = await setup();
    const key = await newKey(s.token, s.game, "server", "k2");
    const reg = await registerServer(s.game, key.key);
    expect(reg.status).toBe(201);
    const hb = () => call("POST", `/v1/servers/${reg.body.serverId}/heartbeat`, { game: s.game, headers: { "x-server-token": reg.body.serverToken }, payload: {} });
    expect((await hb()).status).toBe(200);
    expect((await call("DELETE", `/v1/dev/games/${s.game}/keys/${key.id}`, { token: s.token })).status).toBe(200);
    expect((await registerServer(s.game, key.key)).status).toBe(401);
    expect((await hb()).status).toBe(401);
    const listed = (await call("GET", `/v1/dev/games/${s.game}/keys`, { token: s.token })).body.keys as { id: string; revokedAt: number | null }[];
    expect(listed.find((k) => k.id === key.id)?.revokedAt).toBeTypeOf("number");
  });

  it("rotating keeps the old key valid for the overlap, then it expires", async () => {
    const s = await setup();
    const old = await newKey(s.token, s.game, "server", "rot");
    const rotated = await call("POST", `/v1/dev/games/${s.game}/keys/${old.id}/rotate`, { token: s.token, payload: { overlapSeconds: 600 } });
    expect(rotated.status).toBe(201);
    expect(rotated.body.key).toMatch(/^oss_srv_/);
    expect(rotated.body.key).not.toBe(old.key);
    expect((await registerServer(s.game, old.key)).status).toBe(201);
    expect((await registerServer(s.game, rotated.body.key)).status).toBe(201);
    // overlap over: push the old key's expiry into the past
    app.db.prepare("UPDATE api_keys SET expires_at = ? WHERE id = ?").run(Date.now() - 1000, old.id);
    expect((await registerServer(s.game, old.key)).status).toBe(401);
    expect((await registerServer(s.game, rotated.body.key)).status).toBe(201);
    // overlap limits
    expect((await call("POST", `/v1/dev/games/${s.game}/keys/${rotated.body.id}/rotate`, { token: s.token, payload: { overlapSeconds: 8 * 24 * 3600 } })).status).toBe(400);
    const zero = await call("POST", `/v1/dev/games/${s.game}/keys/${rotated.body.id}/rotate`, { token: s.token, payload: { overlapSeconds: 0 } });
    expect(zero.status).toBe(201);
    expect((await registerServer(s.game, rotated.body.key)).status).toBe(401);
    // default overlap is one hour
    const def = await call("POST", `/v1/dev/games/${s.game}/keys/${zero.body.id}/rotate`, { token: s.token });
    expect(def.status).toBe(201);
    expect(def.body.oldKeyExpiresAt - Date.now()).toBeGreaterThan(3500 * 1000);
    expect(def.body.oldKeyExpiresAt - Date.now()).toBeLessThanOrEqual(3600 * 1000);
  });

  it("a key past expires_at is rejected", async () => {
    const s = await setup();
    app.db.prepare("UPDATE api_keys SET expires_at = ? WHERE game_id = ? AND kind = 'dev'").run(Date.now() - 1, s.game);
    const res = await call("PUT", `/v1/games/${s.game}/achievements`, { game: s.game, headers: { "x-dev-key": s.devKey }, payload: { achievements: [] } });
    expect(res.status).toBe(401);
  });

  it("build keys: required once any is issued; revoking blocks old builds", async () => {
    const s = await setup();
    expect((await call("GET", "/v1/servers", { game: s.game })).status).toBe(200);
    const build = await newKey(s.token, s.game, "build", "v1-web");
    expect((await call("GET", "/v1/servers", { game: s.game })).status).toBe(403);
    expect((await call("GET", "/v1/servers", { game: s.game, headers: { "x-build-key": "oss_bld_nope" } })).status).toBe(403);
    expect((await call("GET", "/v1/servers", { game: s.game, headers: { "x-build-key": build.key } })).status).toBe(200);
    expect((await call("GET", "/v1/servers", { game: s.game, headers: { "x-build-key": s.serverKey } })).status).toBe(403); // wrong kind
    const v2 = await newKey(s.token, s.game, "build", "v2-web");
    await call("DELETE", `/v1/dev/games/${s.game}/keys/${build.id}`, { token: s.token });
    expect((await call("GET", "/v1/servers", { game: s.game, headers: { "x-build-key": build.key } })).status).toBe(403);
    expect((await call("GET", "/v1/servers", { game: s.game, headers: { "x-build-key": v2.key } })).status).toBe(200);
  });
});

describe("suspension", () => {
  it("a suspended game stops working immediately and works again when activated", async () => {
    const s = await setup();
    const p = await guest(s.game);
    const t = await admin();
    expect((await call("POST", `/v1/admin/games/${s.game}/suspend`, { token: t })).status).toBe(200);
    expect((await call("GET", "/v1/me", { game: s.game, token: p.token })).status).toBe(403);
    expect((await registerServer(s.game, s.serverKey)).status).toBe(403);
    expect((await call("POST", "/v1/auth/refresh", { game: s.game, payload: { installId: p.install.id, secret: p.install.secret } })).status).toBe(403);
    expect((await call("POST", `/v1/admin/games/${s.game}/activate`, { token: t })).status).toBe(200);
    expect((await call("GET", "/v1/me", { game: s.game, token: p.token })).status).toBe(200);
  });

  it("suspending a developer suspends their games and their dev token", async () => {
    const s = await setup();
    const p = await guest(s.game);
    const t = await admin();
    const res = await call("POST", `/v1/admin/developers/${s.id}/suspend`, { token: t, payload: { note: "abuse" } });
    expect(res.body).toMatchObject({ status: "suspended", gamesSuspended: 1 });
    expect((await call("GET", "/v1/me", { game: s.game, token: p.token })).status).toBe(403);
    expect((await call("GET", "/v1/dev/me", { token: s.token })).status).toBe(403);
    expect((await call("POST", "/v1/dev/login", { payload: { email: "dev@example.com", password: PASSWORD } })).body.error).toBe("suspended");
  });
});

describe("quotas", () => {
  it("limits servers per game (operator can raise it per game)", async () => {
    await restart(hostedConfig({ quotaMaxServers: 1 }));
    const s = await setup();
    expect((await registerServer(s.game, s.serverKey, "one")).status).toBe(201);
    const over = await registerServer(s.game, s.serverKey, "two");
    expect(over.status).toBe(429);
    expect(over.body.error).toBe("quota_exceeded");
    const patch = await call("PATCH", `/v1/admin/games/${s.game}/quotas`, { token: await admin(), payload: { maxServers: 2 } });
    expect(patch.body.quotas.maxServers).toBe(2);
    expect((await registerServer(s.game, s.serverKey, "two")).status).toBe(201);
    // another game keeps the default
    const other = await newGame(s.token, "other");
    const k = await newKey(s.token, other, "server");
    expect((await registerServer(other, k.key)).status).toBe(201);
    expect((await registerServer(other, k.key)).status).toBe(429);
  });

  it("limits players and counts only new ones", async () => {
    await restart(hostedConfig({ quotaMaxPlayers: 2 }));
    const s = await setup();
    await guest(s.game, "device-aaaaaaaaaaaaaaaa");
    await guest(s.game, "device-bbbbbbbbbbbbbbbb");
    await guest(s.game, "device-aaaaaaaaaaaaaaaa"); // existing player: fine
    const third = await call("POST", "/v1/auth/guest", { game: s.game, payload: { deviceId: "device-cccccccccccccccc" } });
    expect(third.status).toBe(429);
    expect(third.body.error).toBe("quota_exceeded");
  });

  it("limits total save bytes", async () => {
    await restart(hostedConfig({ quotaMaxSaveBytesTotal: 100 }));
    const s = await setup();
    const p = await guest(s.game);
    const put = (slot: string, n: number) => call("PUT", `/v1/saves/${slot}`, { game: s.game, token: p.token, payload: { data: "x".repeat(n) } });
    expect((await put("a", 60)).status).toBe(200);
    expect((await put("b", 60)).status).toBe(429);
    expect((await put("a", 90)).status).toBe(200); // replacing a slot counts the difference
    const usage = await call("GET", `/v1/dev/games/${s.game}/usage`, { token: s.token });
    expect(usage.body).toMatchObject({ players: 1, saveBytes: 90, quotas: { maxSaveBytesTotal: 100 } });
  });

  it("limits requests per minute per game with Retry-After", async () => {
    await restart(hostedConfig({ quotaRequestsPerMinute: 5 }));
    const s = await setup();
    const other = await newGame(s.token, "other");
    let limited: Res | undefined;
    for (let i = 0; i < 8 && !limited; i++) {
      const r = await call("GET", "/v1/servers", { game: s.game });
      if (r.status === 429) limited = r;
    }
    expect(limited?.body.error).toBe("quota_exceeded");
    expect(Number(limited?.headers["retry-after"])).toBeGreaterThan(0);
    expect((await call("GET", "/v1/servers", { game: other })).status).toBe(200); // other game unaffected
    const usage = await call("GET", `/v1/dev/games/${s.game}/usage`, { token: s.token });
    expect(usage.body.requests.thisMinute).toBeGreaterThanOrEqual(5);
    expect(usage.body.requests.today).toBeGreaterThanOrEqual(5);
  });
});

describe("deletion and audit", () => {
  it("deleting a game wipes all of its data and nothing else", async () => {
    const a = await setup("a@example.com");
    const b = await setup("b@example.com");
    for (const s of [a, b]) {
      const p = await guest(s.game);
      await call("PUT", "/v1/saves/s1", { game: s.game, token: p.token, payload: { data: "abc" } });
      await call("POST", "/v1/leaderboards/top/scores", { game: s.game, token: p.token, payload: { score: 3 } });
      await call("PUT", `/v1/games/${s.game}/achievements`, { game: s.game, headers: { "x-dev-key": s.devKey }, payload: { achievements: [{ id: "x", title: "X" }] } });
      await registerServer(s.game, s.serverKey);
    }
    const noConfirm = await call("DELETE", `/v1/dev/games/${a.game}`, { token: a.token, payload: { confirm: "wrong" } });
    expect(noConfirm.status).toBe(400);
    expect((await call("DELETE", `/v1/dev/games/${a.game}`, { token: a.token, payload: { confirm: a.game } })).status).toBe(200);
    for (const table of ["players", "scores", "saves", "installs", "servers", "achievement_defs", "api_keys"]) {
      const n = (g: string) => (app.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE game_id = ?`).get(g) as { n: number }).n;
      expect(n(a.game), table).toBe(0);
      expect(n(b.game), table).toBeGreaterThan(0);
    }
    expect(app.db.prepare("SELECT 1 FROM games WHERE id = ?").get(a.game)).toBeUndefined();
    expect((await call("GET", "/v1/servers", { game: a.game })).body.error).toBe("unknown_game");
  });

  it("deletes one player's data in a game", async () => {
    const s = await setup();
    const p1 = await guest(s.game, "device-aaaaaaaaaaaaaaaa");
    const p2 = await guest(s.game, "device-bbbbbbbbbbbbbbbb");
    for (const p of [p1, p2]) {
      await call("PUT", "/v1/saves/s1", { game: s.game, token: p.token, payload: { data: "abc" } });
      await call("POST", "/v1/leaderboards/top/scores", { game: s.game, token: p.token, payload: { score: 3 } });
    }
    const del = await call("DELETE", `/v1/dev/games/${s.game}/players/${p1.player.id}`, { token: s.token });
    expect(del.status).toBe(200);
    expect((await call("GET", "/v1/leaderboards/top", { game: s.game })).body.entries).toHaveLength(1);
    expect((await call("GET", "/v1/me", { game: s.game, token: p1.token })).status).toBe(401); // token dies with the player
    expect((await call("GET", "/v1/saves/s1", { game: s.game, token: p2.token })).status).toBe(200);
    expect((await call("DELETE", `/v1/dev/games/${s.game}/players/${p1.player.id}`, { token: s.token })).status).toBe(404);
    const other = await setup("z@example.com");
    expect((await call("DELETE", `/v1/dev/games/${other.game}/players/${p2.player.id}`, { token: other.token })).status).toBe(404);
  });

  it("writes audit entries for approvals, keys and deletions, and the operator can read them", async () => {
    const s = await setup();
    const old = await newKey(s.token, s.game, "build");
    await call("POST", `/v1/dev/games/${s.game}/keys/${old.id}/rotate`, { token: s.token });
    await call("DELETE", `/v1/dev/games/${s.game}`, { token: s.token, payload: { confirm: s.game } });
    const t = await admin();
    await call("POST", `/v1/admin/developers/${s.id}/suspend`, { token: t });
    const audit = await call("GET", "/v1/admin/audit?limit=100", { token: t });
    const actions = (audit.body.entries as { action: string }[]).map((e) => e.action);
    for (const wanted of ["developer.signup", "developer.approve", "developer.login", "game.create", "key.create", "key.rotate", "game.delete", "developer.suspend"]) {
      expect(actions, wanted).toContain(wanted);
    }
    expect(audit.raw).not.toContain(old.key);
    expect((await call("GET", "/v1/admin/audit")).status).toBe(401);
  });

  it("admin lists developers by status and games, and filters the overview by game", async () => {
    const s = await setup();
    await call("POST", "/v1/dev/signup", { payload: { email: "pending@example.com", password: PASSWORD } });
    const t = await admin();
    const pending = await call("GET", "/v1/admin/developers?status=pending", { token: t });
    expect(pending.body.developers.map((d: { email: string }) => d.email)).toEqual(["pending@example.com"]);
    const games = await call("GET", "/v1/admin/games", { token: t });
    expect(games.body.games[0]).toMatchObject({ id: s.game, developer: { email: "dev@example.com" } });
    await registerServer(s.game, s.serverKey);
    const mine = await call("GET", `/v1/admin/overview?gameId=${s.game}`, { token: t });
    expect(mine.body.servers).toHaveLength(1);
    const none = await call("GET", "/v1/admin/overview?gameId=g_other", { token: t });
    expect(none.body.servers).toHaveLength(0);
    expect(none.body.players.total).toBe(0);
  });
});

describe("dashboard support", () => {
  it("overview tells the dashboard whether hosted mode is on, and only to an admin session", async () => {
    expect((await call("GET", "/v1/admin/overview")).status).toBe(401);
    expect((await call("GET", "/v1/admin/overview", { token: await admin() })).body.hostedMode).toBe(true);
  });

  it("the game list carries the default quotas, no secrets, and needs an admin session", async () => {
    const s = await setup();
    expect((await call("GET", "/v1/admin/games")).status).toBe(401);
    const res = await call("GET", "/v1/admin/games", { token: await admin() });
    expect(res.body.defaults).toEqual({
      maxServers: app.config.quotaMaxServers, maxPlayers: app.config.quotaMaxPlayers,
      maxSaveBytesTotal: app.config.quotaMaxSaveBytesTotal, requestsPerMinute: app.config.quotaRequestsPerMinute,
    });
    expect(res.body.games[0].id).toBe(s.game);
    expect(res.raw).not.toMatch(/hash|secret|password/i);
    const devs = await call("GET", "/v1/admin/developers", { token: await admin() });
    expect(devs.raw).not.toMatch(/hash|password/i);
  });

  it("self-host overview says hostedMode false and has no developer routes", async () => {
    await restart(loadConfig({ JWT_SECRET: "s", SERVER_KEYS: "plain-key", ADMIN_KEY, NODE_ENV: "test" }, { databasePath: ":memory:" }));
    const login = await call("POST", "/v1/admin/login", { payload: { key: ADMIN_KEY } });
    const setupRes = await call("GET", "/v1/admin/2fa/setup", { token: login.body.enrollToken });
    const code = hotp(setupRes.body.secret, Math.floor(Date.now() / 1000 / STEP_SECONDS));
    const enable = await call("POST", "/v1/admin/2fa/enable", { token: login.body.enrollToken, payload: { code } });
    const token = enable.body.token as string;
    expect((await call("GET", "/v1/admin/overview", { token })).body.hostedMode).toBe(false);
    expect((await call("GET", "/v1/admin/developers", { token })).status).toBe(404);
  });
});

describe("safety", () => {
  it("logs requests without query strings and redacts credential headers", () => {
    const options = loggerOptions("info");
    const logged = options.serializers.req({ method: "GET", url: "/v1/auth/itch/callback?code=SECRET&state=S" });
    expect(JSON.stringify(logged)).not.toContain("SECRET");
    for (const header of ["authorization", "x-server-key", "x-dev-key", "x-install-secret"]) {
      expect(options.redact.paths).toContain(`req.headers["${header}"]`);
    }
  });
});

describe("self-host mode keeps working", () => {
  async function selfHost(overrides: Partial<Config> = {}) {
    await restart(loadConfig({ JWT_SECRET: "s", SERVER_KEYS: "plain-key", NODE_ENV: "test" }, { databasePath: ":memory:", ...overrides }));
  }

  it("needs no game header, defaults to the 'default' game, and returns an install credential", async () => {
    await selfHost();
    const res = await call("POST", "/v1/auth/guest", { payload: { deviceId: "device-0123456789abcdef" } });
    expect(res.status).toBe(200);
    expect(res.body.expiresIn).toBe(60 * 60 * 24 * 30);
    expect(res.body.install.id).toBeTypeOf("string");
    expect((await call("GET", "/v1/me", { token: res.body.token })).status).toBe(200);
    const refresh = await call("POST", "/v1/auth/refresh", { payload: { installId: res.body.install.id, secret: res.body.install.secret } });
    expect(refresh.status).toBe(200);
    const row = app.db.prepare("SELECT game_id FROM players").get() as { game_id: string };
    expect(row.game_id).toBe("default");
    expect((app.db.prepare("SELECT COUNT(*) AS n FROM games WHERE id = 'default'").get() as { n: number }).n).toBe(1);
    expect((await call("POST", "/v1/dev/signup", { payload: { email: "a@example.com", password: PASSWORD } })).status).toBe(404); // hosted API off
  });

  it("accepts tokens from before game scoping (no gid) and rejects tokens of another game", async () => {
    await selfHost();
    const guestRes = await call("POST", "/v1/auth/guest", { payload: { deviceId: "device-0123456789abcdef" } });
    const old = app.jwt.sign({ typ: "player", sub: guestRes.body.player.id, name: "x" }, { expiresIn: 60 });
    expect((await call("GET", "/v1/me", { token: old })).status).toBe(200);
    expect((await call("GET", "/v1/me", { token: guestRes.body.token, game: "other" })).status).toBe(401);
  });

  it("still scopes data per game when a client sends X-Game-Id", async () => {
    await selfHost();
    const a = await call("POST", "/v1/auth/guest", { game: "gamea", payload: { deviceId: "device-0123456789abcdef" } });
    const b = await call("POST", "/v1/auth/guest", { game: "gameb", payload: { deviceId: "device-0123456789abcdef" } });
    expect(a.body.player.id).not.toBe(b.body.player.id);
    await call("POST", "/v1/leaderboards/top/scores", { game: "gamea", token: a.body.token, payload: { score: 7 } });
    expect((await call("GET", "/v1/leaderboards/top", { game: "gameb" })).body.entries).toHaveLength(0);
    expect((await call("GET", "/v1/leaderboards/top", { game: "gamea" })).body.entries).toHaveLength(1);
  });

  it("has no quotas", async () => {
    await selfHost({ quotaMaxPlayers: 1, quotaMaxServers: 1, quotaRequestsPerMinute: 1 });
    for (let i = 0; i < 3; i++) {
      const r = await call("POST", "/v1/auth/guest", { payload: { deviceId: `device-${String(i).repeat(16)}` } });
      expect(r.status).toBe(200);
    }
  });
});

describe("database migration", () => {
  it("rebuilds an old database: rows get game 'default', keys become game scoped", () => {
    const dir = mkdtempSync(join(tmpdir(), "osswasm-mig-"));
    const file = join(dir, "old.db");
    try {
      const old = new DatabaseSync(file);
      old.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE players (id TEXT PRIMARY KEY, display_name TEXT NOT NULL, device_hash TEXT UNIQUE, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL);
        CREATE TABLE identities (provider TEXT NOT NULL, subject TEXT NOT NULL, player_id TEXT NOT NULL REFERENCES players(id), created_at INTEGER NOT NULL, PRIMARY KEY (provider, subject));
        CREATE TABLE servers (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, name TEXT NOT NULL, region TEXT NOT NULL, map TEXT NOT NULL, mode TEXT NOT NULL, version TEXT NOT NULL, connect_url TEXT NOT NULL, max_players INTEGER NOT NULL, players INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'open', metadata TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, last_heartbeat INTEGER NOT NULL);
        CREATE TABLE scores (board TEXT NOT NULL, player_id TEXT NOT NULL REFERENCES players(id), score REAL NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (board, player_id));
        CREATE INDEX scores_rank ON scores(board, score DESC, updated_at ASC);
        CREATE TABLE saves (player_id TEXT NOT NULL REFERENCES players(id), slot TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (player_id, slot));
        INSERT INTO players VALUES ('p1', 'Old', 'hash1', 1, 1);
        INSERT INTO identities VALUES ('itch', '42', 'p1', 1);
        INSERT INTO scores VALUES ('top', 'p1', 10, 1);
        INSERT INTO saves VALUES ('p1', 's1', 'data', 1);
        INSERT INTO servers VALUES ('s1', 'h', 'n', 'r', 'm', 'mo', '1', 'localhost:1', 4, 0, 'open', '{}', 1, 1);
      `);
      old.close();

      const db = openDb(file);
      for (const table of ["players", "identities", "scores", "saves", "servers"]) {
        expect((db.prepare(`SELECT game_id FROM ${table}`).get() as { game_id: string }).game_id, table).toBe("default");
      }
      // the same device / identity / board / slot can exist in another game now
      db.prepare("INSERT INTO players (id, game_id, display_name, device_hash, created_at, last_seen_at) VALUES ('p2', 'g2', 'New', 'hash1', 1, 1)").run();
      db.prepare("INSERT INTO identities (game_id, provider, subject, player_id, created_at) VALUES ('g2', 'itch', '42', 'p2', 1)").run();
      db.prepare("INSERT INTO scores (game_id, board, player_id, score, updated_at) VALUES ('g2', 'top', 'p2', 1, 1)").run();
      db.prepare("INSERT INTO saves (game_id, player_id, slot, data, updated_at) VALUES ('g2', 'p2', 's1', 'd', 1)").run();
      // but not twice in the same game
      expect(() => db.prepare("INSERT INTO players (id, game_id, display_name, device_hash, created_at, last_seen_at) VALUES ('p3', 'default', 'Dup', 'hash1', 1, 1)").run()).toThrow();
      expect(() => db.prepare("INSERT INTO scores (game_id, board, player_id, score, updated_at) VALUES ('default', 'top', 'p1', 1, 1)").run()).toThrow();
      expect((db.prepare("SELECT COUNT(*) AS n FROM games WHERE id = 'default'").get() as { n: number }).n).toBe(1);
      db.close();

      // opening again is a no-op
      const again = openDb(file);
      expect((again.prepare("SELECT COUNT(*) AS n FROM players").get() as { n: number }).n).toBe(2);
      again.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("managed servers", () => {
  let builds = "";
  beforeEach(async () => {
    builds = mkdtempSync(join(tmpdir(), "osswasm-builds-"));
    await restart(hostedConfig({ runnerKey: "rk", buildsDir: builds }));
  });
  afterEach(() => rmSync(builds, { recursive: true, force: true }));

  const allow = async (game: string, managedAllowed: boolean) =>
    call("PUT", `/v1/admin/games/${game}/hosting`, { token: await admin(), payload: { managedAllowed } });
  const chunk = (url: string, token: string, bytes: Buffer, offset: number) =>
    app.inject({
      method: "PUT",
      url: `${url}/data?offset=${offset}`,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" },
      payload: bytes,
    });
  const sync = (extra: Record<string, unknown> = {}) =>
    call("POST", "/v1/runner/sync", { headers: { "x-runner-key": "rk" }, payload: { runnerId: "r", platform: "linux", capacity: 5, ...extra } });

  it("needs the operator's permission to switch mode, upload or create rooms", async () => {
    const dev = await setup();
    const base = `/v1/dev/games/${dev.game}`;
    expect((await call("PUT", `${base}/hosting`, { token: dev.token, payload: { serverMode: "managed" } })).status).toBe(403);
    expect((await call("POST", `${base}/builds`, { token: dev.token, payload: { platform: "linux", size: 4 } })).status).toBe(403);
    const player = await guest(dev.game);
    expect((await call("POST", "/v1/rooms", { game: dev.game, token: player.token, payload: {} })).body.error).toBe("rooms_disabled");
  });

  it("uploads a build in chunks and hands it to the runner", async () => {
    const dev = await setup();
    const base = `/v1/dev/games/${dev.game}`;
    expect((await allow(dev.game, true)).status).toBe(200);
    expect((await call("PUT", `${base}/hosting`, { token: dev.token, payload: { serverMode: "managed" } })).status).toBe(200);

    const data = Buffer.from([0x1f, 0x8b, 1, 2, 3, 4]);
    const started = await call("POST", `${base}/builds`, { token: dev.token, payload: { platform: "linux", size: data.length } });
    expect(started.status).toBe(201);
    const url = `${base}/builds/${started.body.buildId}`;
    expect((await chunk(url, dev.token, data.subarray(0, 3), 0)).statusCode).toBe(200);
    expect((await chunk(url, dev.token, data.subarray(0, 3), 0)).statusCode).toBe(409);
    expect((await call("POST", `${url}/complete`, { token: dev.token })).status).toBe(409);
    expect((await chunk(url, dev.token, data.subarray(3), 3)).statusCode).toBe(200);
    expect((await call("POST", `${url}/complete`, { token: dev.token })).status).toBe(200);

    expect((await sync()).status).toBe(200);
    const player = await guest(dev.game);
    const room = await call("POST", "/v1/rooms", { game: dev.game, token: player.token, payload: {} });
    expect(room.status).toBe(201);
    const order = (await sync()).body.start[0];
    expect(order).toMatchObject({ gameId: dev.game, build: { id: started.body.buildId } });
    const file = await app.inject({ method: "GET", url: `/v1/runner/builds/${order.build.id}`, headers: { "x-runner-key": "rk" } });
    expect(file.rawPayload.equals(data)).toBe(true);
    expect((await app.inject({ method: "GET", url: `/v1/runner/builds/${order.build.id}` })).statusCode).toBe(401);

    const registered = await registerServer(dev.game, order.key);
    expect(registered.body.inviteCode).toBe(room.body.code);
    const view = await call("GET", `${base}/hosting`, { token: dev.token });
    expect(view.body).toMatchObject({ serverMode: "managed", runnerOnline: true, rooms: [{ code: room.body.code, status: "ready" }] });

    // Another developer sees nothing; stopping permission closes the rooms.
    const other = await setup("other@example.com");
    expect((await call("GET", `${base}/hosting`, { token: other.token })).status).toBe(404);
    expect((await allow(dev.game, false)).status).toBe(200);
    expect((await call("GET", `${base}/hosting`, { token: dev.token })).body).toMatchObject({ serverMode: "own", rooms: [] });
  });

  it("keeps a stopped server to change its parameters, start it again or delete it", async () => {
    const dev = await setup();
    const base = `/v1/dev/games/${dev.game}`;
    await allow(dev.game, true);
    const dTok = { token: dev.token };
    await call("PUT", `${base}/hosting`, { ...dTok, payload: { serverMode: "managed" } });
    expect((await call("PUT", `${base}/hosting`, { ...dTok, payload: { launchArgs: "-port=1" } })).body.error).toBe("bad_launch_args");
    expect((await call("PUT", `${base}/hosting`, { ...dTok, payload: { launchArgs: "-Default" } })).status).toBe(200);
    const local = { localGames: [dev.game] };
    await sync(local);

    // A player's server gets the game's default.
    const player = await guest(dev.game);
    const made = await call("POST", "/v1/rooms", { game: dev.game, token: player.token, payload: {} });
    expect((await sync(local)).body.start[0].args).toBe("-Default");
    const url = `${base}/rooms/${made.body.roomId}`;
    expect((await call("PATCH", url, { ...dTok, payload: { launchArgs: "-Mine" } })).body.error).toBe("still_running");

    expect((await call("POST", `${url}/stop`, dTok)).status).toBe(200);
    expect((await call("POST", "/v1/join-code", { game: dev.game, token: player.token, payload: { code: made.body.code } })).body.error).toBe("bad_code");
    expect((await call("PATCH", url, { ...dTok, payload: { launchArgs: "-Mine" } })).status).toBe(200);
    expect((await call("GET", `${base}/rooms`, dTok)).body.rooms[0]).toMatchObject({ status: "stopped", code: made.body.code, launchArgs: "-Mine" });
    expect((await call("POST", `${url}/restart`, dTok)).body.code).toBe(made.body.code);
    expect((await sync(local)).body.start[0]).toMatchObject({ roomId: made.body.roomId, code: made.body.code, args: "-Mine" });

    app.roomLogs.append(made.body.roomId, dev.game, made.body.code, "line one\n");
    expect((await call("GET", `${url}/log`, dTok)).body.text).toContain("line one");

    const other = await setup("other@example.com");
    expect((await call("DELETE", `${url}/log`, { token: other.token })).status).toBe(404);
    expect((await call("DELETE", `${url}/log`, dTok)).status).toBe(200);
    expect((await call("GET", `${url}/log`, dTok)).body.text).toBe("");
    expect((await call("DELETE", url, { token: other.token })).status).toBe(404);
    expect((await call("DELETE", url, dTok)).status).toBe(200);
    expect((await call("GET", `${base}/rooms`, dTok)).body.rooms).toEqual([]);

    // Started by hand with its own parameters.
    const byHand = await call("POST", `${base}/rooms`, { ...dTok, payload: { launchArgs: "-Hand" } });
    expect(byHand.status).toBe(201);
    expect((await sync(local)).body.start[0].args).toBe("-Hand");
  });

  it("keeps launch parameters per build and gives the newest build's to new servers", async () => {
    const dev = await setup();
    const base = `/v1/dev/games/${dev.game}`;
    await allow(dev.game, true);
    const dTok = { token: dev.token };
    await call("PUT", `${base}/hosting`, { ...dTok, payload: { serverMode: "managed", launchArgs: "-FromGame" } });
    const data = Buffer.from([0x1f, 0x8b, 1, 2]);
    const refused = await call("POST", `${base}/builds`, { ...dTok, payload: { platform: "linux", size: data.length, launchArgs: "-port=1" } });
    expect(refused.body.error).toBe("bad_launch_args");
    const started = await call("POST", `${base}/builds`, { ...dTok, payload: { platform: "linux", size: data.length, launchArgs: " -FromBuild " } });
    const url = `${base}/builds/${started.body.buildId}`;
    await chunk(url, dev.token, data, 0);
    await call("POST", `${url}/complete`, dTok);

    const view = (await call("GET", `${base}/hosting`, dTok)).body;
    expect(view.builds[0].launchArgs).toBe("-FromBuild");
    expect(view.automaticArgs).toContain(`-WasmOssGameId=${dev.game}`);

    await sync();
    const first = await guest(dev.game);
    await call("POST", "/v1/rooms", { game: dev.game, token: first.token, payload: {} });
    expect((await sync()).body.start[0].args).toBe("-FromBuild");

    // Cleared on the build: the game's default applies again.
    expect((await call("PATCH", url, { ...dTok, payload: { launchArgs: "-multihome=1.2.3.4" } })).body.error).toBe("bad_launch_args");
    expect((await call("PATCH", url, { ...dTok, payload: { launchArgs: null } })).status).toBe(200);
    const second = await guest(dev.game);
    const room = await call("POST", "/v1/rooms", { game: dev.game, token: second.token, payload: {} });
    const orders = (await sync()).body.start as { roomId: string; args: string }[];
    expect(orders.find((o) => o.roomId === room.body.roomId)?.args).toBe("-FromGame");

    const other = await setup("other@example.com");
    expect((await call("PATCH", url, { token: other.token, payload: { launchArgs: "-x" } })).status).toBe(404);
  });

  it("shows a public leaderboard page only when the developer switches it on", async () => {
    const dev = await setup();
    const player = await guest(dev.game);
    await call("POST", "/v1/leaderboards/main/scores", { game: dev.game, token: player.token, payload: { score: 7 } });
    const read = (query = "") => app.inject({ method: "GET", url: `/public/leaderboards/${dev.game}${query}` });
    expect((await read()).statusCode).toBe(404);

    const url = `/v1/dev/games/${dev.game}/leaderboard-page`;
    const other = await setup("other@example.com");
    expect((await call("PUT", url, { token: other.token, payload: { enabled: true } })).status).toBe(404);
    expect((await call("PUT", url, { token: dev.token, payload: { enabled: true } })).body.enabled).toBe(true);

    const view = (await read()).json();
    expect(view).toMatchObject({ boards: ["main"], board: "main", total: 1, entries: [{ rank: 1, score: 7, you: false }], you: null });
    expect(JSON.stringify(view)).not.toContain("playerId");
    const id = (await call("GET", "/v1/me", { game: dev.game, token: player.token })).body.id as string;
    expect((await read(`?player=${id}`)).json().you).toMatchObject({ rank: 1, you: true });
    expect((await read("?search=%25")).json().total).toBe(0); // wildcards are literal

    // Each game has its own page: another game's one shows none of these scores, even for the same board and player.
    await call("PUT", `/v1/dev/games/${other.game}/leaderboard-page`, { token: other.token, payload: { enabled: true } });
    const elsewhere = (await app.inject({ method: "GET", url: `/public/leaderboards/${other.game}?board=main&player=${id}` })).json();
    expect(elsewhere).toMatchObject({ boards: [], total: 0, entries: [], you: null });
    expect((await app.inject({ method: "GET", url: `/leaderboards/${dev.game}?player=${id}` })).headers["content-type"]).toContain("text/html");
    expect((await app.inject({ method: "GET", url: "/leaderboards/assets/page.js" })).statusCode).toBe(200);
  });

  it("keeps one build per game: a new upload replaces it", async () => {
    const dev = await setup();
    await allow(dev.game, true);
    const base = `/v1/dev/games/${dev.game}`;
    const data = Buffer.from([0x1f, 0x8b, 1, 2]);
    const upload = async (platform: string) => {
      const started = await call("POST", `${base}/builds`, { token: dev.token, payload: { platform, size: data.length } });
      await chunk(`${base}/builds/${started.body.buildId}`, dev.token, data, 0);
      await call("POST", `${base}/builds/${started.body.buildId}/complete`, { token: dev.token });
      return started.body.buildId as string;
    };
    await upload("linux");
    await upload("windows");
    const last = await upload("linux");
    const builds = (await call("GET", `${base}/hosting`, { token: dev.token })).body.builds as { id: string }[];
    expect(builds.map((b) => b.id)).toEqual([last]);
  });

  it("rejects a file that is not a .tar.gz", async () => {
    const dev = await setup();
    await allow(dev.game, true);
    const base = `/v1/dev/games/${dev.game}`;
    const started = await call("POST", `${base}/builds`, { token: dev.token, payload: { platform: "windows", size: 4 } });
    const url = `${base}/builds/${started.body.buildId}`;
    await chunk(url, dev.token, Buffer.from("junk"), 0);
    expect((await call("POST", `${url}/complete`, { token: dev.token })).body.error).toBe("not_archive");
  });
});
