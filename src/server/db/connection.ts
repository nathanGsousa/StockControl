import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

let dbInstance: Database.Database | null = null;
let activeDbPath: string | null = null;

export function resolveDbPath(customPath?: string): string {
  const rawPath = customPath || process.env.SQLITE_DB_PATH || './data/stockcontrol.db';
  return path.resolve(process.cwd(), rawPath);
}

export function openSqliteConnection(customPath?: string): Database.Database {
  const resolved = resolveDbPath(customPath);
  const dir = path.dirname(resolved);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new Database(resolved);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  activeDbPath = resolved;
  dbInstance = db;
  return db;
}

export function getDb(): Database.Database {
  if (!dbInstance) {
    return openSqliteConnection();
  }
  return dbInstance;
}

export function getActiveDbPath(): string {
  return activeDbPath || resolveDbPath();
}

export function closeDb(): void {
  if (dbInstance) {
    try {
      dbInstance.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // Ignore checkpoint errors on already closing handle
    }
    dbInstance.close();
    dbInstance = null;
  }
}

export function runInImmediateTransaction<T>(
  db: Database.Database,
  fn: () => T,
): T {
  const wrapped = db.transaction(fn);
  return wrapped.immediate();
}
