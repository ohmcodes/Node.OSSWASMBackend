import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Db = DatabaseSync;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS players (
  id            TEXT PRIMARY KEY,
  game_id       TEXT NOT NULL DEFAULT 'default',
  display_name  TEXT NOT NULL,
  device_hash   TEXT,
  created_at    INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL
);

-- External logins (itch.io, later Discord/Google/...): one provider account maps to one player.
CREATE TABLE IF NOT EXISTS identities (
  game_id     TEXT NOT NULL DEFAULT 'default',
  provider    TEXT NOT NULL,
  subject     TEXT NOT NULL,
  player_id   TEXT NOT NULL REFERENCES players(id),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (game_id, provider, subject)
);

CREATE TABLE IF NOT EXISTS servers (
  id              TEXT PRIMARY KEY,
  token_hash      TEXT NOT NULL,
  name            TEXT NOT NULL,
  region          TEXT NOT NULL,
  map             TEXT NOT NULL,
  mode            TEXT NOT NULL,
  version         TEXT NOT NULL,
  connect_url     TEXT NOT NULL,
  max_players     INTEGER NOT NULL,
  players         INTEGER NOT NULL DEFAULT 0,
  state           TEXT NOT NULL DEFAULT 'open',
  metadata        TEXT NOT NULL DEFAULT '{}',
  created_at      INTEGER NOT NULL,
  last_heartbeat  INTEGER NOT NULL,
  game_id         TEXT NOT NULL DEFAULT 'default',
  key_id          TEXT
);

