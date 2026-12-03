import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

const SERVER_KEY = "srv-key";
const DEV_KEY = "dev-key";
let app: FastifyInstance;

beforeEach(async () => {
  app = await buildApp(
    loadConfig(
      { JWT_SECRET: "s", SERVER_KEYS: `mygame@${SERVER_KEY},other@other-key`, DEV_KEYS: `mygame@${DEV_KEY}` },
      { databasePath: ":memory:" },
    ),
  );
});
afterEach(async () => app.close());

const LIST = {
  achievements: [
    { id: "first_blood", title: "First Blood", description: "Get a kill", points: 10, condition: { type: "stat_gte", stat: "kills", value: 1 } },
    { id: "veteran", title: "Veteran", description: "100 kills and 10 wins", icon: "veteran",
      condition: { type: "all_of", of: [{ type: "stat_gte", stat: "kills", value: 100 }, { type: "stat_gte", stat: "wins", value: 10 }] } },
    { id: "secret", title: "Found it", description: "Hidden one", hidden: true, points: 50, condition: { type: "unlock" } },
  ],
};

const publish = (body: unknown = LIST, key = DEV_KEY, game = "mygame") =>
  app.inject({ method: "PUT", url: `/v1/games/${game}/achievements`, headers: { "x-dev-key": key }, payload: body as object });

async function guest() {
  const r = await app.inject({ method: "POST", url: "/v1/auth/guest", payload: { deviceId: "device-0123456789abcdef" } });
  return r.json() as { token: string; player: { id: string } };
}

async function server(key = SERVER_KEY) {
  const r = await app.inject({
    method: "POST", url: "/v1/servers/register", headers: { "x-server-key": key },
    payload: { name: "s", version: "1", connectUrl: "127.0.0.1:7777", maxPlayers: 4 },
  });
  expect(r.statusCode).toBe(201);
  const j = r.json() as { serverId: string; serverToken: string };
  return { "x-server-id": j.serverId, "x-server-token": j.serverToken };
}

describe("publishing", () => {
  it("needs the developer key of that game", async () => {
    expect((await publish(LIST, "nope")).statusCode).toBe(401);
    expect((await publish(LIST, DEV_KEY, "other")).statusCode).toBe(403);
  });

  it("stores the list and reports the stats it uses", async () => {
    const res = await publish();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ count: 3, stats: ["kills", "wins"] });
    const list = (await app.inject({ method: "GET", url: "/v1/games/mygame/achievements" })).json();
    expect(list.achievements.map((a: { id: string }) => a.id)).toEqual(["first_blood", "veteran", "secret"]);
    expect(list.achievements[2]).toMatchObject({ title: "Hidden achievement", description: "" });
  });

  it("rejects bad conditions and duplicate ids", async () => {
    const bad = await publish({ achievements: [{ id: "a", title: "A", condition: { type: "magic" } }] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe("bad_condition");
    const dup = await publish({ achievements: [{ id: "a", title: "A" }, { id: "a", title: "B" }] });
    expect(dup.statusCode).toBe(400);
  });

  it("republishing replaces the list", async () => {
    await publish();
    await publish({ achievements: [{ id: "only", title: "Only" }] });
    const list = (await app.inject({ method: "GET", url: "/v1/games/mygame/achievements" })).json();
    expect(list.achievements).toHaveLength(1);
  });
});

describe("rarity", () => {
  it("is the percentage of the game's players who unlocked it", async () => {
    await publish();
    const hdr = await server();
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await app.inject({ method: "POST", url: "/v1/auth/guest", payload: { deviceId: `device-rarity-${i}-0123456789` } });
      ids.push((r.json() as { player: { id: string } }).player.id);
    }
    for (const id of ids) {
      await app.inject({ method: "POST", url: "/v1/games/mygame/stats", headers: hdr, payload: { playerId: id, stat: "wins", delta: 1 } });
    }
    await app.inject({ method: "POST", url: "/v1/games/mygame/stats", headers: hdr, payload: { playerId: ids[0], stat: "kills", delta: 1 } });
    const list = (await app.inject({ method: "GET", url: "/v1/games/mygame/achievements" })).json();
    expect(list.players).toBe(4);
    const by = Object.fromEntries(list.achievements.map((a: { id: string; rarity: number }) => [a.id, a.rarity]));
    expect(by.first_blood).toBe(25);
    expect(by.veteran).toBe(0);
  });
});

