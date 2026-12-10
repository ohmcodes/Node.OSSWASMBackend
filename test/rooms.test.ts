import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { type Config, loadConfig } from "../src/config.js";

const SERVER_KEY = "test-server-key";
const RUNNER_KEY = "test-runner-key";

function testConfig(overrides: Partial<Config> = {}): Config {
  return loadConfig(
    { JWT_SECRET: "test-secret", SERVER_KEYS: SERVER_KEY, RUNNER_KEY },
    { databasePath: ":memory:", serverTtl: 30, ...overrides },
  );
}

let app: FastifyInstance;
beforeEach(async () => {
  app = await buildApp(testConfig());
});
afterEach(async () => {
  vi.useRealTimers();
  await app.close();
});

let devices = 0;
async function guest() {
  const res = await app.inject({ method: "POST", url: "/v1/auth/guest", payload: { deviceId: `device-rooms-${String(++devices).padStart(10, "0")}` } });
  return { authorization: `Bearer ${res.json().token as string}` };
}

async function register(body: Record<string, unknown> = {}, key = SERVER_KEY) {
  return app.inject({
    method: "POST",
    url: "/v1/servers/register",
    headers: { "x-server-key": key },
    payload: { name: "S", version: "1.0", connectUrl: "127.0.0.1:7777", maxPlayers: 4, ...body },
  });
}

const joinCode = (headers: Record<string, string>, code: string) =>
  app.inject({ method: "POST", url: "/v1/join-code", headers, payload: { code } });

const heartbeat = (s: { serverId: string; serverToken: string }, players: number) =>
  app.inject({ method: "POST", url: `/v1/servers/${s.serverId}/heartbeat`, headers: { "x-server-token": s.serverToken }, payload: { players } });

interface Start { roomId: string; gameId: string; code: string; key: string; maxPlayers: number | null; build: unknown }
async function sync(instances: { roomId: string; state: string; error?: string }[] = [], extra: Record<string, unknown> = {}) {
  const res = await app.inject({
    method: "POST",
    url: "/v1/runner/sync",
    headers: { "x-runner-key": RUNNER_KEY },
    payload: { runnerId: "r1", platform: "windows", capacity: 2, localGames: ["default"], instances, ...extra },
  });
  expect(res.statusCode).toBe(200);
  return res.json() as { keep: string[]; start: Start[] };
}

const create = (headers: Record<string, string>, payload: Record<string, unknown> = {}) =>
  app.inject({ method: "POST", url: "/v1/rooms", headers, payload });

