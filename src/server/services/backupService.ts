import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { closeDb, getActiveDbPath, getDb, openSqliteConnection } from '../db/connection.ts';
import { runMigrations } from '../db/migrations.ts';
import { logAudit } from './auditService.ts';
import type { UserPublic } from '../../shared/types.ts';

const MAX_AUTO_BACKUPS = 10;

export function getBackupDir(): string {
  const dbPath = getActiveDbPath();
  const dir = path.resolve(path.dirname(dbPath), 'backups');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function resolveSafeBackupFile(filename: string): string {
  const baseDir = getBackupDir();
  const cleanName = path.basename(filename);
  const resolved = path.resolve(baseDir, cleanName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Caminho de arquivo de backup inválido.');
  }
  return resolved;
}

export async function createConsistentBackup(
  db: Database.Database,
  backupType: 'automatico' | 'manual' | 'pre_restauracao',
  createdBy: string,
): Promise<{ filename: string; sizeBytes: number; fullPath: string }> {
  const dir = getBackupDir();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `stockcontrol-${backupType}-${stamp}.db`;
  const targetPath = resolveSafeBackupFile(filename);

  await db.backup(targetPath);

  const stat = fs.statSync(targetPath);
  db.prepare(
    `INSERT INTO backup_history (filename, file_size_bytes, backup_type, created_by)
     VALUES (?, ?, ?, ?)`,
  ).run(filename, stat.size, backupType, createdBy);

  if (backupType === 'automatico') {
    const autoFiles = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith('stockcontrol-automatico-') && f.endsWith('.db'))
      .sort()
      .reverse();
    for (const old of autoFiles.slice(MAX_AUTO_BACKUPS)) {
      try {
        fs.unlinkSync(resolveSafeBackupFile(old));
      } catch {
        // Ignore cleanup failure
      }
    }
  }

  return { filename, sizeBytes: stat.size, fullPath: targetPath };
}

export function listBackupHistory(db: Database.Database) {
  const rows = db
    .prepare('SELECT * FROM backup_history ORDER BY created_at DESC, id DESC LIMIT 30')
    .all() as {
    id: number;
    filename: string;
    file_size_bytes: number;
    backup_type: string;
    created_by: string;
    created_at: string;
  }[];

  const dir = getBackupDir();
  return rows.map((r) => ({
    ...r,
    file_exists: fs.existsSync(path.resolve(dir, path.basename(r.filename))),
  }));
}

export async function restoreDatabaseFromBuffer(
  buffer: Buffer,
  actor: UserPublic,
): Promise<void> {
  const magic = buffer.subarray(0, 16).toString('utf8');
  if (magic !== 'SQLite format 3\u0000') {
    throw new Error('Arquivo inválido: não é um banco de dados SQLite válido.');
  }

  const tempPath = resolveSafeBackupFile(`restore-temp-${Date.now()}.db`);
  fs.writeFileSync(tempPath, buffer);

  try {
    const testConn = new Database(tempPath, { readonly: true });
    try {
      const check = testConn.pragma('integrity_check', { simple: true });
      if (check !== 'ok') {
        throw new Error('Verificação de integridade do backup falhou.');
      }
      const tables = testConn
        .prepare(`SELECT name FROM sqlite_master WHERE type='table'`)
        .all() as { name: string }[];
      const tableNames = new Set(tables.map((t) => t.name));
      for (const req of [
        'companies',
        'company_settings',
        'users',
        'company_users',
        'products',
        'product_lots',
        'sales',
        'financial_transactions',
      ]) {
        if (!tableNames.has(req)) {
          throw new Error(`Backup incompatível: tabela obrigatória "${req}" ausente.`);
        }
      }
    } finally {
      testConn.close();
    }

    const currentDb = getDb();
    await createConsistentBackup(currentDb, 'pre_restauracao', actor.username);

    const livePath = getActiveDbPath();
    closeDb();

    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(livePath + suffix)) {
        fs.unlinkSync(livePath + suffix);
      }
    }
    fs.copyFileSync(tempPath, livePath);

    const reopened = openSqliteConnection(livePath);
    runMigrations(reopened);

    logAudit(reopened, {
      companyId: actor.company_id,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'RESTORE_BACKUP',
      entity: 'system',
      details: 'Banco de dados restaurado com validação de integridade',
    });
  } finally {
    if (fs.existsSync(tempPath)) {
      fs.unlinkSync(tempPath);
    }
  }
}

let schedulerTimer: NodeJS.Timeout | null = null;

export function startPeriodicBackupScheduler(): void {
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = setInterval(async () => {
    try {
      const db = getDb();
      const settings = db
        .prepare('SELECT MIN(backup_interval_hours) AS interval_hours FROM company_settings')
        .get() as { interval_hours: number | null } | undefined;
      const intervalHours = settings?.interval_hours ?? 24;

      const lastAuto = db
        .prepare(
          `SELECT created_at FROM backup_history WHERE backup_type = 'automatico' ORDER BY id DESC LIMIT 1`,
        )
        .get() as { created_at: string } | undefined;

      const elapsedHours = lastAuto
        ? (Date.now() - new Date(lastAuto.created_at + 'Z').getTime()) / 3600000
        : Infinity;

      if (elapsedHours >= intervalHours) {
        await createConsistentBackup(db, 'automatico', 'sistema_agendado');
      }
    } catch {
      // Non-fatal background check
    }
  }, 60 * 60 * 1000);
  schedulerTimer.unref();
}