describe("awarding", () => {
  it("unlocks from stats, evaluating conditions generically", async () => {
    await publish();
    const { player, token } = await guest();
    const hdr = await server();
    const post = (stat: string, extra: object) =>
      app.inject({ method: "POST", url: "/v1/games/mygame/stats", headers: hdr, payload: { playerId: player.id, stat, ...extra } });

    const a = await post("kills", { delta: 1 });
    expect(a.json()).toMatchObject({ value: 1, unlocked: ["first_blood"] });
    expect((await post("kills", { delta: 1 })).json().unlocked).toEqual([]); // idempotent
    expect((await post("kills", { value: 100 })).json().unlocked).toEqual([]); // needs wins too
    expect((await post("wins", { delta: 10 })).json().unlocked).toEqual(["veteran"]);

    const mine = (await app.inject({ method: "GET", url: "/v1/games/mygame/achievements", headers: { authorization: `Bearer ${token}` } })).json();
    expect(mine).toMatchObject({ unlockedCount: 2, pointsEarned: 10 });
    expect(mine.achievements[0]).toMatchObject({ unlocked: true, progress: { current: 1, target: 1 } });
  });

  it("explicit unlock reveals a hidden achievement", async () => {
    await publish();
    const { player, token } = await guest();
    const hdr = await server();
    const res = await app.inject({ method: "POST", url: "/v1/games/mygame/achievements/secret/unlock", headers: hdr, payload: { playerId: player.id } });
    expect(res.json()).toEqual({ id: "secret", newlyUnlocked: true });
    const again = await app.inject({ method: "POST", url: "/v1/games/mygame/achievements/secret/unlock", headers: hdr, payload: { playerId: player.id } });
    expect(again.json().newlyUnlocked).toBe(false);
    const mine = (await app.inject({ method: "GET", url: "/v1/games/mygame/achievements", headers: { authorization: `Bearer ${token}` } })).json();
    expect(mine.achievements[2]).toMatchObject({ title: "Found it", unlocked: true });
  });

  it("only accepts what the saved list contains", async () => {
    await publish();
    const { player } = await guest();
    const hdr = await server();
    const unknownStat = await app.inject({ method: "POST", url: "/v1/games/mygame/stats", headers: hdr, payload: { playerId: player.id, stat: "cheats", delta: 1 } });
    expect(unknownStat.json().error).toBe("unknown_stat");
    const unknownId = await app.inject({ method: "POST", url: "/v1/games/mygame/achievements/nope/unlock", headers: hdr, payload: { playerId: player.id } });
    expect(unknownId.statusCode).toBe(404);
  });

  it("refuses clients and servers of another game", async () => {
    await publish();
    const { player, token } = await guest();
    const client = await app.inject({ method: "POST", url: "/v1/games/mygame/stats", headers: { authorization: `Bearer ${token}` }, payload: { playerId: player.id, stat: "kills", delta: 1 } });
    expect(client.statusCode).toBe(401);
    const otherServer = await server("other-key");
    const wrongGame = await app.inject({ method: "POST", url: "/v1/games/mygame/stats", headers: otherServer, payload: { playerId: player.id, stat: "kills", delta: 1 } });
    expect(wrongGame.statusCode).toBe(403);
    const both = await app.inject({ method: "POST", url: "/v1/games/mygame/stats", headers: await server(), payload: { playerId: player.id, stat: "kills", delta: 1, value: 2 } });
    expect(both.statusCode).toBe(400);
  });
});
