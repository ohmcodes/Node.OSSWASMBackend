import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { type Config, loadConfig } from "../src/config.js";
import { openDb } from "../src/db.js";
import { STEP_SECONDS, hotp } from "../src/totp.js";

const ADMIN_KEY = "test-admin-setup-key";
const PASSWORD = "correct horse battery";

const hostedConfig = (overrides: Partial<Config> = {}): Config =>
  loadConfig({ JWT_SECRET: "test-secret", ADMIN_KEY, HOSTED_MODE: "true", NODE_ENV: "test" }, { databasePath: ":memory:", serverTtl: 30, devSignupPerHour: 100, ...overrides });

let app: FastifyInstance;
let adminToken: string | undefined;

type Res = { status: number; body: any; raw: string };
async function call(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, o: { game?: string; token?: string; headers?: Record<string, string>; payload?: unknown } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...o.headers };
  if (o.game) headers["x-game-id"] = o.game;
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  const res = await app.inject({ method, url, headers, payload: o.payload as object | undefined });
  let body: any;
  try {
    body = res.body ? JSON.parse(res.body) : undefined;
  } catch {
    body = res.body;
  }
  return { status: res.statusCode, body, raw: res.body };
}

async function admin(): Promise<string> {
  if (adminToken) return adminToken;
  const login = await call("POST", "/v1/admin/login", { payload: { key: ADMIN_KEY } });
  const enroll = login.body.enrollToken as string;
  const setup = await call("GET", "/v1/admin/2fa/setup", { token: enroll });
  const code = hotp(setup.body.secret, Math.floor(Date.now() / 1000 / STEP_SECONDS));
  adminToken = (await call("POST", "/v1/admin/2fa/enable", { token: enroll, payload: { code } })).body.token as string;
  return adminToken;
}

async function developer(email: string) {
  const signup = await call("POST", "/v1/dev/signup", { payload: { email, password: PASSWORD } });
  const id = signup.body.id as string;
  await call("POST", `/v1/admin/developers/${id}/approve`, { token: await admin(), payload: {} });
  const login = await call("POST", "/v1/dev/login", { payload: { email, password: PASSWORD } });
  return { id, email, token: login.body.token as string };
}
async function newKey(token: string, game: string, kind: "server" | "dev" | "build", name = "key") {
  return (await call("POST", `/v1/dev/games/${game}/keys`, { token, payload: { kind, name } })).body as { id: string; key: string };
}
async function setup(email = "dev@example.com") {
  const dev = await developer(email);
  const game = (await call("POST", "/v1/dev/games", { token: dev.token, payload: { name: "My Game" } })).body.id as string;
  return { ...dev, game, serverKey: (await newKey(dev.token, game, "server", "srv")).key };
}
async function guest(game: string, deviceId = "device-0123456789abcdef") {
  const res = await call("POST", "/v1/auth/guest", { game, payload: { deviceId } });
  expect(res.status).toBe(200);
  return res.body as { token: string; player: { id: string }; install: { id: string; secret: string } };
}
async function registerServer(game: string, key: string, name = "S1", port = 7777) {
  const res = await call("POST", "/v1/servers/register", {
    game, headers: { "x-server-key": key }, payload: { name, version: "1.0", connectUrl: `ws://localhost:${port}`, maxPlayers: 4 },
  });
  expect(res.status).toBe(201);
  return { id: res.body.serverId as string, token: res.body.serverToken as string };
}

beforeEach(async () => {
  adminToken = undefined;
  app = await buildApp(hostedConfig());
});
afterEach(async () => {
  await app.close();
});

