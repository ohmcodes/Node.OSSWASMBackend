/**
 * Shared list parameters: ?limit&offset&sort&dir. The sort key is looked up in a whitelist that maps the public name to
 * an SQL expression, so a request can never put its own text into an ORDER BY. Fastify validates the query with the
 * schema below (wrong type, out of range or unknown sort key = 400).
 */

export interface PageQuery {
  limit?: number;
  offset?: number;
  sort?: string;
  dir?: "asc" | "desc";
}

export interface PageSpec {
  /** Public sort name -> SQL expression (never from the request). */
  sorts: Record<string, string>;
  defaultSort: string;
  defaultDir: "asc" | "desc";
  defaultLimit?: number;
  maxLimit?: number;
  /** Tie-breaker appended after the chosen column so the order is stable across pages. */
  tieBreak: string;
}

export const MAX_OFFSET = 1_000_000;

/** JSON schema properties for the query string; merge with the endpoint's own filters. */
export function pagingProps(spec: PageSpec): Record<string, unknown> {
  return {
    limit: { type: "integer", minimum: 1, maximum: spec.maxLimit ?? 500, default: spec.defaultLimit ?? 50 },
    offset: { type: "integer", minimum: 0, maximum: MAX_OFFSET, default: 0 },
    sort: { type: "string", enum: Object.keys(spec.sorts) },
    dir: { type: "string", enum: ["asc", "desc"] },
  };
}

export function pagingQuery(spec: PageSpec, extra: Record<string, unknown> = {}) {
  return { type: "object", additionalProperties: true, properties: { ...pagingProps(spec), ...extra } } as const;
}

export interface Page {
  limit: number;
  offset: number;
  sort: string;
  dir: "asc" | "desc";
  /** "ORDER BY ... LIMIT ? OFFSET ?" with its two parameters last. */
  orderSql: string;
  params: [number, number];
}

export function resolvePage(spec: PageSpec, query: PageQuery): Page {
  const sort = query.sort && Object.hasOwn(spec.sorts, query.sort) ? query.sort : spec.defaultSort;
  const dir = query.dir === "asc" || query.dir === "desc" ? query.dir : spec.defaultDir;
  const limit = Math.min(Math.max(1, Math.trunc(query.limit ?? spec.defaultLimit ?? 50)), spec.maxLimit ?? 500);
  const offset = Math.min(Math.max(0, Math.trunc(query.offset ?? 0)), MAX_OFFSET);
  const column = spec.sorts[sort] as string;
  return {
    limit, offset, sort, dir,
    orderSql: ` ORDER BY ${column} ${dir === "asc" ? "ASC" : "DESC"}, ${spec.tieBreak} LIMIT ? OFFSET ?`,
    params: [limit, offset],
  };
}

/** LIKE pattern that matches the text literally (use with ESCAPE '\'). */
export const likePattern = (text: string): string => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