CREATE TABLE IF NOT EXISTS used_tickets (
  jti         TEXT PRIMARY KEY,
  expires_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS scores (
  game_id     TEXT NOT NULL DEFAULT 'default',
  board       TEXT NOT NULL,
  player_id   TEXT NOT NULL REFERENCES players(id),
  score       REAL NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (game_id, board, player_id)
);

-- Achievements are data: the game publishes its list, the backend evaluates the conditions generically.
CREATE TABLE IF NOT EXISTS achievement_defs (
  game_id      TEXT NOT NULL,
  id           TEXT NOT NULL,
  title        TEXT NOT NULL,
  description  TEXT NOT NULL,
  icon         TEXT NOT NULL DEFAULT '',
  hidden       INTEGER NOT NULL DEFAULT 0,
  points       INTEGER NOT NULL DEFAULT 0,
  condition    TEXT NOT NULL,
  sort         INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (game_id, id)
);

CREATE TABLE IF NOT EXISTS player_stats (
  game_id    TEXT NOT NULL,
  player_id  TEXT NOT NULL REFERENCES players(id),
  stat       TEXT NOT NULL,
  value      REAL NOT NULL,
  PRIMARY KEY (game_id, player_id, stat)
);

CREATE TABLE IF NOT EXISTS player_achievements (
  game_id         TEXT NOT NULL,
  player_id       TEXT NOT NULL REFERENCES players(id),
  achievement_id  TEXT NOT NULL,
  unlocked_at     INTEGER NOT NULL,
  PRIMARY KEY (game_id, player_id, achievement_id)
);

-- Admin dashboard two-factor login (single admin). secret = base32 TOTP secret; recovery = JSON array of sha256 hashes.
CREATE TABLE IF NOT EXISTS admin_2fa (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  secret      TEXT NOT NULL,
  enabled     INTEGER NOT NULL DEFAULT 0,
  last_step   INTEGER NOT NULL DEFAULT 0,
  recovery    TEXT NOT NULL DEFAULT '[]',
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS saves (
  game_id     TEXT NOT NULL DEFAULT 'default',
  player_id   TEXT NOT NULL REFERENCES players(id),
  slot        TEXT NOT NULL,
  data        TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (game_id, player_id, slot)
);

-- Hosted mode: developer accounts (approved by the operator), their games and per-game credentials.
CREATE TABLE IF NOT EXISTS developers (
  id             TEXT PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE,
  password_hash  TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'pending',
  created_at     INTEGER NOT NULL,
  decided_at     INTEGER,
  note           TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS games (
  id            TEXT PRIMARY KEY,
  developer_id  TEXT REFERENCES developers(id),
  name          TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active',
  quotas        TEXT NOT NULL DEFAULT '{}',
  created_at    INTEGER NOT NULL
);

-- Only the SHA-256 of a key is stored; the secret is shown once at creation.
CREATE TABLE IF NOT EXISTS api_keys (
  id            TEXT PRIMARY KEY,
  game_id       TEXT NOT NULL,
  kind          TEXT NOT NULL,
  name          TEXT NOT NULL,
  prefix        TEXT NOT NULL,
  key_hash      TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER,
  revoked_at    INTEGER,
  last_used_at  INTEGER
);

-- Per-install credential (one per player and game); refreshes the short access token.
CREATE TABLE IF NOT EXISTS installs (
  id            TEXT PRIMARY KEY,
  game_id       TEXT NOT NULL,
  player_id     TEXT NOT NULL,
  secret_hash   TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  last_used_at  INTEGER,
  revoked_at    INTEGER
);

-- Managed servers: one row per player-created game ("room"); the runner starts a dedicated server for it.
CREATE TABLE IF NOT EXISTS rooms (
  id              TEXT PRIMARY KEY,
  game_id         TEXT NOT NULL,
  code            TEXT NOT NULL,
  created_by      TEXT NOT NULL,
  public          INTEGER NOT NULL DEFAULT 0,
  max_players     INTEGER,
  status          TEXT NOT NULL DEFAULT 'starting',
  runner_id       TEXT,
  key_hash        TEXT,
  server_id       TEXT,
  ever_joined     INTEGER NOT NULL DEFAULT 0,
  error           TEXT NOT NULL DEFAULT '',
  created_at      INTEGER NOT NULL,
  last_active_at  INTEGER NOT NULL
);

-- Uploaded dedicated server builds (.tar.gz on disk under BUILDS_DIR).
CREATE TABLE IF NOT EXISTS server_builds (
  id          TEXT PRIMARY KEY,
  game_id     TEXT NOT NULL,
  platform    TEXT NOT NULL,
  size        INTEGER NOT NULL,
  status      TEXT NOT NULL DEFAULT 'uploading',
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  at      INTEGER NOT NULL,
  actor   TEXT NOT NULL,
  action  TEXT NOT NULL,
  target  TEXT NOT NULL DEFAULT '',
  detail  TEXT NOT NULL DEFAULT '{}'
);
`;

// Created after the migration so they can reference the game_id columns of rebuilt tables.
const INDEXES = `
CREATE UNIQUE INDEX IF NOT EXISTS players_device ON players(game_id, device_hash);
CREATE INDEX IF NOT EXISTS players_game ON players(game_id);
CREATE INDEX IF NOT EXISTS identities_player ON identities(player_id);
CREATE INDEX IF NOT EXISTS servers_heartbeat ON servers(last_heartbeat);
CREATE INDEX IF NOT EXISTS servers_game ON servers(game_id);
CREATE INDEX IF NOT EXISTS scores_rank ON scores(game_id, board, score DESC, updated_at ASC);
CREATE INDEX IF NOT EXISTS saves_game ON saves(game_id);
CREATE UNIQUE INDEX IF NOT EXISTS api_keys_hash ON api_keys(key_hash);
CREATE INDEX IF NOT EXISTS api_keys_game ON api_keys(game_id);
CREATE INDEX IF NOT EXISTS games_developer ON games(developer_id);
CREATE UNIQUE INDEX IF NOT EXISTS installs_player ON installs(game_id, player_id);
CREATE INDEX IF NOT EXISTS audit_at ON audit_log(at);
CREATE INDEX IF NOT EXISTS servers_code ON servers(game_id, invite_code);
CREATE INDEX IF NOT EXISTS rooms_code ON rooms(game_id, code);
CREATE INDEX IF NOT EXISTS builds_game ON server_builds(game_id, platform);
CREATE INDEX IF NOT EXISTS audit_developer ON audit_log(developer_id);
CREATE INDEX IF NOT EXISTS audit_game ON audit_log(game_id);
`;

const hasColumn = (db: Db, table: string, column: string): boolean =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);

/**
 * Databases created before game scoping: SQLite cannot change a primary key, so the four player-owned tables are
 * rebuilt (create new, copy with game_id 'default', drop, rename) in one transaction. Only runs for the old shape.
 */
function migrate(db: Db): void {
  migrateTables(db);
  migrateColumns(db);
}

/** Columns added after the first release. Safe to run on every start. */
function migrateColumns(db: Db): void {
  const added = [
    ["servers", "invite_code", "TEXT"],
    ["servers", "private", "INTEGER NOT NULL DEFAULT 0"],
    ["servers", "room_id", "TEXT"],
    ["games", "server_mode", "TEXT NOT NULL DEFAULT 'own'"],
    ["games", "managed_allowed", "INTEGER NOT NULL DEFAULT 0"],
    ["games", "idle_seconds", "INTEGER"],
    ["games", "public_leaderboards", "INTEGER NOT NULL DEFAULT 0"],
    ["rooms", "pinned", "INTEGER NOT NULL DEFAULT 0"],
    ["rooms", "launch_args", "TEXT"],
    ["games", "launch_args", "TEXT"],
    ["server_builds", "launch_args", "TEXT"],
  ] as const;
  for (const [table, column, type] of added) {
    if (!hasColumn(db, table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
  if (!hasColumn(db, "players", "banned_at")) db.exec("ALTER TABLE players ADD COLUMN banned_at INTEGER");
  const developerColumns = [
    ["reset_hash", "TEXT"],
    ["reset_expires", "INTEGER"],
    ["reset_attempts", "INTEGER NOT NULL DEFAULT 0"],
    ["token_version", "INTEGER NOT NULL DEFAULT 0"],
  ] as const;
  for (const [column, type] of developerColumns) {
    if (!hasColumn(db, "developers", column)) db.exec(`ALTER TABLE developers ADD COLUMN ${column} ${type}`);
  }
  if (!hasColumn(db, "audit_log", "developer_id")) {
    // Audit rows carry the developer (id and email) and game they are about, copied at write time, so filters keep
    // working after the developer or game is deleted. Old rows are filled in best effort from what still exists.
    db.exec("ALTER TABLE audit_log ADD COLUMN developer_id TEXT");
    db.exec("ALTER TABLE audit_log ADD COLUMN developer_email TEXT");
    db.exec("ALTER TABLE audit_log ADD COLUMN game_id TEXT");
    db.exec(`
      UPDATE audit_log SET game_id = target WHERE target IN (SELECT id FROM games);
      UPDATE audit_log SET developer_id = substr(actor, 5) WHERE actor LIKE 'dev:%' AND substr(actor, 5) IN (SELECT id FROM developers);
      UPDATE audit_log SET developer_id = target WHERE developer_id IS NULL AND action LIKE 'developer.%' AND target IN (SELECT id FROM developers);
      UPDATE audit_log SET developer_id = (SELECT developer_id FROM games WHERE games.id = audit_log.game_id) WHERE developer_id IS NULL AND game_id IS NOT NULL;
      UPDATE audit_log SET developer_email = (SELECT email FROM developers WHERE developers.id = audit_log.developer_id) WHERE developer_id IS NOT NULL;`);
  }
}

function migrateTables(db: Db): void {
  if (!hasColumn(db, "servers", "game_id")) {
    db.exec("ALTER TABLE servers ADD COLUMN game_id TEXT NOT NULL DEFAULT 'default'");
  }
  if (!hasColumn(db, "servers", "key_id")) db.exec("ALTER TABLE servers ADD COLUMN key_id TEXT");

  if (hasColumn(db, "players", "game_id") && hasColumn(db, "identities", "game_id") && hasColumn(db, "scores", "game_id") && hasColumn(db, "saves", "game_id")) return;

  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("BEGIN");
  try {
    if (!hasColumn(db, "players", "game_id")) {
      db.exec(`
        CREATE TABLE players_new (
          id TEXT PRIMARY KEY, game_id TEXT NOT NULL DEFAULT 'default', display_name TEXT NOT NULL,
          device_hash TEXT, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL);
        INSERT INTO players_new (id, game_id, display_name, device_hash, created_at, last_seen_at)
          SELECT id, 'default', display_name, device_hash, created_at, last_seen_at FROM players;
        DROP TABLE players;
        ALTER TABLE players_new RENAME TO players;`);
    }
    if (!hasColumn(db, "identities", "game_id")) {
      db.exec(`
        CREATE TABLE identities_new (
          game_id TEXT NOT NULL DEFAULT 'default', provider TEXT NOT NULL, subject TEXT NOT NULL,
          player_id TEXT NOT NULL REFERENCES players(id), created_at INTEGER NOT NULL,
          PRIMARY KEY (game_id, provider, subject));
        INSERT INTO identities_new (game_id, provider, subject, player_id, created_at)
          SELECT 'default', provider, subject, player_id, created_at FROM identities;
        DROP TABLE identities;
        ALTER TABLE identities_new RENAME TO identities;`);
    }
    if (!hasColumn(db, "scores", "game_id")) {
      db.exec(`
        CREATE TABLE scores_new (
          game_id TEXT NOT NULL DEFAULT 'default', board TEXT NOT NULL, player_id TEXT NOT NULL REFERENCES players(id),
          score REAL NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (game_id, board, player_id));
        INSERT INTO scores_new (game_id, board, player_id, score, updated_at)
          SELECT 'default', board, player_id, score, updated_at FROM scores;
        DROP TABLE scores;
        ALTER TABLE scores_new RENAME TO scores;`);
    }
    if (!hasColumn(db, "saves", "game_id")) {
      db.exec(`
        CREATE TABLE saves_new (
          game_id TEXT NOT NULL DEFAULT 'default', player_id TEXT NOT NULL REFERENCES players(id), slot TEXT NOT NULL,
          data TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (game_id, player_id, slot));
        INSERT INTO saves_new (game_id, player_id, slot, data, updated_at)
          SELECT 'default', player_id, slot, data, updated_at FROM saves;
        DROP TABLE saves;
        ALTER TABLE saves_new RENAME TO saves;`);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}


export interface OpenOptions {
  /** Add the built-in 'default' game row (self-host mode). */
  seedDefaultGame?: boolean;
}

export function openDb(path: string, options: OpenOptions = {}): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  // Old databases already have the old tables: the CREATE ... IF NOT EXISTS below leaves them alone and migrate() fixes them.
  db.exec(SCHEMA);
  migrate(db);
  db.exec(INDEXES);
  if (options.seedDefaultGame !== false) {
    db.prepare("INSERT OR IGNORE INTO games (id, developer_id, name, status, quotas, created_at) VALUES ('default', NULL, 'default', 'active', '{}', ?)").run(Date.now());
  }
  return db;
}

export function now(): number {
  return Date.now();
}