describe("delete developer", () => {
  it("removes the developer, games, keys, players, servers and saves; keeps the audit trail", async () => {
    const a = await setup("a@example.com");
    const b = await setup("b@example.com");
    const p = await guest(a.game);
    await call("PUT", "/v1/saves/s1", { game: a.game, token: p.token, payload: { data: "x" } });
    await registerServer(a.game, a.serverKey);
    await guest(b.game);
    const t = await admin();

    expect((await call("DELETE", `/v1/admin/developers/${a.id}`, { payload: { confirm: a.email } })).status).toBe(401);
    const wrong = await call("DELETE", `/v1/admin/developers/${a.id}`, { token: t, payload: { confirm: "nope@example.com" } });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toBe("confirm_required");
    expect((await call("DELETE", `/v1/admin/developers/${a.id}`, { token: t, payload: {} })).status).toBe(400);

    let closed = 0;
    app.relay.sessions.set("s1", { id: "s1", ip: "1.1.1.1", origin: "", host: "x", port: 1, since: 0, gameId: a.game, datagramsUp: 0, datagramsDown: 0, bytesUp: 0, bytesDown: 0, close: () => closed++ });
    const del = await call("DELETE", `/v1/admin/developers/${a.id}`, { token: t, payload: { confirm: "A@Example.com" } });
    expect(del.status).toBe(200);
    expect(del.body).toMatchObject({ ok: true, games: 1, relayClosed: 1 });
    expect(closed).toBe(1);

    const count = (sql: string, ...p: string[]) => (app.db.prepare(sql).get(...p) as { n: number }).n;
    for (const table of ["players", "saves", "servers", "api_keys", "installs", "games"]) {
      expect(count(`SELECT COUNT(*) AS n FROM ${table} WHERE ${table === "games" ? "id" : "game_id"} = ?`, a.game), table).toBe(0);
    }
    expect(count("SELECT COUNT(*) AS n FROM developers WHERE id = ?", a.id)).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM players WHERE game_id = ?", b.game)).toBe(1); // other developer untouched
    expect((await call("GET", "/v1/dev/games", { token: a.token })).status).toBe(401);
    expect((await call("POST", "/v1/dev/login", { payload: { email: a.email, password: PASSWORD } })).status).toBe(401);
    expect((await call("DELETE", `/v1/admin/developers/${a.id}`, { token: t, payload: { confirm: a.email } })).status).toBe(404);

    // The audit rows stay and can still be found by developer id, email and game.
    const byId = await call("GET", `/v1/admin/audit?developerId=${a.id}&limit=500`, { token: t });
    const actions = (byId.body.entries as { action: string }[]).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["developer.delete", "game.create", "key.create"]));
    const deleted = byId.body.entries.find((e: { action: string }) => e.action === "developer.delete");
    expect(deleted.detail.email).toBe(a.email);
    expect(deleted.developerEmail).toBe(a.email);
    expect((await call("GET", "/v1/admin/audit?developer=a@example", { token: t })).body.total).toBeGreaterThan(0);
    expect((await call("GET", `/v1/admin/audit?gameId=${a.game}`, { token: t })).body.total).toBeGreaterThan(0);
  });
});

