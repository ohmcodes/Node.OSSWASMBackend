import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { type Config, loadConfig } from "../src/config.js";
import { STEP_SECONDS, base32Decode, base32Encode, hotp, verifyTotp } from "../src/totp.js";

const SERVER_KEY = "test-server-key";
const ADMIN_KEY = "test-admin-setup-key";

function testConfig(overrides: Partial<Config> = {}, env: Record<string, string> = {}): Config {
  return loadConfig(
    { JWT_SECRET: "test-secret", SERVER_KEYS: SERVER_KEY, ADMIN_KEY, NODE_ENV: "test", ...env },
    { databasePath: ":memory:", serverTtl: 30, ...overrides },
  );
}

let app: FastifyInstance;
const step = () => Math.floor(Date.now() / 1000 / STEP_SECONDS);

async function post(url: string, payload: unknown, token?: string) {
  return app.inject({ method: "POST", url, payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : {} });
}
async function get(url: string, token?: string) {
  return app.inject({ method: "GET", url, headers: token ? { authorization: `Bearer ${token}` } : {} });
}

/** Key -> enroll -> first code. Returns the session token, the secret and the recovery codes. */
async function enroll() {
  const login = await post("/v1/admin/login", { key: ADMIN_KEY });
  expect(login.statusCode).toBe(200);
  const { step: next, enrollToken } = login.json() as { step: string; enrollToken: string };
  expect(next).toBe("enroll");
  const setup = await get("/v1/admin/2fa/setup", enrollToken);
  expect(setup.statusCode).toBe(200);
  const { secret, uri } = setup.json() as { secret: string; uri: string };
  expect(uri).toContain(`secret=${secret}`);
  const enable = await post("/v1/admin/2fa/enable", { code: hotp(secret, step()) }, enrollToken);
  expect(enable.statusCode).toBe(200);
  const body = enable.json() as { token: string; recoveryCodes: string[] };
  return { secret, ...body };
}

beforeEach(async () => {
  app = await buildApp(testConfig());
});
afterEach(async () => {
  await app.close();
});

describe("totp", () => {
  it("matches the RFC 6238 SHA-1 test vector", () => {
    const secret = base32Encode(Buffer.from("12345678901234567890"));
    expect(hotp(secret, Math.floor(59 / 30))).toBe("287082"); // RFC 4226/6238 appendix value for T=59 (last 6 digits)
    expect(base32Decode(secret).toString()).toBe("12345678901234567890");
  });
  it("rejects a reused step", () => {
    const secret = base32Encode(Buffer.from("12345678901234567890"));
    const t = 59_000;
    const first = verifyTotp(secret, "287082", t, 0);
    expect(first).toBe(1);
    expect(verifyTotp(secret, "287082", t, first as number)).toBeNull();
  });
});

describe("admin sign in", () => {
  it("is disabled without ADMIN_KEY", async () => {
    await app.close();
    app = await buildApp(testConfig({ adminKey: "" }));
    const res = await post("/v1/admin/login", { key: "anything" });
    expect(res.statusCode).toBe(503);
    expect((await get("/v1/admin/ping")).statusCode).toBe(503);
  });

  it("rejects a wrong key and an API call without a session", async () => {
    expect((await post("/v1/admin/login", { key: "nope" })).statusCode).toBe(401);
    expect((await get("/v1/admin/overview")).statusCode).toBe(401);
    expect((await get("/v1/admin/overview", "garbage")).statusCode).toBe(401);
  });

  it("the key alone never opens the API", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/admin/overview", headers: { "x-admin-key": ADMIN_KEY } });
    expect(res.statusCode).toBe(401);
  });

  it("first login enrolls an authenticator, later logins need the code", async () => {
    const { secret, token, recoveryCodes } = await enroll();
    expect(recoveryCodes).toHaveLength(8);
    expect((await get("/v1/admin/ping", token)).statusCode).toBe(200);

    // Enrollment is closed now.
    const again = await post("/v1/admin/login", { key: ADMIN_KEY });
    const { step: next, challenge } = again.json() as { step: string; challenge: string };
    expect(next).toBe("code");
    expect((await get("/v1/admin/2fa/setup", challenge)).statusCode).toBe(401); // wrong token type

    // Wrong code, then the next time step's code (the current one was used while enrolling).
    expect((await post("/v1/admin/verify", { code: "000000" }, challenge)).statusCode).toBe(401);
    const ok = await post("/v1/admin/verify", { code: hotp(secret, step() + 1) }, challenge);
    expect(ok.statusCode).toBe(200);
    expect((await get("/v1/admin/ping", (ok.json() as { token: string }).token)).statusCode).toBe(200);

    // The same code cannot be replayed.
    const replay = await post("/v1/admin/verify", { code: hotp(secret, step() + 1) }, challenge);
    expect(replay.statusCode).toBe(401);
  });

  it("a challenge or enroll token is not a session", async () => {
    await enroll();
    const { challenge } = (await post("/v1/admin/login", { key: ADMIN_KEY })).json() as { challenge: string };
    expect((await get("/v1/admin/overview", challenge)).statusCode).toBe(401);
  });

  it("recovery codes work once", async () => {
    const { recoveryCodes } = await enroll();
    const code = recoveryCodes[0] as string;
    const first = (await post("/v1/admin/login", { key: ADMIN_KEY })).json() as { challenge: string };
    const ok = await post("/v1/admin/verify", { code }, first.challenge);
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { recoveryLeft: number }).recoveryLeft).toBe(7);
    const second = (await post("/v1/admin/login", { key: ADMIN_KEY })).json() as { challenge: string };
    expect((await post("/v1/admin/verify", { code }, second.challenge)).statusCode).toBe(401);
  });

  it("locks an IP out after repeated failures", async () => {
    for (let i = 0; i < 10; i++) expect((await post("/v1/admin/login", { key: "wrong" })).statusCode).toBe(401);
    expect((await post("/v1/admin/login", { key: ADMIN_KEY })).statusCode).toBe(429);
  });

  it("ADMIN_RESET_2FA clears the authenticator on startup", async () => {
    const dir = await import("node:fs").then((fs) => fs.mkdtempSync(`${process.env.TEMP ?? "/tmp"}/oss-admin-`));
    const databasePath = `${dir}/t.db`;
    await app.close();
    app = await buildApp(testConfig({ databasePath }));
    await enroll();
    await app.close();
    app = await buildApp(testConfig({ databasePath }));
    expect(((await post("/v1/admin/login", { key: ADMIN_KEY })).json() as { step: string }).step).toBe("code");
    await app.close();
    app = await buildApp(testConfig({ databasePath, adminReset2fa: true }));
    expect(((await post("/v1/admin/login", { key: ADMIN_KEY })).json() as { step: string }).step).toBe("enroll");
  });
});

