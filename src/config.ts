import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";

export interface Config {
  host: string;
  port: number;
  production: boolean;
  /** Path to the SQLite file, or ":memory:" (tests). */
  databasePath: string;
  jwtSecret: string;
  /** Lifetime of a guest player token, in seconds. */
  playerTokenTtl: number;
  /** Keys a dedicated server must send (x-server-key) to register. */
  serverKeys: string[];
  /** Keys that may publish a game's achievement list (x-dev-key). Entries are "gameId@key" or just "key" (game "default"). */
  devKeys: string[];
  /** A server disappears from the list when it hasn't sent a heartbeat for this many seconds. */
  serverTtl: number;
  /** Lifetime of a join ticket, in seconds. */
  joinTicketTtl: number;
  /** Origin patterns allowed by CORS. "*" matches any characters, e.g. https://*.itch.zone */
  allowedOrigins: string[];
  /** Let players post their own scores (easy, but cheatable). Servers can always post. */
  clientScoreSubmit: boolean;
  maxSaveBytes: number;
  rateLimitPerMinute: number;
  /** Set when running behind Nginx Proxy Manager / Cloudflare Tunnel so client IPs are correct. */
  trustProxy: boolean;
  /** Public base URL of this backend (https://api.mygame.com). Used to build the itch.io redirect URI. */
  publicUrl: string;
  /** itch.io OAuth client id. Empty = itch.io login is off. No client secret exists (PKCE). */
  itchClientId: string;
  /** Redirect URI registered on the itch.io OAuth app. Default: <publicUrl>/v1/auth/itch/callback */
  itchRedirectUri: string;
  /** Key that unlocks the admin dashboard (/admin/) and /v1/admin/*. Empty = dashboard API is off. */
  adminKey: string;
  /** One-shot: true clears the admin's authenticator on startup (lost phone and recovery codes). Remove afterwards. */
  adminReset2fa: boolean;
  /** Overridable for tests / mirrors. */
  itchAuthorizeUrl: string;
  itchApiUrl: string;
  /** How long a started itch.io login may take, in seconds. */
  itchLoginTtl: number;
  /** Serve the WebSocket-to-UDP relay (/udp) that lets browser clients reach dedicated servers. */
  relayEnabled: boolean;
  /** Open relay connections allowed per client IP, and in total. */
  relayMaxPerIp: number;
  relayMaxTotal: number;
  /** Datagrams per second one relay connection may send before it is closed. */
  relayMaxPps: number;
  /** Extra IPv4 networks (CIDR) the relay may reach besides the registered servers. Normally empty. */
  relayAllow: string[];
  /** Serve the website (landing page, docs, downloads) at /. Default: on in hosted mode, off in self-host mode. */
  landingEnabled: boolean;
  /** Multi-tenant public backend: developer accounts, per-game keys and quotas. Off = classic self-host. */
  hostedMode: boolean;
  /** Games one approved developer may create (hosted mode). */
  devMaxGames: number;
  /** Developer signups allowed per IP per hour (hosted mode). */
  devSignupPerHour: number;
  /** Default per-game quotas (hosted mode only; the operator may override per game). */
  quotaMaxServers: number;
  quotaMaxPlayers: number;
  quotaMaxSaveBytesTotal: number;
  quotaRequestsPerMinute: number;
  /** Key the server runner sends (x-runner-key). Empty = managed servers ("Create game") are off. */
  runnerKey: string;
  /** Managed servers: rooms running at once, across all games. */
  roomMaxTotal: number;
  /** Close a room this long after its last player left. */
  roomIdleSeconds: number;
  /** Launch parameters of managed servers when neither the server nor its game has its own. */
  roomLaunchArgs: string;
  /** Close a room nobody ever joined after this long. */
  roomJoinTimeoutSeconds: number;
  /** Give up on a server that has not registered after this long. */
  roomStartTimeoutSeconds: number;
  /** Where uploaded server builds are stored. */
  buildsDir: string;
  maxBuildBytes: number;
}

export const DEFAULT_GAME_ID = "default";

/** "mygame@secret" -> { gameId: "mygame", key: "secret" }; "secret" -> game "default". */
export function splitKey(entry: string): { gameId: string; key: string } {
  const at = entry.indexOf("@");
  if (at > 0 && /^[A-Za-z0-9_.-]{1,64}$/.test(entry.slice(0, at))) {
    return { gameId: entry.slice(0, at), key: entry.slice(at + 1) };
  }
  return { gameId: DEFAULT_GAME_ID, key: entry };
}

export const DEFAULT_ALLOWED_ORIGINS = [
  "https://itch.io",
  "https://*.itch.io",
  "https://*.itch.zone",
  "https://*.hwcdn.net",
  "http://localhost:*",
  "http://127.0.0.1:*",
];