describe("password reset and change", () => {
  async function resetCode(id: string) {
    const res = await call("POST", `/v1/admin/developers/${id}/reset-password`, { token: await admin() });
    expect(res.status).toBe(200);
    return res.body as { code: string; expiresAt: number; email: string };
  }

  it("operator issues a code once; it works once, ends old sessions and is not stored in clear", async () => {
    const d = await developer("r@example.com");
    expect((await call("POST", `/v1/admin/developers/${d.id}/reset-password`)).status).toBe(401);
    const r = await resetCode(d.id);
    expect(r.code).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    expect(r.expiresAt - Date.now()).toBeGreaterThan(59 * 60_000);
    expect(r.expiresAt - Date.now()).toBeLessThanOrEqual(60 * 60_000);
    const stored = JSON.stringify(app.db.prepare("SELECT reset_hash FROM developers WHERE id = ?").get(d.id));
    expect(stored).not.toContain(r.code.replace(/-/g, ""));
    expect((await call("GET", "/v1/admin/developers", { token: await admin() })).body.developers[0].resetCodeActive).toBe(true);

    const redeem = (code: string, email = d.email, newPassword = "a brand new password") => call("POST", "/v1/dev/password-reset", { payload: { email, code, newPassword } });
    const ok = await redeem(r.code.toLowerCase());
    expect(ok.status).toBe(200);
    expect((await redeem(r.code)).status).toBe(400); // single use
    expect((await call("GET", "/v1/dev/me", { token: d.token })).status).toBe(401); // old session ended
    expect((await call("POST", "/v1/dev/login", { payload: { email: d.email, password: PASSWORD } })).status).toBe(401);
    expect((await call("POST", "/v1/dev/login", { payload: { email: d.email, password: "a brand new password" } })).status).toBe(200);
    const actions = (await call("GET", "/v1/admin/audit?limit=100", { token: await admin() })).body.entries.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["developer.reset_code", "developer.password_reset"]));
    expect(JSON.stringify(actions)).not.toContain(r.code);
  });

  it("expired and wrong codes get the same generic answer", async () => {
    const d = await developer("e@example.com");
    const r = await resetCode(d.id);
    const unknown = await call("POST", "/v1/dev/password-reset", { payload: { email: "nobody@example.com", code: r.code, newPassword: "a brand new password" } });
    const wrong = await call("POST", "/v1/dev/password-reset", { payload: { email: d.email, code: "AAAA-BBBB-CCCC-DDDD", newPassword: "a brand new password" } });
    expect(unknown.status).toBe(400);
    expect(wrong.status).toBe(400);
    expect(wrong.body).toEqual(unknown.body);
    app.db.prepare("UPDATE developers SET reset_expires = ? WHERE id = ?").run(Date.now() - 1000, d.id);
    const expired = await call("POST", "/v1/dev/password-reset", { payload: { email: d.email, code: r.code, newPassword: "a brand new password" } });
    expect(expired.status).toBe(400);
    expect(expired.body).toEqual(unknown.body);
    expect(app.db.prepare("SELECT reset_hash FROM developers WHERE id = ?").get(d.id)).toEqual({ reset_hash: null }); // removed on expiry
    expect((await call("POST", "/v1/dev/password-reset", { payload: { email: d.email, code: r.code, newPassword: "short" } })).status).toBe(400);
  });

  it("burns the code after too many wrong guesses and rate limits the route", async () => {
    const d = await developer("l@example.com");
    const r = await resetCode(d.id);
    const bad = () => call("POST", "/v1/dev/password-reset", { payload: { email: d.email, code: "AAAA-BBBB-CCCC-DDDD", newPassword: "a brand new password" } });
    for (let i = 0; i < 4; i++) expect((await bad()).status).toBe(400);
    expect((await bad()).status).toBe(400); // 5th failure removes the real code
    expect(app.db.prepare("SELECT reset_hash FROM developers WHERE id = ?").get(d.id)).toEqual({ reset_hash: null });
    expect((await call("POST", "/v1/dev/password-reset", { payload: { email: d.email, code: r.code, newPassword: "a brand new password" } })).status).toBe(429);
  });

  it("a signed-in developer changes the password; other sessions end", async () => {
    const d = await developer("c@example.com");
    const other = (await call("POST", "/v1/dev/login", { payload: { email: d.email, password: PASSWORD } })).body.token as string;
    expect((await call("POST", "/v1/dev/password", { payload: { currentPassword: PASSWORD, newPassword: "another long password" } })).status).toBe(401);
    expect((await call("POST", "/v1/dev/password", { token: d.token, payload: { currentPassword: "wrong password!!", newPassword: "another long password" } })).status).toBe(403);
    expect((await call("POST", "/v1/dev/password", { token: d.token, payload: { currentPassword: PASSWORD, newPassword: "short" } })).status).toBe(400);
    const ok = await call("POST", "/v1/dev/password", { token: d.token, payload: { currentPassword: PASSWORD, newPassword: "another long password" } });
    expect(ok.status).toBe(200);
    expect((await call("GET", "/v1/dev/me", { token: d.token })).status).toBe(401);
    expect((await call("GET", "/v1/dev/me", { token: other })).status).toBe(401);
    expect((await call("GET", "/v1/dev/me", { token: ok.body.token })).status).toBe(200);
    expect((await call("POST", "/v1/dev/login", { payload: { email: d.email, password: "another long password" } })).status).toBe(200);
    expect((await call("POST", "/v1/dev/login", { payload: { email: d.email, password: PASSWORD } })).status).toBe(401);
    expect(JSON.stringify((await call("GET", "/v1/admin/audit", { token: await admin() })).body)).not.toContain("another long password");
  });
});

