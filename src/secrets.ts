import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { safeEqual, sha256 } from "./auth.js";
import { type Db, now } from "./db.js";

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keylen: number, options: object) => Promise<Buffer>;

// ---- API keys ------------------------------------------------------------------------------------------------

export type KeyKind = "server" | "dev" | "build" | "install";

const PREFIX: Record<KeyKind, string> = { server: "oss_srv_", dev: "oss_dev_", build: "oss_bld_", install: "oss_ins_" };
const KEY_SHAPE = /^oss_(srv|dev|bld|ins)_[A-Za-z0-9_-]{43}$/;

export interface GeneratedKey {
  /** The full secret. Only ever returned to the caller once. */
  secret: string;
  /** First 8 characters of the random part: shown in lists so a developer can tell keys apart. */
  prefix: string;
  /** SHA-256 hex of the secret: the only thing stored. */
  hash: string;
}

/** 32 random bytes, base64url (43 characters), with a readable prefix so secret scanners catch leaks. */
export function generateKey(kind: KeyKind): GeneratedKey {
  const random = randomBytes(32).toString("base64url");
  const secret = PREFIX[kind] + random;
  return { secret, prefix: random.slice(0, 8), hash: sha256(secret) };
}

export interface KeyRow {
  id: string;
  game_id: string;
  kind: "server" | "dev" | "build";
  name: string;
  prefix: string;
  key_hash: string;
  created_at: number;
  expires_at: number | null;
  revoked_at: number | null;
  last_used_at: number | null;
}

export const isActive = (row: KeyRow, t = now()) => row.revoked_at === null && (row.expires_at === null || row.expires_at > t);

/** Finds the key row for a presented secret of the wanted kind, or undefined (also when revoked or expired). */
export function lookupKey(db: Db, secret: string | undefined, kind: KeyRow["kind"]): KeyRow | undefined {
  if (!secret || !KEY_SHAPE.test(secret) || !secret.startsWith(PREFIX[kind])) return undefined;
  const hash = sha256(secret);
  const row = db.prepare("SELECT * FROM api_keys WHERE key_hash = ?").get(hash) as KeyRow | undefined;
  if (!row || row.kind !== kind || !safeEqual(row.key_hash, hash)) return undefined;
  return isActive(row) ? row : undefined;
}

/** Records use, at most once a minute per key so reads don't turn into writes. */
export function touchKey(db: Db, row: KeyRow): void {
  const t = now();
  if (row.last_used_at === null || t - row.last_used_at > 60_000) {
    db.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").run(t, row.id);
    row.last_used_at = t;
  }
}

/**
 * Hosted mode: a server stays valid while the key that registered it is not revoked. An expired key does not matter
 * (that is the rotation overlap: servers keep running, only new registrations need the new key).
 */
export function serverKeyOk(db: Db, hosted: boolean, keyId: string | null): boolean {
  if (!hosted || !keyId) return true;
  const key = db.prepare("SELECT revoked_at FROM api_keys WHERE id = ?").get(keyId) as { revoked_at: number | null } | undefined;
  return !!key && key.revoked_at === null;
}

// ---- passwords (scrypt, salted, constant-time verify) --------------------------------------------------------

const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 32;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !n || !r || !p || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64url");
  const actual = await scryptAsync(password, Buffer.from(salt, "base64url"), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Used for unknown emails so a login attempt takes the same time whether or not the account exists. */
let dummyHash: Promise<string> | undefined;
export async function burnPasswordTime(password: string): Promise<void> {
  dummyHash ??= hashPassword("not-a-real-password");
  await verifyPassword(password, await dummyHash);
}