describe("admin data", () => {
  async function registerServer(body: Record<string, unknown> = {}) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/servers/register",
      headers: { "x-server-key": SERVER_KEY },
      payload: { name: "EU #1", version: "1.0", connectUrl: "203.0.113.5:7777", maxPlayers: 8, players: 3, ...body },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { serverId: string };
  }

  it("overview lists servers, players and system info", async () => {
    const { token } = await enroll();
    const { serverId } = await registerServer();
    await app.inject({ method: "POST", url: "/v1/auth/guest", payload: { deviceId: "device-0123456789abcdef" } });
    const res = await get("/v1/admin/overview", token);
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      servers: { id: string; alive: boolean; players: number; connectUrl: string }[];
      players: { total: number };
      system: { cpuCount: number; memTotal: number };
      relay: { connections: number };
    };
    expect(body.servers.map((s) => s.id)).toContain(serverId);
    expect(body.servers[0]).toMatchObject({ alive: true, players: 3, connectUrl: "203.0.113.5:7777" });
    expect(JSON.stringify(body)).not.toContain("token_hash");
    expect(body.players.total).toBe(1);
    expect(body.system.cpuCount).toBeGreaterThan(0);
    expect(body.relay.connections).toBe(0);
  });

  it("metrics returns samples and honours ?since", async () => {
    const { token } = await enroll();
    const res = await get("/v1/admin/metrics", token);
    const body = res.json() as { samples: { t: number; hostMemUsed: number }[] };
    expect(body.samples.length).toBeGreaterThan(0);
    const later = await get(`/v1/admin/metrics?since=${Date.now() + 1000}`, token);
    expect((later.json() as { samples: unknown[] }).samples).toHaveLength(0);
  });

  it("removes a server", async () => {
    const { token } = await enroll();
    const { serverId } = await registerServer();
    expect((await app.inject({ method: "DELETE", url: `/v1/admin/servers/${serverId}` })).statusCode).toBe(401);
    const del = await app.inject({ method: "DELETE", url: `/v1/admin/servers/${serverId}`, headers: { authorization: `Bearer ${token}` } });
    expect(del.statusCode).toBe(200);
    expect((await get(`/v1/servers/${serverId}`)).statusCode).toBe(404);
    const again = await app.inject({ method: "DELETE", url: `/v1/admin/servers/${serverId}`, headers: { authorization: `Bearer ${token}` } });
    expect(again.statusCode).toBe(404);
  });
});

describe("dashboard files", () => {
  it("serves the page with a strict CSP and blocks traversal", async () => {
    const page = await get("/admin/");
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-type"]).toContain("text/html");
    expect(page.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(page.body).not.toMatch(/<script(?![^>]*\ssrc=)/); // no inline scripts
    expect((await get("/admin")).statusCode).toBe(302);
    expect((await get("/admin/js/app.js")).statusCode).toBe(200);
    expect((await get("/admin/css/dashboard.css")).headers["content-type"]).toContain("text/css");
    expect((await get("/admin/../package.json")).statusCode).toBe(404);
    expect((await get("/admin/%2e%2e/package.json")).statusCode).toBe(404);
    expect((await get("/admin/js/nope.js")).statusCode).toBe(404);    expect((await get("/admin/..%5Cpackage.json")).statusCode).toBe(404);
  });
});

describe("dashboard files: developers area", () => {
  const publicDir = join(process.cwd(), "public");
  const files = ["index.html", "js/app.js", "js/table.js", "js/theme.js", "css/dashboard.css"];

  it("serves the developers code with the unchanged CSP", async () => {
    const page = await get("/admin/");
    expect(page.headers["content-security-policy"]).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
        "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
    expect(page.headers["content-security-policy"]).toContain("script-src 'self'; style-src 'self'");
    expect(page.headers["content-security-policy"]).not.toContain("unsafe-inline");
    expect(page.body).toContain('data-view="developers"');
    const js = await get("/admin/js/app.js");
    expect(js.statusCode).toBe(200);
    expect(js.body).toContain("/v1/admin/developers");
    expect(js.body).toContain("/v1/admin/audit");
  });

  it("index.html has no inline script, inline style or style attributes", () => {
    const html = readFileSync(join(publicDir, "index.html"), "utf8");
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)/);
    expect(html).not.toMatch(/<style[\s>]/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
  });

  it("the dashboard never uses innerHTML and public/ has no external URLs", () => {
    for (const f of files) {
      const text = readFileSync(join(publicDir, f), "utf8");
      expect(text, f).not.toMatch(/https?:\/\/(?!www\.w3\.org\/)/);
      if (f === "js/app.js" || f === "js/table.js") expect(text).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    }
  });
});
