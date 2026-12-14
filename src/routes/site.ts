import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/**
 * The public website (landing page, features, downloads, tutorials, changelog) served at "/".
 * Built from /website by `npm run site:build` into website/dist and shipped read-only in the image.
 * On only when LANDING_ENABLED=true (default: on in hosted mode, off in self-host mode); when off nothing here is
 * registered and "/" behaves exactly as before.
 * Never shadows the API: reserved prefixes fall through to the normal not-found answer. Only known file types are
 * served, dot-files and anything outside the site folder are 404, and there are no directory listings.
 */

export const SITE_DIR = resolve(fileURLToPath(new URL("../../website/dist/", import.meta.url)));

/** Top-level paths owned by the API, the dashboard, the portal and the relay. The site never answers these. */
const RESERVED = /^\/(v1|admin|portal|leaderboards|public|g|udp|health)(\/|$)/;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

export const SITE_HEADERS = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https:; media-src 'self' https:; " +
    "connect-src 'self'; frame-src https://www.youtube-nocookie.com https://itch.io; object-src 'none'; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

export default async function siteRoutes(app: FastifyInstance) {
  if (!existsSync(join(SITE_DIR, "index.html"))) {
    app.log.warn("LANDING_ENABLED is on but website/dist is missing (run `npm run site:build`): the landing page is off.");
    return;
  }

  const send = async (request: FastifyRequest, reply: FastifyReply, file: string, status = 200) => {
    const type = TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
    const body = await readFile(file);
    const etag = `"${createHash("sha1").update(body).digest("hex").slice(0, 20)}"`;
    const versioned = /^v=[0-9a-f]{6,}$/.test(new URL(request.url, "http://x").search.slice(1));
    const cache = type.startsWith("text/html") ? "no-cache" : versioned ? "public, max-age=31536000, immutable" : "public, max-age=3600";
    reply.headers({ ...SITE_HEADERS, "content-type": type, "cache-control": cache, etag });
    if (status === 200 && request.headers["if-none-match"] === etag) return reply.code(304).send();
    return reply.code(status).send(body);
  };

  const notFound = async (request: FastifyRequest, reply: FastifyReply) => {
    const page = join(SITE_DIR, "404.html");
    if (isFile(page)) return send(request, reply, page, 404);
    return reply.headers(SITE_HEADERS).code(404).send({ error: "not_found" });
  };

  const handle = async (request: FastifyRequest, reply: FastifyReply) => {
    const path = new URL(request.url, "http://x").pathname;
    if (RESERVED.test(path)) return reply.callNotFound();

    const rel = (request.params as { "*"?: string })["*"] ?? "";
    if (rel.includes("\0") || rel.includes("\\") || rel.split("/").some((part) => part === ".." || part.startsWith("."))) {
      return notFound(request, reply);
    }
    const target = resolve(join(SITE_DIR, normalize(rel === "" || rel.endsWith("/") ? `${rel}index.html` : rel)));
    if (!target.startsWith(SITE_DIR + sep)) return notFound(request, reply);

    if (extname(target) && TYPES[extname(target).toLowerCase()] && isFile(target)) return send(request, reply, target);
    // "/features" -> "/features/" (clean page URLs); anything else is a plain 404, never a listing.
    if (!extname(rel) && isFile(join(SITE_DIR, normalize(rel), "index.html"))) {
      const search = new URL(request.url, "http://x").search;
      return reply.redirect(`/${rel}/${search}`, 302);
    }
    return notFound(request, reply);
  };

  app.get("/", handle);
  app.get("/*", handle);
}
