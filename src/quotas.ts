import type { Config } from "./config.js";

export interface Quotas {
  maxServers: number;
  maxPlayers: number;
  maxSaveBytesTotal: number;
  requestsPerMinute: number;
}

export const QUOTA_KEYS = ["maxServers", "maxPlayers", "maxSaveBytesTotal", "requestsPerMinute"] as const;

/** Config defaults, overridden by the game's own JSON (set by the operator). */
export function effectiveQuotas(config: Config, stored: string | null | undefined): Quotas {
  let own: Partial<Quotas> = {};
  try {
    own = stored ? (JSON.parse(stored) as Partial<Quotas>) : {};
  } catch {
    /* ignore a damaged value */
  }
  const pick = (key: keyof Quotas, fallback: number) => (Number.isFinite(own[key]) && (own[key] as number) >= 0 ? (own[key] as number) : fallback);
  return {
    maxServers: pick("maxServers", config.quotaMaxServers),
    maxPlayers: pick("maxPlayers", config.quotaMaxPlayers),
    maxSaveBytesTotal: pick("maxSaveBytesTotal", config.quotaMaxSaveBytesTotal),
    requestsPerMinute: pick("requestsPerMinute", config.quotaRequestsPerMinute),
  };
}

interface Counter {
  minute: number;
  inMinute: number;
  day: number;
  inDay: number;
}

/** In-memory fixed-window request counters per game (one backend instance). */
export class RequestCounter {
  private games = new Map<string, Counter>();

  private roll(gameId: string, t: number): Counter {
    const minute = Math.floor(t / 60_000);
    const day = Math.floor(t / 86_400_000);
    let c = this.games.get(gameId);
    if (!c) {
      c = { minute, inMinute: 0, day, inDay: 0 };
      this.games.set(gameId, c);
    }
    if (c.minute !== minute) {
      c.minute = minute;
      c.inMinute = 0;
    }
    if (c.day !== day) {
      c.day = day;
      c.inDay = 0;
    }
    return c;
  }

  /** Counts one request. allowed=false when the per-minute limit was exceeded; retryAfter is in seconds. */
  hit(gameId: string, limitPerMinute: number, t = Date.now()): { allowed: boolean; retryAfter: number } {
    const c = this.roll(gameId, t);
    c.inMinute++;
    c.inDay++;
    if (c.inMinute > limitPerMinute) return { allowed: false, retryAfter: Math.max(1, Math.ceil(((c.minute + 1) * 60_000 - t) / 1000)) };
    return { allowed: true, retryAfter: 0 };
  }

  usage(gameId: string, t = Date.now()): { minute: number; day: number } {
    const c = this.roll(gameId, t);
    return { minute: c.inMinute, day: c.inDay };
  }

  forget(gameId: string): void {
    this.games.delete(gameId);
  }
}
