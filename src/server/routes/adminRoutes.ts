import { Router } from 'express';
import fs from 'node:fs';
import { getDb, runInImmediateTransaction } from '../db/connection.ts';
import { purgeDemoData } from '../db/seed.ts';
import { requireAuth, requirePermission, type AuthenticatedRequest } from '../middleware/auth.ts';
import {
  getUserWithPermissions,
  hashPassword,
  revokeAllUserSessions,
  verifyPassword,
} from '../services/authService.ts';
import { getCompanySettings, updateCompanySettings } from '../services/financeService.ts';
import { BusinessError } from '../services/inventoryService.ts';
import {
  createConsistentBackup,
  listBackupHistory,
  resolveSafeBackupFile,
  restoreDatabaseFromBuffer,
} from '../services/backupService.ts';
import {
  createExternalIntegration,
  listExternalIntegrations,
  toggleExternalIntegration,
} from '../services/importService.ts';
import { logAudit } from '../services/auditService.ts';
import { PERMISSIONS } from '../../shared/permissions.ts';

export const adminRouter = Router();
adminRouter.use(['/users', '/roles', '/settings', '/integrations', '/audit-logs', '/backups', '/demo'], requireAuth);

adminRouter.get('/users', requirePermission(PERMISSIONS.USERS_MANAGE), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT u.id, u.username, u.full_name, cu.role_id, cu.active, cu.is_demo, u.created_at,
              r.slug AS role_slug, r.name AS role_name
       FROM company_users cu
       JOIN users u ON u.id = cu.user_id
       JOIN roles r ON r.id = cu.role_id
       WHERE cu.company_id = ?
       ORDER BY u.id ASC`,
    )
    .all(req.companyId!) as Record<string, unknown>[];
  res.json({
    users: rows.map((u) => ({
      ...u,
      active: u.active === 1,
      is_demo: u.is_demo === 1,
    })),
  });
});

adminRouter.post('/users', requirePermission(PERMISSIONS.USERS_MANAGE), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const cid = req.companyId!;
  const { username, full_name, password, role_slug } = req.body || {};
  if (
    typeof username !== 'string' ||
    username.trim().length < 3 ||
    typeof full_name !== 'string' ||
    full_name.trim().length < 3 ||
    typeof password !== 'string' ||
    password.length < 6
  ) {
    res.status(400).json({
      error: 'Informe usuário (mín. 3 caracteres), nome completo e senha (mín. 6 caracteres).',
    });
    return;
  }

  const slug = role_slug === 'admin' ? 'admin' : 'cashier';
  const roleRow = db.prepare('SELECT id FROM roles WHERE slug = ?').get(slug) as { id: number };
  const { salt, hash } = hashPassword(password);

  try {
    const created = runInImmediateTransaction(db, () => {
      const existingUser = db
        .prepare('SELECT id FROM users WHERE LOWER(username) = ?')
        .get(username.trim().toLowerCase()) as { id: number } | undefined;

      if (existingUser) {
        throw new BusinessError('Nome de usuário já está em uso no sistema.', 409);
      }

      const info = db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, password_salt, active, is_demo)
           VALUES (?, ?, ?, ?, 1, 0)`,
        )
        .run(username.trim(), full_name.trim(), hash, salt);
      const userId = Number(info.lastInsertRowid);

      db.prepare(
        `INSERT INTO company_users (company_id, user_id, role_id, active, is_default, is_demo)
         VALUES (?, ?, ?, 1, 1, 0)`,
      ).run(cid, userId, roleRow.id);

      logAudit(db, {
        companyId: cid,
        userId: req.user!.id,
        username: req.user!.username,
        roleName: req.user!.role_name,
        action: 'CREATE_USER',
        entity: 'users',
        entityId: userId,
        details: `Usuário criado e vinculado à empresa: ${username.trim()} (${slug})`,
      });
      return getUserWithPermissions(db, userId, cid);
    });
    res.status(201).json({ user: created });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