function list(value: string | undefined): string[] | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  return value.split(",").map((s) => s.trim()).filter(Boolean);
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function int(value: string | undefined, fallback: number): number {
  const n = value ? Number.parseInt(value, 10) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
  const production = env.NODE_ENV === "production";
  const warnings: string[] = [];

  let jwtSecret = env.JWT_SECRET ?? "";
  if (!jwtSecret) {
    if (production) throw new Error("JWT_SECRET must be set when NODE_ENV=production");
    jwtSecret = randomBytes(32).toString("hex");
    warnings.push("JWT_SECRET not set: using a random secret, player tokens reset on restart.");
  }

  const hosted = overrides.hostedMode ?? bool(env.HOSTED_MODE, false);

  let serverKeys = list(env.SERVER_KEYS) ?? [];
  if (hosted) {
    if (serverKeys.length > 0) warnings.push("HOSTED_MODE is on: SERVER_KEYS is ignored, servers use per-game keys from the database.");
    serverKeys = [];
  } else if (serverKeys.length === 0) {
    if (production) throw new Error("SERVER_KEYS must be set when NODE_ENV=production");
    serverKeys = ["dev-server-key"];
    warnings.push('SERVER_KEYS not set: dedicated servers can register with "dev-server-key".');
  }

  let devKeys = list(env.DEV_KEYS) ?? [];
  if (hosted) {
    devKeys = [];
  } else if (devKeys.length === 0 && !production) {
    devKeys = ["dev-dev-key"];
    warnings.push('DEV_KEYS not set: achievements can be published with "dev-dev-key".');
  }

  let adminKey = (env.ADMIN_KEY ?? "").trim();
  if (!adminKey && !production) {
    adminKey = "dev-admin-key";
    warnings.push('ADMIN_KEY not set: the dashboard at /admin/ accepts "dev-admin-key".');
  } else if (!adminKey) {
    warnings.push(
      hosted
        ? "ADMIN_KEY not set: nobody can approve developer signups (HOSTED_MODE)."
        : "ADMIN_KEY not set: the admin dashboard is disabled.",
    );
  }

  let runnerKey = (env.RUNNER_KEY ?? "").trim();
  if (!runnerKey && !production) {
    runnerKey = "dev-runner-key";
    warnings.push('RUNNER_KEY not set: a server runner can connect with "dev-runner-key".');
  }

  const databasePath = env.DATABASE_PATH ?? "./data/osswasm.db";

  const config: Config = {
    runnerKey,
    roomMaxTotal: int(env.ROOM_MAX_TOTAL, 10),
    roomIdleSeconds: int(env.ROOM_IDLE_SECONDS, 120),
    roomLaunchArgs: (env.ROOM_LAUNCH_ARGS ?? "").trim(),
    roomJoinTimeoutSeconds: int(env.ROOM_JOIN_TIMEOUT_SECONDS, 180),
    roomStartTimeoutSeconds: int(env.ROOM_START_TIMEOUT_SECONDS, 180),
    buildsDir: env.BUILDS_DIR || join(databasePath === ":memory:" ? "./data" : dirname(databasePath), "builds"),
    maxBuildBytes: int(env.MAX_BUILD_BYTES, 2 * 1024 * 1024 * 1024),
    adminKey,
    adminReset2fa: bool(env.ADMIN_RESET_2FA, false),
    devKeys,
    host: env.HOST ?? "0.0.0.0",
    port: int(env.PORT, 3000),
    production,
    databasePath,
    jwtSecret,
    playerTokenTtl: int(env.PLAYER_TOKEN_TTL_SECONDS, hosted ? 3600 : 60 * 60 * 24 * 30),
    serverKeys,
    serverTtl: int(env.SERVER_TTL_SECONDS, 30),
    joinTicketTtl: int(env.JOIN_TICKET_TTL_SECONDS, 60),
    allowedOrigins: list(env.ALLOWED_ORIGINS) ?? DEFAULT_ALLOWED_ORIGINS,
    clientScoreSubmit: bool(env.CLIENT_SCORE_SUBMIT, true),
    maxSaveBytes: int(env.MAX_SAVE_BYTES, 1024 * 1024),
    rateLimitPerMinute: int(env.RATE_LIMIT_PER_MINUTE, 300),
    trustProxy: bool(env.TRUST_PROXY, false),
    publicUrl: "",
    itchClientId: (env.ITCH_CLIENT_ID ?? "").trim(),
    itchRedirectUri: "",
    itchAuthorizeUrl: env.ITCH_AUTHORIZE_URL ?? "https://itch.io/user/oauth",
    itchApiUrl: (env.ITCH_API_URL ?? "https://api.itch.io").replace(/\/+$/, ""),
    itchLoginTtl: int(env.ITCH_LOGIN_TTL_SECONDS, 600),
    relayEnabled: bool(env.RELAY_ENABLED, true),
    relayMaxPerIp: int(env.RELAY_MAX_PER_IP, 8),
    relayMaxTotal: int(env.RELAY_MAX_TOTAL, 2000),
    relayMaxPps: int(env.RELAY_MAX_PPS, 1000),
    relayAllow: list(env.RELAY_ALLOW) ?? [],
    hostedMode: hosted,
    landingEnabled: bool(env.LANDING_ENABLED, hosted),
    devMaxGames: int(env.DEV_MAX_GAMES, 5),
    devSignupPerHour: int(env.DEV_SIGNUP_PER_HOUR, 5),
    quotaMaxServers: int(env.QUOTA_MAX_SERVERS, 10),
    quotaMaxPlayers: int(env.QUOTA_MAX_PLAYERS, 10000),
    quotaMaxSaveBytesTotal: int(env.QUOTA_MAX_SAVE_BYTES_TOTAL, 100 * 1024 * 1024),
    quotaRequestsPerMinute: int(env.QUOTA_REQUESTS_PER_MINUTE, 600),
    ...overrides,
  };
  if (!overrides.publicUrl) {
    config.publicUrl = (env.PUBLIC_URL ?? `http://localhost:${config.port}`).trim().replace(/\/+$/, "");
  }
  if (!overrides.itchRedirectUri) {
    config.itchRedirectUri = env.ITCH_REDIRECT_URI?.trim() || `${config.publicUrl}/v1/auth/itch/callback`;
  }
  if (config.itchClientId && production && !env.PUBLIC_URL && !env.ITCH_REDIRECT_URI) {
    warnings.push("ITCH_CLIENT_ID is set but PUBLIC_URL / ITCH_REDIRECT_URI is not: the itch.io redirect URI points at localhost.");
  }

  for (const w of warnings) console.warn(`[config] ${w}`);
  return config;
}
