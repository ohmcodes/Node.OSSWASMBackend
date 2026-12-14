import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { type Config, loadConfig } from "../src/config.js";

function testConfig(overrides: Partial<Config> = {}): Config {
  return loadConfig(
    { JWT_SECRET: "test-secret", SERVER_KEYS: "k", ITCH_CLIENT_ID: "client123", PUBLIC_URL: "https://api.example.com" },
    { databasePath: ":memory:", ...overrides },
  );
}

let app: FastifyInstance;
const itchUser = { id: 4242, username: "cool_dev", display_name: "Cool Dev" };
let tokenStatus = 200;
let tokenForm: URLSearchParams | undefined;

beforeEach(async () => {
  tokenStatus = 200;
  tokenForm = undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/oauth/token")) {
        tokenForm = new URLSearchParams(init?.body as URLSearchParams);
        return new Response(JSON.stringify({ access_token: "itch-access" }), { status: tokenStatus });
      }
      if (url.endsWith("/profile")) {
        const auth = (init?.headers as Record<string, string>).authorization;
        return new Response(JSON.stringify({ user: itchUser }), { status: auth === "Bearer itch-access" ? 200 : 401 });
      }
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
  app = await buildApp(testConfig());
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await app.close();
});

async function start() {
  const res = await app.inject({ method: "POST", url: "/v1/auth/itch/start" });
  expect(res.statusCode).toBe(200);
  const body = res.json() as { authorizeUrl: string; pollId: string };
  return { ...body, url: new URL(body.authorizeUrl) };
}

const poll = async (pollId: string) => app.inject({ method: "GET", url: `/v1/auth/itch/status/${pollId}` });

describe("itch.io login", () => {
  it("lists providers", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/auth/providers" });
    expect((res.json() as { providers: { name: string }[] }).providers.map((p) => p.name)).toEqual(["guest", "itch"]);
  });

  it("is off without ITCH_CLIENT_ID", async () => {
    await app.close();
    app = await buildApp(testConfig({ itchClientId: "" }));
    const providers = await app.inject({ method: "GET", url: "/v1/auth/providers" });
    expect((providers.json() as { providers: unknown[] }).providers).toHaveLength(1);
    expect((await app.inject({ method: "POST", url: "/v1/auth/itch/start" })).statusCode).toBe(501);
  });

  it("builds a PKCE authorize URL", async () => {
    const { url } = await start();
    expect(url.origin + url.pathname).toBe("https://itch.io/user/oauth");
    expect(url.searchParams.get("client_id")).toBe("client123");
    expect(url.searchParams.get("scope")).toBe("profile:me");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toBe("https://api.example.com/v1/auth/itch/callback");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("state")).toBeTruthy();
  });

  it("completes the flow: callback exchanges the code, poll returns a working player token once", async () => {
    const { url, pollId } = await start();
    expect(((await poll(pollId)).json() as { status: string }).status).toBe("pending");

    const state = url.searchParams.get("state");
    const cb = await app.inject({ method: "GET", url: `/v1/auth/itch/callback?code=abc&state=${state}` });
    expect(cb.statusCode).toBe(200);
    expect(cb.headers["content-type"]).toContain("text/html");
    expect(cb.body).toContain("Cool Dev");

    // PKCE: the verifier sent to itch hashes to the challenge sent in the authorize URL
    expect(tokenForm?.get("code")).toBe("abc");
    expect(tokenForm?.get("client_id")).toBe("client123");
    expect(createHash("sha256").update(tokenForm?.get("code_verifier") ?? "").digest("base64url")).toBe(
      url.searchParams.get("code_challenge"),
    );

    const done = (await poll(pollId)).json() as { status: string; token: string; player: { displayName: string; id: string } };
    expect(done.status).toBe("done");
    expect(done.player.displayName).toBe("Cool Dev");
    const me = await app.inject({ method: "GET", url: "/v1/me", headers: { authorization: `Bearer ${done.token}` } });
    expect(me.json()).toMatchObject({ id: done.player.id, displayName: "Cool Dev" });

    expect((await poll(pollId)).statusCode).toBe(404); // handed out once
  });

  it("gives the same player to the same itch account", async () => {
    const login = async () => {
      const { url, pollId } = await start();
      await app.inject({ method: "GET", url: `/v1/auth/itch/callback?code=abc&state=${url.searchParams.get("state")}` });
      return ((await poll(pollId)).json() as { player: { id: string } }).player.id;
    };
    const first = await login();
    expect(await login()).toBe(first);
  });

  it("rejects an unknown or reused state", async () => {
    expect((await app.inject({ method: "GET", url: "/v1/auth/itch/callback?code=abc&state=nope" })).statusCode).toBe(400);
    const { url } = await start();
    const state = url.searchParams.get("state");
    await app.inject({ method: "GET", url: `/v1/auth/itch/callback?code=abc&state=${state}` });
    expect((await app.inject({ method: "GET", url: `/v1/auth/itch/callback?code=abc&state=${state}` })).statusCode).toBe(400);
  });

  it("reports a cancelled login to the game", async () => {
    const { url, pollId } = await start();
    await app.inject({ method: "GET", url: `/v1/auth/itch/callback?error=access_denied&state=${url.searchParams.get("state")}` });
    expect(await poll(pollId).then((r) => r.json())).toMatchObject({ status: "error" });
  });

  it("reports an itch.io failure to the game and escapes nothing unsafe in the page", async () => {
    tokenStatus = 400;
    const { url, pollId } = await start();
    const cb = await app.inject({ method: "GET", url: `/v1/auth/itch/callback?code=bad&state=${url.searchParams.get("state")}` });
    expect(cb.statusCode).toBe(502);
    expect(await poll(pollId).then((r) => r.json())).toMatchObject({ status: "error" });
  });

  it("escapes the player's name in the callback page", async () => {
    itchUser.display_name = "<img src=x onerror=alert(1)>";
    const { url } = await start();
    const cb = await app.inject({ method: "GET", url: `/v1/auth/itch/callback?code=abc&state=${url.searchParams.get("state")}` });
    expect(cb.body).not.toContain("<img");
    itchUser.display_name = "Cool Dev";
  });

  it("expires logins", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { pollId } = await start();
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    expect((await poll(pollId)).statusCode).toBe(404);
    vi.useRealTimers();
  });
});

