import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";

export interface PlayerClaims {
  typ: "player";
  sub: string;
  name: string;
  /** Game the token was issued for. Missing on tokens from before game scoping (treated as "default", self-host only). */
  gid?: string;
}

export interface JoinTicketClaims {
  typ: "join";
  sub: string;
  name: string;
  sid: string;
  jti: string;
  gid?: string;
}

/** Developer portal tokens (hosted mode). */
export interface DeveloperClaims {
  typ: "dev";
  sub: string;
  /** Session version: a password change or reset bumps developers.token_version, which ends every older session. Missing = 0. */
  ver?: number;
}

/** Admin dashboard tokens: challenge (key accepted, code pending), enroll (key accepted, 2FA not set up), session. */
export interface AdminClaims {
  typ: "admin-challenge" | "admin-enroll" | "admin";
  sub: "admin";
}

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: PlayerClaims | JoinTicketClaims | AdminClaims | DeveloperClaims;
    user: PlayerClaims;
  }
}

declare module "fastify" {
  interface FastifyRequest {
    /** Set by requireServer: the authenticated dedicated server id. */
    serverId?: string;
  }
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("hex");
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Game a token was issued for. Pre-scoping tokens count as "default" in self-host mode only. */
export function claimsGame(claims: { gid?: string }, hosted: boolean): string | undefined {
  return claims.gid ?? (hosted ? undefined : "default");
}

/**
 * Verifies the bearer token and that it was issued for the game of this request.
 * Returns the claims, or undefined when the token is missing, invalid, of another type or of another game.
 */
export async function playerClaims(request: FastifyRequest): Promise<PlayerClaims | undefined> {
  try {
    const claims = await request.jwtVerify<PlayerClaims | JoinTicketClaims>();
    if (claims.typ !== "player") return undefined;
    const { config, db } = request.server;
    if (claimsGame(claims, config.hostedMode) !== request.gameId) return undefined;
    // Hosted: a deleted player's token stops working at once instead of living out its hour.
    // A banned player's token stops working the same way.
    if (config.hostedMode && !db.prepare("SELECT 1 FROM players WHERE game_id = ? AND id = ? AND banned_at IS NULL").get(request.gameId, claims.sub)) return undefined;
    return claims;
  } catch {
    return undefined;
  }
}

/** preHandler: requires "Authorization: Bearer <player token>" issued for the game of this request. */
export async function requirePlayer(request: FastifyRequest, reply: FastifyReply) {
  const claims = await playerClaims(request);
  if (!claims) return reply.code(401).send({ error: "unauthorized", message: "A valid player token is required." });
  request.user = claims;
}

export function serverTokenHeader(request: FastifyRequest): string | undefined {
  const value = request.headers["x-server-token"];
  return typeof value === "string" && value ? value : undefined;
}

export function serverKeyHeader(request: FastifyRequest): string | undefined {
  const value = request.headers["x-server-key"];
  return typeof value === "string" && value ? value : undefined;
}
