import type Database from 'better-sqlite3';

export interface AuditEntryInput {
  companyId?: number | null;
  userId?: number | null;
  username: string;
  roleName: string;
  action: string;
  entity: string;
  entityId?: string | number | null;
  details: string;
}

export function logAudit(db: Database.Database, entry: AuditEntryInput): void {
  db.prepare(
    `INSERT INTO audit_logs (company_id, user_id, username, role_name, action, entity, entity_id, details)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    entry.companyId ?? null,
    entry.userId ?? null,
    entry.username,
    entry.roleName,
    entry.action,
    entry.entity,
    entry.entityId !== undefined && entry.entityId !== null ? String(entry.entityId) : null,
    entry.details,
  );
}