describe("linking accounts", () => {
  const device = "device-aaaaaaaaaaaaaaaa";
  type Login = { token: string; player: { id: string } };
  const auth = (l: Login) => ({ authorization: `Bearer ${l.token}` });
  const guest = async (deviceId = device) =>
    (await app.inject({ method: "POST", url: "/v1/auth/guest", payload: { deviceId } })).json() as Login;
  /** Runs one itch login or link and returns what the game's poll gets. */
  async function itch(player?: Login, body?: object) {
    const res = await app.inject({ method: "POST", url: "/v1/auth/itch/start", headers: player ? auth(player) : {}, payload: body });
    const { authorizeUrl, pollId } = res.json() as { authorizeUrl: string; pollId: string };
    await app.inject({ method: "GET", url: `/v1/auth/itch/callback?code=abc&state=${new URL(authorizeUrl).searchParams.get("state")}` });
    return (await poll(pollId)).json() as Login & { status: string };
  }
  const me = async (l: Login) => (await app.inject({ method: "GET", url: "/v1/me", headers: auth(l) })).json();
  const unlink = (l: Login, payload?: object) => app.inject({ method: "DELETE", url: "/v1/me/identities/itch", headers: auth(l), payload });
  const score = (l: Login, value: number) => app.inject({ method: "POST", url: "/v1/leaderboards/main/scores", headers: auth(l), payload: { score: value } });
  const save = (l: Login, slot: string, data: string) => app.inject({ method: "PUT", url: `/v1/saves/${slot}`, headers: auth(l), payload: { data } });
  const load = async (l: Login, slot: string) => (await app.inject({ method: "GET", url: `/v1/saves/${slot}`, headers: auth(l) })).json().data;

  it("needs a signed-in player", async () => {
    const res = await app.inject({ method: "POST", url: "/v1/auth/itch/start", payload: { link: true } });
    expect(res.statusCode).toBe(401);
  });

  it("links a guest in place, then unlinks back to the same guest", async () => {
    const g = await guest();
    const linked = await itch(g, { link: true });
    expect(linked).toMatchObject({ status: "done", player: { id: g.player.id } });
    expect(await me(linked)).toMatchObject({ linked: ["itch"] });
    expect((await itch()).player.id).toBe(g.player.id); // itch login on another device
    expect((await guest()).player.id).toBe(g.player.id);

    const after = await guest();
    expect((await unlink(after)).json()).toEqual({ linked: [] });
    expect((await guest()).player.id).toBe(g.player.id);
    expect((await unlink(await guest())).statusCode).toBe(404);
    expect((await itch()).player.id).not.toBe(g.player.id); // itch is a new player again
  });

  it("asks before merging, then keeps the best of both", async () => {
    const itchPlayer = await itch(); // played with itch first, on another device
    await score(itchPlayer, 500);
    await save(itchPlayer, "a", "from itch");
    const g = await guest();
    await score(g, 900);
    await save(g, "a", "from guest");
    await save(g, "b", "only guest");

    expect(await itch(g, { link: true })).toMatchObject({ status: "conflict" });
    expect(await me(g)).toMatchObject({ id: g.player.id, linked: [] });

    const merged = await itch(g, { link: true, merge: true });
    expect(merged).toMatchObject({ status: "done", player: { id: itchPlayer.player.id } });
    expect(await load(merged, "a")).toBe("from itch");
    expect(await load(merged, "b")).toBe("only guest");
    const board = (await app.inject({ method: "GET", url: "/v1/leaderboards/main" })).json() as { entries: { playerId: string; score: number }[] };
    expect(board.entries).toEqual([expect.objectContaining({ playerId: itchPlayer.player.id, score: 900 })]);
    expect((await guest()).player.id).toBe(itchPlayer.player.id); // the device moved with the progress
  });

  it("needs a device before unlinking an account made through itch", async () => {
    const player = await itch();
    expect((await unlink(player)).json().error).toBe("device_required");
    await guest("device-bbbbbbbbbbbbbbbb");
    expect((await unlink(player, { deviceId: "device-bbbbbbbbbbbbbbbb" })).json().error).toBe("device_in_use");
    expect((await unlink(player, { deviceId: device })).statusCode).toBe(200);
    expect((await guest()).player.id).toBe(player.player.id);
  });
});
