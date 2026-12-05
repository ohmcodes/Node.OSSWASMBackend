import type { Db } from "./db.js";
import { type PageQuery, type PageSpec, likePattern, resolvePage } from "./paging.js";

/** Sort whitelist for audit lists (public name -> SQL expression). */
export const AUDIT_PAGE: PageSpec = {
  sorts: {
    at: "a.at",
    actor: "a.actor COLLATE NOCASE",
    action: "a.action",
    target: "a.target",
    developer: "COALESCE(a.developer_email, '') COLLATE NOCASE",
    game: "COALESCE(a.game_id, '')",
  },
  defaultSort: "at",
  defaultDir: "desc",
  defaultLimit: 100,
  maxLimit: 500,
  tieBreak: "a.id DESC",
};

export const RANGES: Record<string, number> = { "1h": 3_600_000, "24h": 86_400_000, "7d": 7 * 86_400_000 };

export interface AuditFilter {
  developerId?: string;
  /** Free text matched against the stored developer email (works after the developer was deleted). */
  developer?: string;
  gameId?: string;
  /** Text contained in the action name, e.g. "key." */
  action?: string;
  /** Text contained in the actor, target, action, developer email or detail. */
  q?: string;
  /** Only entries at or after this time (ms since epoch). */
  since?: number;
}

export interface AuditEntry {
  id: number;
  at: number;
  actor: string;
  action: string;
  target: string;
  detail: unknown;
  developerId: string | null;
  developerEmail: string | null;
  gameId: string | null;
}

export function queryAudit(db: Db, filter: AuditFilter, query: PageQuery) {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.developerId) { where.push("a.developer_id = ?"); params.push(filter.developerId); }
  if (filter.developer) { where.push("a.developer_email LIKE ? ESCAPE '\\'"); params.push(likePattern(filter.developer)); }
  if (filter.gameId) { where.push("a.game_id = ?"); params.push(filter.gameId); }
  if (filter.action) { where.push("a.action LIKE ? ESCAPE '\\'"); params.push(likePattern(filter.action)); }
  if (filter.since) { where.push("a.at >= ?"); params.push(filter.since); }
  if (filter.q) {
    const like = likePattern(filter.q);
    where.push("(a.actor LIKE ? ESCAPE '\\' OR a.action LIKE ? ESCAPE '\\' OR a.target LIKE ? ESCAPE '\\' OR a.developer_email LIKE ? ESCAPE '\\' OR a.detail LIKE ? ESCAPE '\\')");
    params.push(like, like, like, like, like);
  }
  const clause = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const page = resolvePage(AUDIT_PAGE, query);
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM audit_log a${clause}`).get(...params) as { n: number }).n;
  const rows = db
    .prepare(`SELECT a.id, a.at, a.actor, a.action, a.target, a.detail, a.developer_id, a.developer_email, a.game_id FROM audit_log a${clause}${page.orderSql}`)
    .all(...params, ...page.params) as unknown as {
      id: number; at: number; actor: string; action: string; target: string; detail: string;
      developer_id: string | null; developer_email: string | null; game_id: string | null;
    }[];
  const entries: AuditEntry[] = rows.map((r) => ({
    id: r.id, at: r.at, actor: r.actor, action: r.action, target: r.target,
    detail: safeParse(r.detail),
    developerId: r.developer_id, developerEmail: r.developer_email, gameId: r.game_id,
  }));
  return { entries, total, limit: page.limit, offset: page.offset, sort: page.sort, dir: page.dir };
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}