describe("permanent key delete", () => {
  it("deletes active and revoked keys of any kind; revoke stays the default", async () => {
    const s = await setup();
    const dev = await newKey(s.token, s.game, "dev", "d1");
    const keys = async () => (await call("GET", `/v1/dev/games/${s.game}/keys`, { token: s.token })).body.keys as { id: string; revokedAt: number | null }[];

    expect((await call("DELETE", `/v1/dev/games/${s.game}/keys/${dev.id}`, { token: s.token })).status).toBe(200);
    expect((await keys()).find((k) => k.id === dev.id)?.revokedAt).not.toBeNull(); // soft
    const gone = await call("DELETE", `/v1/dev/games/${s.game}/keys/${dev.id}?permanent=true`, { token: s.token }); // revoked, now permanent
    expect(gone.body).toMatchObject({ ok: true, deleted: true });
    expect((await keys()).some((k) => k.id === dev.id)).toBe(false);
    expect((await call("DELETE", `/v1/dev/games/${s.game}/keys/${dev.id}?permanent=true`, { token: s.token })).status).toBe(404);

    const other = await setup("o@example.com");
    const foreign = await newKey(other.token, other.game, "dev");
    expect((await call("DELETE", `/v1/dev/games/${s.game}/keys/${foreign.id}?permanent=true`, { token: s.token })).status).toBe(404);
    expect((await call("DELETE", `/v1/dev/games/${other.game}/keys/${foreign.id}?permanent=true`, { token: s.token })).status).toBe(404);
    expect((await call("DELETE", `/v1/dev/games/${s.game}/keys/${dev.id}?permanent=maybe`, { token: s.token })).status).toBe(400);
    const actions = (await call("GET", `/v1/admin/audit?gameId=${s.game}`, { token: await admin() })).body.entries.map((e: { action: string }) => e.action);
    expect(actions).toContain("key.delete");
  });

  it("deleting a server key stops its servers; deleting the last build key lifts the build requirement", async () => {
    const s = await setup();
    const server = await registerServer(s.game, s.serverKey);
    const hb = () => call("POST", `/v1/servers/${server.id}/heartbeat`, { game: s.game, headers: { "x-server-token": server.token }, payload: { players: 1 } });
    expect((await hb()).status).toBe(200);
    const keyId = (await call("GET", `/v1/dev/games/${s.game}/keys`, { token: s.token })).body.keys.find((k: { kind: string }) => k.kind === "server").id as string;
    expect((await call("DELETE", `/v1/dev/games/${s.game}/keys/${keyId}?permanent=true`, { token: s.token })).body.serversRemoved).toBe(1);
    expect((await hb()).status).not.toBe(200);
    expect((await call("GET", `/v1/dev/games/${s.game}/servers`, { token: s.token })).body.total).toBe(0);

    const build = await newKey(s.token, s.game, "build");
    expect((await call("POST", "/v1/auth/guest", { game: s.game, payload: { deviceId: "device-0123456789abcdef" } })).status).toBe(403);
    await call("DELETE", `/v1/dev/games/${s.game}/keys/${build.id}?permanent=true`, { token: s.token });
    expect((await call("POST", "/v1/auth/guest", { game: s.game, payload: { deviceId: "device-0123456789abcdef" } })).status).toBe(200);
  });
});

