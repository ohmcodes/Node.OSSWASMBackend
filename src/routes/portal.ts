import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { FastifyInstance } from "fastify";
import { MIME, PUBLIC_DIR, SECURITY_HEADERS } from "./admin.js";

/**
 * Developer portal: static files in public/portal served under /portal/ (same strict CSP as the dashboard, never cached),
 * plus a tiny public endpoint the page asks first so a self-hosted backend can say "no developer accounts here".
 * The page itself talks to the /v1/dev/* API, which exists only in hosted mode.
 */

const PORTAL_DIR = resolve(join(PUBLIC_DIR, "portal"));

export default async function portalRoutes(app: FastifyInstance) {
  const { config } = app;

  app.get("/portal", async (_request, reply) => reply.redirect("/portal/", 302));

  app.get<{ Params: { "*": string } }>("/portal/*", async (request, reply) => {
    const rel = request.params["*"] || "index.html";
    const file = resolve(join(PORTAL_DIR, normalize(rel.endsWith("/") ? `${rel}index.html` : rel)));
    const type = MIME[extname(file).toLowerCase()];
    if (!type || !file.startsWith(PORTAL_DIR + sep)) return reply.code(404).send({ error: "not_found" });
    try {
      const body = await readFile(file);
      return reply.headers({ ...SECURITY_HEADERS, "cache-control": "no-store", "content-type": type }).send(body);
    } catch {
      return reply.code(404).send({ error: "not_found" });
    }
  });

  /** Public, no secrets: lets the portal page tell hosted mode from self-host. */
  app.get("/v1/dev/info", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (_request, reply) => {
    reply.header("cache-control", "no-store");
    if (!config.hostedMode) return { hosted: false };
    let name = "OSS WASM";
    try {
      name = new URL(config.publicUrl).host || name;
    } catch {
      /* keep the default */
    }
    return { hosted: true, name };
  });
}