describe("invite codes on self-run servers", () => {
  it("gives every server a code that joins it, without listing the code", async () => {
    const player = await guest();
    const server = (await register()).json();
    expect(server.inviteCode).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    const list = (await app.inject({ method: "GET", url: "/v1/servers" })).json().servers;
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(server.inviteCode);

    const typed = `${server.inviteCode.slice(0, 3)}-${server.inviteCode.slice(3)}`.toLowerCase();
    const joined = await joinCode(player, typed);
    expect(joined.statusCode).toBe(200);
    expect(joined.json()).toMatchObject({ serverId: server.serverId, connectUrl: "127.0.0.1:7777", inviteCode: server.inviteCode });
    expect((await joinCode(player, "ZZZZZZ")).statusCode).toBe(404);
    expect((await joinCode(player, "!")).statusCode).toBe(404);
  });

  it("hides private servers from everything but the code", async () => {
    const player = await guest();
    const server = (await register({ private: true })).json();
    expect((await app.inject({ method: "GET", url: "/v1/servers" })).json().servers).toHaveLength(0);
    expect((await app.inject({ method: "GET", url: `/v1/servers/${server.serverId}` })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/v1/servers/${server.serverId}/join`, headers: player })).statusCode).toBe(404);
    expect((await joinCode(player, server.inviteCode)).statusCode).toBe(200);

    await heartbeat(server, 4);
    expect((await joinCode(player, server.inviteCode)).statusCode).toBe(409);
  });

  it("keeps a preferred code when it is free", async () => {
    expect((await register({ inviteCode: "ABC234" })).json().inviteCode).toBe("ABC234");
    expect((await register({ inviteCode: "ABC234" })).json().inviteCode).not.toBe("ABC234");
  });

  it("needs a signed-in player", async () => {
    expect((await app.inject({ method: "POST", url: "/v1/join-code", payload: { code: "ABC234" } })).statusCode).toBe(401);
  });
});

describe("managed rooms", () => {
  it("refuses when no runner is connected or the runner key is wrong", async () => {
    expect((await create(await guest())).json().error).toBe("no_runner");
    const bad = await app.inject({ method: "POST", url: "/v1/runner/sync", headers: { "x-runner-key": "nope" }, payload: { runnerId: "r", platform: "linux", capacity: 1 } });
    expect(bad.statusCode).toBe(401);
  });

  it("create -> runner starts -> server registers -> join by code -> closes when empty", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await sync();
    const host = await guest();
    const friend = await guest();

    const created = await create(host, { maxPlayers: 3 });
    expect(created.statusCode).toBe(201);
    const room = created.json();
    expect(room.status).toBe("starting");
    expect((await create(host)).json().roomId).toBe(room.roomId); // one per player
    expect((await joinCode(friend, room.code)).statusCode).toBe(202);

    const first = await sync();
    expect(first.start).toHaveLength(1);
    const order = first.start[0]!;
    expect(order).toMatchObject({ roomId: room.roomId, gameId: "default", code: room.code, maxPlayers: 3 });
    expect((await sync([{ roomId: room.roomId, state: "running" }])).keep).toEqual([room.roomId]);

    const server = (await register({ maxPlayers: 16 }, order.key)).json();
    expect(server.inviteCode).toBe(room.code);
    const status = await app.inject({ method: "GET", url: `/v1/rooms/${room.roomId}`, headers: host });
    expect(status.json()).toMatchObject({ status: "ready", serverId: server.serverId });
    expect((await app.inject({ method: "GET", url: `/v1/rooms/${room.roomId}`, headers: friend })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/v1/servers" })).json().servers).toHaveLength(0); // private
    expect((await joinCode(friend, room.code)).json().serverId).toBe(server.serverId);

    const beat = async (players: number, seconds: number) => {
      for (let passed = 0; passed < seconds; passed += 20) {
        vi.advanceTimersByTime(20_000);
        await heartbeat(server, players);
      }
    };
    await beat(2, 300); // busy: stays open
    expect((await sync([{ roomId: room.roomId, state: "running" }])).keep).toEqual([room.roomId]);
    await beat(0, 100); // empty, but not long enough
    expect((await sync([{ roomId: room.roomId, state: "running" }])).keep).toEqual([room.roomId]);
    await beat(0, 40); // past 120 s empty
    expect((await sync([{ roomId: room.roomId, state: "running" }])).keep).toEqual([]);
    expect((await joinCode(friend, room.code)).statusCode).toBe(404);
    expect((await heartbeat(server, 0)).statusCode).toBe(401);
    expect((await register({}, order.key)).statusCode).toBe(401); // the room key died with the room
  });

  it("closes a room nobody joined and fails one that never starts", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await sync();
    const a = await guest();
    const room = (await create(a)).json();
    const order = (await sync()).start[0]!;
    const server = (await register({}, order.key)).json();
    for (let i = 0; i < 8; i++) {
      vi.advanceTimersByTime(25_000);
      await heartbeat(server, 0);
    }
    expect((await sync([{ roomId: room.roomId, state: "running" }])).keep).toEqual([]);

    const b = await guest();
    const slow = (await create(b)).json();
    vi.advanceTimersByTime(181_000);
    const status = await app.inject({ method: "GET", url: `/v1/rooms/${slow.roomId}`, headers: b });
    expect((await sync()).start).toEqual([]);
    expect(["starting", "failed"]).toContain(status.json().status);
    expect((await app.inject({ method: "GET", url: `/v1/rooms/${slow.roomId}`, headers: b })).json().status).toBe("failed");
  });

  it("reports a crashed start, resends a lost order and respects capacity", async () => {
    await sync();
    const players = [await guest(), await guest(), await guest()];
    const rooms = [];
    for (const p of players) rooms.push((await create(p)).json());
    const first = await sync();
    expect(first.start).toHaveLength(2); // capacity 2
    const again = await sync(); // the runner never saw the orders
    expect(again.start.map((s) => s.roomId).sort()).toEqual(first.start.map((s) => s.roomId).sort());
    expect(again.start[0]!.key).not.toBe(first.start[0]!.key);

    const dead = again.start[0]!.roomId;
    const after = await sync([{ roomId: dead, state: "exited", error: "boom" }, { roomId: again.start[1]!.roomId, state: "running" }]);
    expect(after.start).toHaveLength(1); // the waiting third room takes the free slot
    const owner = players[rooms.findIndex((r) => r.roomId === dead)]!;
    expect((await app.inject({ method: "GET", url: `/v1/rooms/${dead}`, headers: owner })).json()).toMatchObject({ status: "failed", error: "boom" });
  });

  it("lets only the creator close a room and stops at the total limit", async () => {
    await app.close();
    app = await buildApp(testConfig({ roomMaxTotal: 1 }));
    await sync();
    const host = await guest();
    const other = await guest();
    const room = (await create(host)).json();
    expect((await create(other)).json().error).toBe("no_capacity");
    expect((await app.inject({ method: "DELETE", url: `/v1/rooms/${room.roomId}`, headers: other })).statusCode).toBe(404);
    expect((await app.inject({ method: "DELETE", url: `/v1/rooms/${room.roomId}`, headers: host })).statusCode).toBe(204);
    expect((await create(other)).statusCode).toBe(201);
  });
});

describe("servers started by hand", () => {
  const adminRoutes = async () => {
    // The operator routes need the dashboard sign-in; the behaviour below is in rooms.ts, so drive it directly.
    return await import("../src/rooms.js");
  };

  it("stay up while empty until stopped", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { createRoom } = await adminRoutes();
    await sync(); // makes the runner known
    const made = createRoom(app, { gameId: "default", createdBy: "operator", public: true, maxPlayers: 4, pinned: true });
    if (!("room" in made)) throw new Error(made.message);
    const order = (await sync()).start[0] as Start;
    const server = (await register({}, order.key)).json();
    vi.setSystemTime(Date.now() + 3600_000);
    await heartbeat(server, 0);
    expect((await sync([{ roomId: made.room.id, state: "running" }])).keep).toEqual([made.room.id]);
  });
});