describe("game manager API", () => {
  it("overview, players, servers, clients and audit for the owner; banned and isolation", async () => {
    const s = await setup();
    const other = await setup("o@example.com");
    const alice = await guest(s.game, "device-aaaaaaaaaaaaaaaa");
    await guest(s.game, "device-bbbbbbbbbbbbbbbb");
    await call("PUT", "/v1/saves/slot1", { game: s.game, token: alice.token, payload: { data: "hello" } });
    const srv = await registerServer(s.game, s.serverKey, "Main", 7777);
    app.relay.sessions.set("c1", { id: "c1", ip: "2.2.2.2", origin: "https://x", host: "localhost", port: 7777, since: Date.now(), gameId: s.game, datagramsUp: 1, datagramsDown: 2, bytesUp: 10, bytesDown: 20, close: () => {} });
    app.relay.sessions.set("c2", { id: "c2", ip: "3.3.3.3", origin: "", host: "localhost", port: 9, since: Date.now(), gameId: other.game, datagramsUp: 0, datagramsDown: 0, bytesUp: 0, bytesDown: 0, close: () => {} });

    const base = `/v1/dev/games/${s.game}`;
    const ov = (await call("GET", `${base}/overview`, { token: s.token })).body;
    expect(ov.game).toMatchObject({ id: s.game, name: "My Game" });
    expect(ov.players).toMatchObject({ total: 2, new24h: 2, seen24h: 2, banned: 0 });
    expect(ov.servers).toMatchObject({ registered: 1, live: 1 });
    expect(ov.relay.clientsNow).toBe(1);
    expect(ov.saves).toMatchObject({ slots: 1, players: 1 });
    expect(ov.saves.bytes).toBeGreaterThan(0);
    expect(ov.quotas.maxPlayers).toBe(app.config.quotaMaxPlayers);
    expect(ov.usage.players).toBe(2);
    expect(JSON.stringify(ov)).not.toMatch(/hash|secret|password/i);

    const players = (await call("GET", `${base}/players?sort=displayName&dir=asc&limit=1`, { token: s.token })).body;
    expect(players).toMatchObject({ total: 2, limit: 1, offset: 0, sort: "displayName", dir: "asc" });
    expect(players.items).toHaveLength(1);
    expect((await call("GET", `${base}/players?limit=1&offset=1&sort=displayName&dir=asc`, { token: s.token })).body.items[0].id).not.toBe(players.items[0].id);
    const found = (await call("GET", `${base}/players?search=${alice.player.id.slice(0, 8)}`, { token: s.token })).body;
    expect(found.items.map((p: { id: string }) => p.id)).toEqual([alice.player.id]);
    expect(found.items[0]).toMatchObject({ saveSlots: 1, scores: 0, achievementsUnlocked: 0, online: true, providerLinked: false, banned: false });
    expect(JSON.stringify(players)).not.toMatch(/hash|device/i);
    for (const bad of ["limit=0", "limit=201", "offset=-1", "sort=password", "sort=device_hash", "dir=sideways", "limit=abc"]) {
      expect((await call("GET", `${base}/players?${bad}`, { token: s.token })).status, bad).toBe(400);
    }

    const servers = (await call("GET", `${base}/servers`, { token: s.token })).body;
    expect(servers.items).toHaveLength(1);
    expect(servers.items[0]).toMatchObject({ id: srv.id, name: "Main", status: "live", players: 0, maxPlayers: 4, keyName: "srv", connectUrl: "ws://localhost:7777" });
    expect(JSON.stringify(servers)).not.toMatch(/token|hash/i);

    const clients = (await call("GET", `${base}/clients`, { token: s.token })).body;
    expect(clients.total).toBe(1);
    expect(clients.items[0]).toMatchObject({ id: "c1", ip: "2.2.2.2", serverName: "Main" });

    const auditRes = (await call("GET", `${base}/audit?limit=5`, { token: s.token })).body;
    expect(auditRes.total).toBeGreaterThan(0);
    expect(auditRes.items.every((e: { gameId: string }) => e.gameId === s.game)).toBe(true);
    expect((await call("GET", `${base}/audit?action=key.&range=24h`, { token: s.token })).body.items.every((e: { action: string }) => e.action.startsWith("key."))).toBe(true);

    // Another developer sees nothing of this game, and no token sees nothing.
    for (const path of ["overview", "players", "servers", "clients", "audit"]) {
      expect((await call("GET", `${base}/${path}`, { token: other.token })).status, path).toBe(404);
      expect((await call("GET", `${base}/${path}`)).status, path).toBe(401);
    }
    expect((await call("POST", `${base}/servers/${srv.id}/remove`, { token: other.token })).status).toBe(404);
    expect((await call("POST", `${base}/players/${alice.player.id}/ban`, { token: other.token })).status).toBe(404);
    expect((await call("POST", `/v1/dev/games/${other.game}/players/${alice.player.id}/ban`, { token: other.token })).status).toBe(404); // not in their game

    // Operator mirror: same data, read-only.
    const t = await admin();
    expect((await call("GET", `/v1/admin/games/${s.game}/overview`, { token: t })).body.players.total).toBe(2);
    expect((await call("GET", `/v1/admin/games/${s.game}/players`, { token: t })).body.total).toBe(2);
    expect((await call("GET", `/v1/admin/games/${s.game}/servers`, { token: t })).body.total).toBe(1);
    expect((await call("GET", `/v1/admin/games/${s.game}/clients`, { token: t })).body.total).toBe(1);
    expect((await call("GET", `/v1/admin/games/${s.game}/audit`, { token: t })).body.total).toBeGreaterThan(0);
    expect((await call("GET", "/v1/admin/games/g_unknown/overview", { token: t })).status).toBe(404);
    expect((await call("GET", `/v1/admin/games/${s.game}/overview`, { token: s.token })).status).toBe(401); // dev token is not an admin session
    expect((await call("POST", `/v1/admin/games/${s.game}/players/${alice.player.id}/ban`, { token: t })).status).toBe(404);
    const keys = await call("GET", `/v1/admin/games/${s.game}/keys`, { token: t });
    expect(keys.body.keys[0]).toMatchObject({ kind: "server", name: "srv", state: "active" });
    expect(keys.raw).not.toMatch(/oss_srv_|hash/);
  });

  it("removes a server from the list; only the owner can", async () => {
    const s = await setup();
    const srv = await registerServer(s.game, s.serverKey);
    let closed = 0;
    app.relay.sessions.set("c1", { id: "c1", ip: "2.2.2.2", origin: "", host: "localhost", port: 7777, since: Date.now(), gameId: s.game, datagramsUp: 0, datagramsDown: 0, bytesUp: 0, bytesDown: 0, close: () => closed++ });
    const other = await setup("o@example.com");
    expect((await call("POST", `/v1/dev/games/${s.game}/servers/${srv.id}/remove`, { token: other.token })).status).toBe(404);
    expect((await call("POST", `/v1/dev/games/${other.game}/servers/${srv.id}/remove`, { token: other.token })).status).toBe(404);
    const ok = await call("POST", `/v1/dev/games/${s.game}/servers/${srv.id}/remove`, { token: s.token });
    expect(ok.body).toEqual({ ok: true, relayClosed: 1 });
    expect(closed).toBe(1);
    expect((await call("GET", `/v1/dev/games/${s.game}/servers`, { token: s.token })).body.total).toBe(0);
    expect((await call("POST", `/v1/dev/games/${s.game}/servers/${srv.id}/remove`, { token: s.token })).status).toBe(404);
  });

  it("a banned player cannot log in, refresh or use an old token; unban restores access", async () => {
    const s = await setup();
    const p = await guest(s.game);
    const base = `/v1/dev/games/${s.game}`;
    const ban = await call("POST", `${base}/players/${p.player.id}/ban`, { token: s.token, payload: { reason: "cheating" } });
    expect(ban.body).toMatchObject({ ok: true, banned: true });
    expect((await call("POST", "/v1/auth/guest", { game: s.game, payload: { deviceId: "device-0123456789abcdef" } })).status).toBe(403);
    expect((await call("POST", "/v1/auth/refresh", { game: s.game, payload: { installId: p.install.id, secret: p.install.secret } })).status).toBe(401);
    expect((await call("GET", "/v1/me", { game: s.game, token: p.token })).status).toBe(401);
    const listed = (await call("GET", `${base}/players?banned=true`, { token: s.token })).body;
    expect(listed.items.map((x: { id: string; banned: boolean }) => [x.id, x.banned])).toEqual([[p.player.id, true]]);
    expect((await call("GET", `${base}/overview`, { token: s.token })).body.players.banned).toBe(1);
    expect((await call("POST", `${base}/players/00000000-0000-4000-8000-000000000000/ban`, { token: s.token })).status).toBe(404);

    expect((await call("POST", `${base}/players/${p.player.id}/unban`, { token: s.token })).body).toMatchObject({ banned: false });
    expect((await call("GET", `${base}/players?banned=true`, { token: s.token })).body.total).toBe(0);
    expect((await call("POST", "/v1/auth/guest", { game: s.game, payload: { deviceId: "device-0123456789abcdef" } })).status).toBe(200);
    const actions = (await call("GET", `${base}/audit`, { token: s.token })).body.items.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["player.ban", "player.unban"]));
  });
});

