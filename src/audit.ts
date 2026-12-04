import { type Db, now } from "./db.js";

/** Append-only record of who did what (approvals, key creation, suspensions, deletions). Never stores secrets. */
export function audit(db: Db, actor: string, action: string, target = "", detail: Record<string, unknown> = {}): void {
  db.prepare("INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)").run(
    now(), actor, action, target, JSON.stringify(detail),
  );
}