adminRouter.put('/users/:id', requirePermission(PERMISSIONS.USERS_MANAGE), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const cid = req.companyId!;
  const id = Number(req.params.id);
  const existing = db
    .prepare(
      `SELECT u.*, cu.role_id, cu.active AS link_active
       FROM company_users cu
       JOIN users u ON u.id = cu.user_id
       WHERE cu.company_id = ? AND cu.user_id = ?`,
    )
    .get(cid, id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Usuário não encontrado nesta empresa.' });
    return;
  }

  const { full_name, role_slug, active, new_password } = req.body || {};
  if (id === req.user!.id && active === false) {
    res.status(400).json({ error: 'Você não pode inativar sua própria conta enquanto logado.' });
    return;
  }

  try {
    runInImmediateTransaction(db, () => {
      let nextRoleId = Number(existing.role_id);
      if (role_slug === 'admin' || role_slug === 'cashier') {
        const r = db.prepare('SELECT id FROM roles WHERE slug = ?').get(role_slug) as { id: number };
        nextRoleId = r.id;
      }

      let hash = String(existing.password_hash);
      let salt = String(existing.password_salt);
      let shouldRevoke = false;

      if (typeof new_password === 'string' && new_password.length > 0) {
        if (new_password.length < 6) {
          throw new BusinessError('Nova senha deve ter no mínimo 6 caracteres.');
        }
        const next = hashPassword(new_password);
        hash = next.hash;
        salt = next.salt;
        shouldRevoke = true;
      }

      const nextActive = active !== undefined ? (active ? 1 : 0) : Number(existing.link_active);
      if (nextActive === 0) shouldRevoke = true;

      db.prepare(
        `UPDATE users
         SET full_name = ?, password_hash = ?, password_salt = ?, updated_at = datetime('now')
         WHERE id = ?`,
      ).run(
        typeof full_name === 'string' && full_name.trim() ? full_name.trim() : existing.full_name,
        hash,
        salt,
        id,
      );

      db.prepare(
        `UPDATE company_users SET role_id = ?, active = ? WHERE company_id = ? AND user_id = ?`,
      ).run(nextRoleId, nextActive, cid, id);

      if (shouldRevoke) {
        db.prepare(
          `UPDATE user_sessions SET revoked_at = datetime('now')
           WHERE user_id = ? AND company_id = ? AND revoked_at IS NULL`,
        ).run(id, cid);
      }

      logAudit(db, {
        companyId: cid,
        userId: req.user!.id,
        username: req.user!.username,
        roleName: req.user!.role_name,
        action: 'UPDATE_USER',
        entity: 'users',
        entityId: id,
        details: `Usuário ${existing.username} atualizado`,
      });
    });

    res.json({ user: getUserWithPermissions(db, id, cid) });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

adminRouter.post('/users/:id/revoke-sessions', requirePermission(PERMISSIONS.USERS_MANAGE), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const cid = req.companyId!;
  const id = Number(req.params.id);
  const link = db
    .prepare('SELECT id FROM company_users WHERE company_id = ? AND user_id = ?')
    .get(cid, id);
  if (!link) {
    res.status(404).json({ error: 'Usuário não encontrado nesta empresa.' });
    return;
  }

  const count = revokeAllUserSessions(db, id);
  logAudit(db, {
    companyId: cid,
    userId: req.user!.id,
    username: req.user!.username,
    roleName: req.user!.role_name,
    action: 'REVOKE_SESSIONS',
    entity: 'user_sessions',
    entityId: id,
    details: `${count} sessão(ões) revogada(s) para o usuário #${id}`,
  });
  res.json({ revokedCount: count });
});

adminRouter.get('/roles', requirePermission(PERMISSIONS.USERS_MANAGE), (_req, res) => {
  const db = getDb();
  const roles = db.prepare('SELECT * FROM roles ORDER BY id ASC').all() as {
    id: number;
    slug: string;
    name: string;
    description: string;
  }[];
  const permissions = db.prepare('SELECT * FROM permissions ORDER BY key ASC').all() as {
    id: number;
    key: string;
    description: string;
  }[];
  const rp = db.prepare('SELECT role_id, permission_id FROM role_permissions').all() as {
    role_id: number;
    permission_id: number;
  }[];

  res.json({
    roles: roles.map((role) => ({
      ...role,
      permission_keys: rp
        .filter((link) => link.role_id === role.id)
        .map((link) => permissions.find((p) => p.id === link.permission_id)?.key)
        .filter(Boolean),
    })),
    permissions,
  });
});

adminRouter.put('/roles/:id/permissions', requirePermission(PERMISSIONS.USERS_MANAGE), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const roleId = Number(req.params.id);
  const role = db.prepare('SELECT * FROM roles WHERE id = ?').get(roleId) as
    | { id: number; slug: string; name: string }
    | undefined;
  if (!role) {
    res.status(404).json({ error: 'Perfil não encontrado.' });
    return;
  }
  if (role.slug === 'admin') {
    res.status(400).json({ error: 'O perfil Administrador mantém acesso integral obrigatório.' });
    return;
  }
  const keys: string[] = Array.isArray(req.body?.permission_keys) ? req.body.permission_keys : [];
  runInImmediateTransaction(db, () => {
    db.prepare('DELETE FROM role_permissions WHERE role_id = ?').run(roleId);
    const findPerm = db.prepare('SELECT id FROM permissions WHERE key = ?');
    const insertRp = db.prepare('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)');
    for (const k of keys) {
      const p = findPerm.get(k) as { id: number } | undefined;
      if (p) insertRp.run(roleId, p.id);
    }
    logAudit(db, {
      companyId: req.companyId,
      userId: req.user!.id,
      username: req.user!.username,
      roleName: req.user!.role_name,
      action: 'UPDATE_ROLE_PERMISSIONS',
      entity: 'roles',
      entityId: roleId,
      details: `Permissões do perfil ${role.name} atualizadas (${keys.length} permissões)`,
    });
  });
  res.json({ ok: true });
});