describe("operator lists: paging, sorting, filters", () => {
  it("developers: paged, sortable by a whitelist, searchable, with counts", async () => {
    const a = await setup("alpha@example.com");
    await setup("bravo@example.com");
    await guest(a.game);
    await registerServer(a.game, a.serverKey);
    const t = await admin();
    const all = (await call("GET", "/v1/admin/developers?sort=email&dir=asc", { token: t })).body;
    expect(all.total).toBe(2);
    expect(all.developers.map((d: { email: string }) => d.email)).toEqual(["alpha@example.com", "bravo@example.com"]);
    expect(all.developers[0]).toMatchObject({ games: 1, servers: 1, players: 1, clients: 0 });
    const page2 = (await call("GET", "/v1/admin/developers?sort=email&dir=asc&limit=1&offset=1", { token: t })).body;
    expect(page2.developers.map((d: { email: string }) => d.email)).toEqual(["bravo@example.com"]);
    expect(page2.total).toBe(2);
    expect((await call("GET", "/v1/admin/developers?sort=servers&dir=desc", { token: t })).body.developers[0].email).toBe("alpha@example.com");
    expect((await call("GET", "/v1/admin/developers?search=brav", { token: t })).body.total).toBe(1);
    expect((await call("GET", "/v1/admin/developers?search=%25", { token: t })).body.total).toBe(0); // % is literal
    for (const bad of ["sort=password_hash", "sort=email;drop", "limit=0", "limit=501", "offset=-5", "dir=x"]) {
      expect((await call("GET", `/v1/admin/developers?${bad}`, { token: t })).status, bad).toBe(400);
    }
  });

  it("games: filter by developer, search, sort and page", async () => {
    const a = await setup("alpha@example.com");
    const b = await setup("bravo@example.com");
    const t = await admin();
    expect((await call("GET", `/v1/admin/games?developerId=${a.id}`, { token: t })).body.games.map((g: { id: string }) => g.id)).toEqual([a.game]);
    const both = (await call("GET", "/v1/admin/games?sort=developer&dir=desc&limit=1", { token: t })).body;
    expect(both.total).toBe(2);
    expect(both.games[0].id).toBe(b.game);
    expect((await call("GET", "/v1/admin/games?search=bravo", { token: t })).body.games).toHaveLength(1);
    expect((await call("GET", "/v1/admin/games?sort=quotas", { token: t })).status).toBe(400);
  });

  it("overview filters by developer; players list is paged and filtered", async () => {
    const a = await setup("alpha@example.com");
    const b = await setup("bravo@example.com");
    await registerServer(a.game, a.serverKey, "A-srv", 7001);
    await registerServer(b.game, b.serverKey, "B-srv", 7002);
    await guest(a.game);
    await guest(b.game);
    await guest(b.game, "device-cccccccccccccccc");
    app.relay.sessions.set("c1", { id: "c1", ip: "2.2.2.2", origin: "", host: "localhost", port: 7001, since: Date.now(), gameId: a.game, datagramsUp: 0, datagramsDown: 0, bytesUp: 0, bytesDown: 0, close: () => {} });
    const t = await admin();
    const ov = (await call("GET", `/v1/admin/overview?developerId=${b.id}`, { token: t })).body;
    expect(ov.servers.map((x: { name: string }) => x.name)).toEqual(["B-srv"]);
    expect(ov.servers[0]).toMatchObject({ gameId: b.game, gameName: "My Game", developerEmail: "bravo@example.com" });
    expect(ov.players.total).toBe(2);
    expect(ov.relay.sessions).toHaveLength(0);
    expect(ov.relay.shown).toBe(0);
    const ovA = (await call("GET", `/v1/admin/overview?developerId=${a.id}`, { token: t })).body;
    expect(ovA.relay.sessions[0]).toMatchObject({ id: "c1", gameId: a.game, developerEmail: "alpha@example.com" });
    expect((await call("GET", "/v1/admin/overview", { token: t })).body.relay.shown).toBe(1);

    const pl = (await call("GET", `/v1/admin/players?developerId=${b.id}&sort=createdAt&dir=asc&limit=1`, { token: t })).body;
    expect(pl).toMatchObject({ total: 2, limit: 1 });
    expect(pl.items[0]).toMatchObject({ gameId: b.game, developerEmail: "bravo@example.com" });
    expect((await call("GET", `/v1/admin/players?gameId=${a.game}`, { token: t })).body.total).toBe(1);
    expect((await call("GET", "/v1/admin/players?sort=device_hash", { token: t })).status).toBe(400);
    expect((await call("GET", "/v1/admin/players")).status).toBe(401);
  });

  it("audit: filter by developer, game, action text and time range; sort; page", async () => {
    const a = await setup("alpha@example.com");
    const b = await setup("bravo@example.com");
    const t = await admin();
    const q = async (s: string) => (await call("GET", `/v1/admin/audit?${s}`, { token: t })).body;
    const forA = await q(`developerId=${a.id}&limit=500`);
    expect(forA.entries.length).toBeGreaterThan(0);
    expect(forA.entries.every((e: { developerId: string }) => e.developerId === a.id)).toBe(true);
    expect(forA.entries.some((e: { developerEmail: string }) => e.developerEmail === "alpha@example.com")).toBe(true);
    expect((await q(`gameId=${b.game}`)).entries.every((e: { gameId: string }) => e.gameId === b.game)).toBe(true);
    const keys = await q("action=key.create");
    expect(keys.total).toBe(2);
    expect(keys.entries.every((e: { action: string }) => e.action === "key.create")).toBe(true);
    expect((await q("range=1h")).total).toBe((await q("range=all")).total);
    app.db.prepare("UPDATE audit_log SET at = ? WHERE action = 'developer.signup'").run(Date.now() - 3 * 86_400_000);
    expect((await q("range=24h&action=developer.signup")).total).toBe(0);
    expect((await q("range=7d&action=developer.signup")).total).toBe(2);
    const asc = await q("sort=action&dir=asc&limit=3");
    expect(asc.entries.map((e: { action: string }) => e.action)).toEqual([...asc.entries.map((e: { action: string }) => e.action)].sort());
    expect(asc.limit).toBe(3);
    expect((await q("limit=2&offset=2")).entries).toHaveLength(2);
    expect((await q("q=bravo")).total).toBeGreaterThan(0);
    for (const bad of ["sort=detail", "range=1y", "limit=501", "limit=0", "dir=up"]) {
      expect((await call("GET", `/v1/admin/audit?${bad}`, { token: t })).status, bad).toBe(400);
    }
  });
});

