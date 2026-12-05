import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { type Config, loadConfig } from "../src/config.js";

const ROOT = join(import.meta.dirname, "..");

beforeAll(() => {
  // The route serves website/dist; build it once if a fresh checkout has not run `npm run build` yet.
  if (!existsSync(join(ROOT, "website", "dist", "index.html"))) {
    execFileSync(process.execPath, [join(ROOT, "website", "functions", "build.js")], { stdio: "pipe" });
  }
});

function config(overrides: Partial<Config> = {}): Config {
  return loadConfig(
    { JWT_SECRET: "test-secret", ADMIN_KEY: "test-admin-setup-key", NODE_ENV: "test", PUBLIC_URL: "https://api.example.com" },
    { databasePath: ":memory:", ...overrides },
  );
}

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe("landing page config", () => {
  const env = { JWT_SECRET: "x", NODE_ENV: "test" };
  it("defaults to on in hosted mode and off in self-host mode", () => {
    expect(loadConfig({ ...env, HOSTED_MODE: "true" }).landingEnabled).toBe(true);
    expect(loadConfig({ ...env }).landingEnabled).toBe(false);
  });
  it("LANDING_ENABLED overrides the default both ways", () => {
    expect(loadConfig({ ...env, LANDING_ENABLED: "true" }).landingEnabled).toBe(true);
    expect(loadConfig({ ...env, HOSTED_MODE: "true", LANDING_ENABLED: "false" }).landingEnabled).toBe(false);
  });
});

describe("website at / (LANDING_ENABLED=true)", () => {
  const on = () => buildApp(config({ hostedMode: true, landingEnabled: true }));

  it("serves the home page with strict headers and the developer links", async () => {
    app = await on();
    const res = await app.inject("/");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    const csp = String(res.headers["content-security-policy"]);
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers["cache-control"]).toBe("no-cache");
    expect(res.body).toContain("Developer login");
    expect(res.body).toContain("Register as a developer");
    expect(res.body).toContain('href="/portal/#/login"');
    expect(res.body).not.toContain("/admin/");
  });

  it("serves page URLs, redirects the no-slash form, and caches versioned assets for a year", async () => {
    app = await on();
    expect((await app.inject("/features/")).statusCode).toBe(200);
    expect((await app.inject("/tutorials/deploy-backend/")).statusCode).toBe(200);
    const redirect = await app.inject("/features");
    expect(redirect.statusCode).toBe(302);
    expect(redirect.headers.location).toBe("/features/");

    const home = (await app.inject("/")).body;
    const css = /href="(\/css\/site\.css\?v=[0-9a-f]+)"/.exec(home)?.[1];
    expect(css).toBeTruthy();
    const asset = await app.inject(css!);
    expect(asset.statusCode).toBe(200);
    expect(asset.headers["content-type"]).toContain("text/css");
    expect(asset.headers["cache-control"]).toContain("immutable");
    const again = await app.inject({ url: css!, headers: { "if-none-match": String(asset.headers.etag) } });
    expect(again.statusCode).toBe(304);
    expect(String((await app.inject("/favicon.svg")).headers["cache-control"])).toBe("public, max-age=3600");
  });

  it("answers unknown paths with 404 and never lists directories", async () => {
    app = await on();
    for (const url of ["/nope", "/nope/", "/nope.html", "/css/", "/css", "/js", "/assets/", "/tutorials/missing/"]) {
      const res = await app.inject(url);
      expect(res.statusCode, url).toBe(404);
      expect(res.body, url).not.toContain("site.css</a>");
      expect(res.headers["content-security-policy"], url).toBeTruthy();
    }
    expect((await app.inject("/nope")).body).toContain("Page not found");
  });

  it("is path traversal safe", async () => {
    app = await on();
    for (const url of [
      "/../package.json",
      "/..%2fpackage.json",
      "/%2e%2e/package.json",
      "/%2e%2e%2f%2e%2e%2fpackage.json",
      "/..%5cpackage.json",
      "/css/..%2f..%2f..%2fpackage.json",
      "/css/%2e%2e/%2e%2e/package.json",
      "/.env",
      "/.git/config",
      "/%00",
      "/index.html%00.png",
    ]) {
      const res = await app.inject(url);
      expect([400, 404], url).toContain(res.statusCode);
      expect(res.body, url).not.toContain("osswasm-backend");
    }
  });

  it("does not shadow the API, dashboard, portal, relay or health routes", async () => {
    app = await on();
    const health = await app.inject("/health");
    expect(health.statusCode).toBe(200);
    expect(health.json().ok).toBe(true);

    const api = await app.inject("/v1/does-not-exist");
    expect(api.statusCode).toBeGreaterThanOrEqual(400); // whatever the API answered before the site existed
    expect(api.statusCode).toBeLessThan(500);
    expect(api.headers["content-type"]).toContain("application/json");
    expect(api.body).not.toContain("<html");

    const udp = await app.inject("/udp");
    expect(udp.headers["content-type"] ?? "").not.toContain("text/html");

    const portal = await app.inject("/portal/");
    expect(portal.statusCode).toBe(200);
    expect(portal.headers["content-security-policy"]).toContain("default-src 'none'");

    const admin = await app.inject("/admin/");
    expect(admin.statusCode).toBe(200);
    expect(admin.headers["content-security-policy"]).toContain("default-src 'none'");

    const game = await app.inject("/g/some-game/whatever");
    expect(game.headers["content-type"] ?? "").not.toContain("text/html");
  });

  it("only answers GET and HEAD", async () => {
    app = await on();
    expect((await app.inject({ method: "HEAD", url: "/" })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/" })).statusCode).toBe(404);
  });
});

describe("website off (LANDING_ENABLED=false)", () => {
  it("serves nothing from the site and leaves / as before", async () => {
    app = await buildApp(config({ hostedMode: true, landingEnabled: false }));
    for (const url of ["/", "/features/", "/css/site.css", "/favicon.svg", "/robots.txt"]) {
      const res = await app.inject(url);
      expect(res.statusCode, url).toBe(404);
      expect(res.body, url).not.toContain("OSS WASM");
      expect(res.headers["content-security-policy"], url).toBeUndefined();
    }
    expect((await app.inject("/portal/")).statusCode).toBe(200);
    expect((await app.inject("/health")).statusCode).toBe(200);
  });

  it("is off by default in self-host mode", async () => {
    app = await buildApp(config());
    expect((await app.inject("/")).statusCode).toBe(404);
  });
});
