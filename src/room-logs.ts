/**
 * Recent output of managed game servers, sent by the runner with each sync. Kept in memory only (a backend restart
 * forgets it; the full files stay in the runner's logs folder) and kept after a room closes, to read why it ended.
 */

const MAX_CHARS = 256 * 1024; // per room
const MAX_ROOMS = 50;

interface Entry {
  gameId: string;
  code: string;
  text: string;
  /** Position of text[0] in everything ever received, so a viewer can ask for "what is new since N". */
  base: number;
  updatedAt: number;
}

export class RoomLogs {
  private readonly rooms = new Map<string, Entry>();

  open(roomId: string, gameId: string, code: string): void {
    if (this.rooms.has(roomId)) return;
    this.rooms.set(roomId, { gameId, code, text: "", base: 0, updatedAt: Date.now() });
    // Maps keep insertion order: the first one is the oldest.
    while (this.rooms.size > MAX_ROOMS) this.rooms.delete(this.rooms.keys().next().value as string);
  }

  append(roomId: string, gameId: string, code: string, text: string): void {
    this.open(roomId, gameId, code);
    const entry = this.rooms.get(roomId) as Entry;
    entry.text += text;
    entry.updatedAt = Date.now();
    const extra = entry.text.length - MAX_CHARS;
    if (extra > 0) {
      entry.text = entry.text.slice(extra);
      entry.base += extra;
    }
  }

  /** Text after position `after`, and the position to ask from next time. */
  read(roomId: string, after: number): { text: string; next: number } | undefined {
    const entry = this.rooms.get(roomId);
    if (!entry) return undefined;
    const next = entry.base + entry.text.length;
    return { text: entry.text.slice(Math.max(0, after - entry.base)), next };
  }

  /** Drops the stored text. Positions keep counting, so open viewers only get what arrives afterwards. */
  clear(roomId: string): void {
    const entry = this.rooms.get(roomId);
    if (!entry) return;
    entry.base += entry.text.length;
    entry.text = "";
  }

  delete(roomId: string): void {
    this.rooms.delete(roomId);
  }

  gameOf(roomId: string): string | undefined {
    return this.rooms.get(roomId)?.gameId;
  }

  /** Newest first; with a game id only that game's. */
  list(gameId?: string): { id: string; gameId: string; code: string; updatedAt: number }[] {
    return [...this.rooms]
      .filter(([, e]) => gameId === undefined || e.gameId === gameId)
      .map(([id, e]) => ({ id, gameId: e.gameId, code: e.code, updatedAt: e.updatedAt }))
      .reverse();
  }
}

declare module "fastify" {
  interface FastifyInstance {
    roomLogs: RoomLogs;
  }
}