describe("database migration", () => {
  it("adds the new columns to an old database and fills the audit developer best effort", () => {
    const dir = mkdtempSync(join(tmpdir(), "osswasm-mig-"));
    try {
      const path = join(dir, "old.db");
      const old = new DatabaseSync(path);
      old.exec(`
        CREATE TABLE developers (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL, decided_at INTEGER, note TEXT NOT NULL DEFAULT '');
        CREATE TABLE games (id TEXT PRIMARY KEY, developer_id TEXT, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', quotas TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL);
        CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '{}');
        INSERT INTO developers VALUES ('d1', 'old@example.com', 'x', 'approved', 1, NULL, '');
        INSERT INTO games VALUES ('g_1', 'd1', 'Old', 'active', '{}', 1);
        INSERT INTO audit_log (at, actor, action, target) VALUES (1, 'dev:d1', 'game.create', 'g_1'), (2, 'admin', 'developer.approve', 'd1'), (3, 'admin', 'game.suspend', 'g_1');`);
      old.close();
      const db = openDb(path, { seedDefaultGame: false });
      const rows = db.prepare("SELECT developer_id, developer_email, game_id FROM audit_log ORDER BY id").all();
      expect(rows).toEqual([
        { developer_id: "d1", developer_email: "old@example.com", game_id: "g_1" },
        { developer_id: "d1", developer_email: "old@example.com", game_id: null },
        { developer_id: "d1", developer_email: "old@example.com", game_id: "g_1" },
      ]);
      expect((db.prepare("PRAGMA table_info(players)").all() as { name: string }[]).some((c) => c.name === "banned_at")).toBe(true);
      db.close();
      openDb(path, { seedDefaultGame: false }).close(); // second start is a no-op
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("dashboard table helper", () => {
  it("is served with the page and the page loads it", async () => {
    const js = await call("GET", "/admin/js/table.js");
    expect(js.status).toBe(200);
    expect(js.raw).toContain("aria-sort");
    expect((await call("GET", "/admin/")).raw).toContain('src="js/table.js"');
  });
});

describe("self-host mode", () => {
  it("serves the paged players list without developer data", async () => {
    await app.close();
    adminToken = undefined;
    app = await buildApp(loadConfig({ JWT_SECRET: "s", SERVER_KEYS: "plain-key", ADMIN_KEY, NODE_ENV: "test" }, { databasePath: ":memory:" }));
    await call("POST", "/v1/auth/guest", { payload: { deviceId: "device-0123456789abcdef" } });
    const t = await admin();
    const res = await call("GET", "/v1/admin/players?sort=name&dir=asc&limit=5", { token: t });
    expect(res.body.total).toBe(1);
    expect(res.body.items[0]).toMatchObject({ gameId: "default", developerEmail: null });
    expect((await call("GET", "/v1/admin/developers", { token: t })).status).toBe(404);
  });
});
