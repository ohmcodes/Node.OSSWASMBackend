import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Db = DatabaseSync;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS players (
  id            TEXT PRIMARY KEY,
  display_name  TEXT NOT NULL,
  device_hash   TEXT UNIQUE,
  created_at    INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL
);

-- External logins (itch.io, later Discord/Google/...): one provider account maps to one player.
CREATE TABLE IF NOT EXISTS identities (
  provider    TEXT NOT NULL,
  subject     TEXT NOT NULL,
  player_id   TEXT NOT NULL REFERENCES players(id),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX IF NOT EXISTS identities_player ON identities(player_id);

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
  last_heartbeat  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS servers_heartbeat ON servers(last_heartbeat);

CREATE TABLE IF NOT EXISTS used_tickets (
  jti         TEXT PRIMARY KEY,
  expires_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS scores (
  board       TEXT NOT NULL,
  player_id   TEXT NOT NULL REFERENCES players(id),
  score       REAL NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (board, player_id)
);
CREATE INDEX IF NOT EXISTS scores_rank ON scores(board, score DESC, updated_at ASC);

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
  player_id   TEXT NOT NULL REFERENCES players(id),
  slot        TEXT NOT NULL,
  data        TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (player_id, slot)
);
`;

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  // Databases created before achievements existed: servers learn their game from the key they registered with.
  const cols = db.prepare("PRAGMA table_info(servers)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "game_id")) {
    db.exec("ALTER TABLE servers ADD COLUMN game_id TEXT NOT NULL DEFAULT 'default'");
  }
  return db;
}

export function now(): number {
  return Date.now();
}
