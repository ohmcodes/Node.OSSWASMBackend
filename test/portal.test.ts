import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { type Config, loadConfig } from "../src/config.js";

const PORTAL = join(import.meta.dirname, "..", "public", "portal");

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

describe("developer portal files", () => {
  it("serves the page and assets with the strict CSP and no caching", async () => {
    app = await buildApp(config({ hostedMode: true }));
    for (const [url, type] of [
      ["/portal/", "text/html"],
      ["/portal/index.html", "text/html"],
      ["/portal/portal.js", "text/javascript"],
      ["/portal/portal.css", "text/css"],
    ] as const) {
      const res = await app.inject({ url });
      expect(res.statusCode, url).toBe(200);
      expect(String(res.headers["content-type"])).toContain(type);
      expect(res.headers["content-security-policy"]).toContain("script-src 'self'");
      expect(res.headers["content-security-policy"]).toContain("default-src 'none'");
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.headers["x-frame-options"]).toBe("DENY");
    }
    expect((await app.inject({ url: "/portal" })).statusCode).toBe(302);
  });

  it("the shared dashboard design files the page links to are served", async () => {
    app = await buildApp(config());
    expect((await app.inject({ url: "/admin/css/dashboard.css" })).statusCode).toBe(200);
    expect((await app.inject({ url: "/admin/js/theme.js" })).statusCode).toBe(200);
    const table = await app.inject({ url: "/admin/js/table.js" });
    expect(table.statusCode).toBe(200);
    expect(table.headers["content-security-policy"]).toContain("script-src 'self'");
  });

  it("does not serve anything outside the portal folder or unknown types", async () => {
    app = await buildApp(config());
    expect((await app.inject({ url: "/portal/..%2Fcss/dashboard.css" })).statusCode).toBe(404);
    expect((await app.inject({ url: "/portal/nope.txt" })).statusCode).toBe(404);
    expect((await app.inject({ url: "/portal/missing.js" })).statusCode).toBe(404);
  });
});

describe("developer portal source rules", () => {
  const html = readFileSync(join(PORTAL, "index.html"), "utf8");
  const js = readFileSync(join(PORTAL, "portal.js"), "utf8");
  const css = readFileSync(join(PORTAL, "portal.css"), "utf8");

  it("has no inline script, inline style or event-handler attributes", () => {
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    expect(html).not.toMatch(/<style[\s>]/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/javascript:/i);
  });

  it("has no external URLs", () => {
    for (const [name, text] of [["html", html], ["js", js], ["css", css]] as const) {
      const external = (text.match(/(?:https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}/gi) ?? []).filter((u) => !u.includes("www.w3.org"));
      expect(external, name).toEqual([]);
    }
    expect(html).not.toMatch(/(src|href)\s*=\s*"(https?:)?\/\//i);
  });

  it("never writes markup from data", () => {
    expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
    expect(js).not.toMatch(/localStorage\.setItem\(\s*TOKEN_KEY/); // the session token never goes to localStorage
    expect(js).not.toMatch(/console\./); // secrets are never logged
    expect(js).not.toMatch(/location\.(hash|search)\s*=\s*[^;]*key/i);
  });

  it("links the shared table helper and only same-origin scripts", () => {
    expect(html).toContain('src="../admin/js/table.js"');
    expect(html).toContain('src="portal.js"');
    const srcs = [...html.matchAll(/<script[^>]*src="([^"]+)"/gi)].map((m) => m[1]);
    for (const src of srcs) expect(src).toMatch(/^(\.\.\/admin\/js\/|portal\.js)/);
    expect(html.indexOf("table.js")).toBeLessThan(html.indexOf("portal.js"));
  });

  it("has the game manager tabs, password screens and permanent key delete", () => {
    for (const tab of ["overview", "players", "servers", "clients", "keys", "audit", "danger"]) expect(js).toContain(`["${tab}"`);
    expect(js).toContain("?permanent=true");
    expect(js).toContain("/v1/dev/password-reset");
    expect(js).toContain('"/v1/dev/password"');
    expect(js).toContain("#/reset");
    expect(js).toMatch(/OSSTable\.create/);
    expect(js).toMatch(/clearInterval/); // refresh timers are stopped when leaving a tab
    expect(js).toContain("\"unban\"");
  });

  it("forms and dialogs keep one control height, wrap tabs and scroll tables inside their box", () => {
    expect(css).toMatch(/\.fld input:not\(\[type=checkbox\]\), \.fld select \{[^}]*height: 40px/);
    expect(css).toMatch(/\.gtabs \{[^}]*overflow-x: auto/);
    expect(css).toContain("select option");
    expect(css).not.toMatch(/\.keyform input/); // the old rule that fought the shared field style
  });

  it("only has the expected files", () => {
    expect(readdirSync(PORTAL).sort()).toEqual(["index.html", "portal.css", "portal.js"]);
  });
});

describe("GET /v1/dev/info", () => {
  it("self-host: says it is not hosted, nothing else", async () => {
    app = await buildApp(config());
    const res = await app.inject({ url: "/v1/dev/info" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ hosted: false });
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("hosted: says it is hosted with the public host name, no secrets, no game id needed", async () => {
    app = await buildApp(config({ hostedMode: true }));
    const res = await app.inject({ url: "/v1/dev/info" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ hosted: true, name: "api.example.com" });
    expect(res.body).not.toMatch(/secret|test-admin|password|hash/i);
  });

  it("is rate limited", async () => {
    app = await buildApp(config({ hostedMode: true }));
    let last = 200;
    for (let i = 0; i < 61; i++) last = (await app.inject({ url: "/v1/dev/info" })).statusCode;
    expect(last).toBe(429);
  });
});