adminRouter.get('/settings', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  res.json({ settings: getCompanySettings(db, req.companyId!) });
});

adminRouter.put('/settings', requirePermission(PERMISSIONS.SETTINGS_MANAGE), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const settings = updateCompanySettings(db, req.user!, req.body);
    res.json({ settings });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

adminRouter.get('/integrations', requirePermission(PERMISSIONS.INTEGRATIONS_MANAGE), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  res.json({ integrations: listExternalIntegrations(db, req.companyId!) });
});

adminRouter.post('/integrations', requirePermission(PERMISSIONS.INTEGRATIONS_MANAGE), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const created = createExternalIntegration(db, req.user!, req.body || {});
    res.status(201).json(created);
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

adminRouter.patch('/integrations/:id', requirePermission(PERMISSIONS.INTEGRATIONS_MANAGE), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const status = req.body?.status === 'inativo' ? 'inativo' : 'ativo';
    const integration = toggleExternalIntegration(db, req.user!, Number(req.params.id), status);
    res.json({ integration });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

adminRouter.get('/audit-logs', requirePermission(PERMISSIONS.AUDIT_READ), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const limit = req.query.limit ? Math.min(500, Number(req.query.limit)) : 150;
  const rows = db
    .prepare('SELECT * FROM audit_logs WHERE company_id = ? ORDER BY created_at DESC, id DESC LIMIT ?')
    .all(req.companyId!, limit);
  res.json({ logs: rows });
});

adminRouter.get('/backups', requirePermission(PERMISSIONS.BACKUP_MANAGE), (_req, res) => {
  const db = getDb();
  res.json({ backups: listBackupHistory(db) });
});

adminRouter.post('/backups', requirePermission(PERMISSIONS.BACKUP_MANAGE), async (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const backup = await createConsistentBackup(db, 'manual', req.user!.username);
    logAudit(db, {
      companyId: req.companyId,
      userId: req.user!.id,
      username: req.user!.username,
      roleName: req.user!.role_name,
      action: 'CREATE_BACKUP',
      entity: 'backup_history',
      details: `Backup manual gerado: ${backup.filename}`,
    });
    res.status(201).json({ backup, backups: listBackupHistory(db) });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

adminRouter.get('/backups/download/:filename', requirePermission(PERMISSIONS.BACKUP_MANAGE), (req, res) => {
  try {
    const filePath = resolveSafeBackupFile(String(req.params.filename));
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Arquivo de backup não encontrado.' });
      return;
    }
    res.download(filePath);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

adminRouter.post('/backups/restore', requirePermission(PERMISSIONS.BACKUP_MANAGE), async (req: AuthenticatedRequest, res) => {
  try {
    const { dataBase64 } = req.body || {};
    if (typeof dataBase64 !== 'string' || !dataBase64) {
      res.status(400).json({ error: 'Arquivo de backup não enviado.' });
      return;
    }
    const buf = Buffer.from(dataBase64, 'base64');
    if (buf.length === 0 || buf.length > 50 * 1024 * 1024) {
      res.status(400).json({ error: 'Tamanho de backup inválido (máx. 50 MB).' });
      return;
    }
    await restoreDatabaseFromBuffer(buf, req.user!);
    res.json({ ok: true, message: 'Banco de dados restaurado com sucesso.' });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

adminRouter.post('/demo/purge', requirePermission(PERMISSIONS.DEMO_PURGE), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const { confirm_password } = req.body || {};
  if (typeof confirm_password !== 'string' || !confirm_password) {
    res.status(400).json({ error: 'Confirme sua senha de administrador para remover os dados fictícios.' });
    return;
  }

  const adminRow = db
    .prepare('SELECT password_hash, password_salt FROM users WHERE id = ?')
    .get(req.user!.id) as { password_hash: string; password_salt: string } | undefined;

  if (!adminRow || !verifyPassword(confirm_password, adminRow.password_salt, adminRow.password_hash)) {
    res.status(403).json({ error: 'Senha de confirmação incorreta.' });
    return;
  }

  purgeDemoData(db, {
    id: req.user!.id,
    username: req.user!.username,
    role_name: req.user!.role_name,
    company_id: req.companyId!,
  });
  res.json({ ok: true, message: 'Dados fictícios de demonstração removidos com segurança.' });
});
