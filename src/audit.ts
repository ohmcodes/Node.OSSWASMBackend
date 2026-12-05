import { type Db, now } from "./db.js";

export interface AuditContext {
  developerId?: string | null;
  gameId?: string | null;
}

/**
 * Append-only record of who did what (approvals, key creation, suspensions, deletions). Never stores secrets.
 * The developer (id + email) and the game the entry is about are copied into the row at write time, so the log can
 * still be filtered by them after the developer or game was deleted. They are worked out from the actor ("dev:<id>"),
 * the action ("developer.*" targets a developer) and the target (a game id), unless the caller passes them.
 */
export function audit(db: Db, actor: string, action: string, target = "", detail: Record<string, unknown> = {}, context: AuditContext = {}): void {
  let gameId = context.gameId ?? null;
  let developerId = context.developerId ?? null;
  if (!developerId && actor.startsWith("dev:")) developerId = actor.slice(4);
  if (!developerId && action.startsWith("developer.") && target) developerId = target;
  if (!gameId && target) {
    const game = db.prepare("SELECT id, developer_id FROM games WHERE id = ?").get(target) as { id: string; developer_id: string | null } | undefined;
    if (game) {
      gameId = game.id;
      developerId ??= game.developer_id;
    }
  } else if (gameId && !developerId) {
    const game = db.prepare("SELECT developer_id FROM games WHERE id = ?").get(gameId) as { developer_id: string | null } | undefined;
    developerId = game?.developer_id ?? null;
  }
  let email: string | null = typeof detail.email === "string" && developerId === target ? detail.email : null;
  if (developerId) {
    const row = db.prepare("SELECT email FROM developers WHERE id = ?").get(developerId) as { email: string } | undefined;
    email = row?.email ?? email;
  }
  db.prepare("INSERT INTO audit_log (at, actor, action, target, detail, developer_id, developer_email, game_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
    now(), actor, action, target, JSON.stringify(detail), developerId, email, gameId,
  );
}
