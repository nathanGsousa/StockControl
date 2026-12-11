import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { runInImmediateTransaction } from '../db/connection.ts';
import { logAudit } from './auditService.ts';
import { formatCnpj, isValidCnpj, normalizeCnpj } from '../../shared/cnpj.ts';
import type {
  CompanyModality,
  RoleSlug,
  TaxRegime,
  UserCompanyMembership,
  UserPublic,
} from '../../shared/types.ts';

const MAX_LOGIN_ATTEMPTS = 5;
const LOCK_MINUTES = 15;
const SESSION_HOURS = 8;

export function hashPassword(password: string): { salt: string; hash: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

export function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(derived, expectedBuf);
}

export function hashSessionToken(rawToken: string): string {
  const secret = process.env.SESSION_SECRET || '';
  return crypto.createHash('sha256').update(`${secret}:${rawToken}`).digest('hex');
}

export function getUserMemberships(db: Database.Database, userId: number): UserCompanyMembership[] {
  const rows = db
    .prepare(
      `SELECT cu.company_id, c.cnpj, c.trade_name, c.legal_name, c.modality,
              r.slug AS role_slug, r.name AS role_name
       FROM company_users cu
       JOIN companies c ON c.id = cu.company_id
       JOIN roles r ON r.id = cu.role_id
       WHERE cu.user_id = ? AND cu.active = 1 AND c.active = 1
       ORDER BY cu.is_default DESC, cu.id ASC`,
    )
    .all(userId) as {
    company_id: number;
    cnpj: string;
    trade_name: string;
    legal_name: string;
    modality: CompanyModality;
    role_slug: RoleSlug;
    role_name: string;
  }[];

  return rows.map((r) => ({
    ...r,
    cnpj_formatted: formatCnpj(r.cnpj),
  }));
}

export function getUserWithPermissions(
  db: Database.Database,
  userId: number,
  companyId?: number,
): UserPublic | null {
  const memberships = getUserMemberships(db, userId);
  const targetMembership = companyId
    ? memberships.find((m) => m.company_id === companyId)
    : memberships[0];

  const userRow = db
    .prepare(
      `SELECT u.id, u.username, u.full_name, u.active, u.created_at
       FROM users u
       WHERE u.id = ?`,
    )
    .get(userId) as
    | {
        id: number;
        username: string;
        full_name: string;
        active: number;
        created_at: string;
      }
    | undefined;

  if (!userRow || !targetMembership) return null;

  const cuRow = db
    .prepare(
      `SELECT cu.role_id
       FROM company_users cu
       WHERE cu.user_id = ? AND cu.company_id = ? AND cu.active = 1`,
    )
    .get(userId, targetMembership.company_id) as { role_id: number } | undefined;

  if (!cuRow) return null;

  const permRows = db
    .prepare(
      `SELECT p.key
       FROM role_permissions rp
       JOIN permissions p ON p.id = rp.permission_id
       WHERE rp.role_id = ?`,
    )
    .all(cuRow.role_id) as { key: string }[];

  return {
    id: userRow.id,
    username: userRow.username,
    full_name: userRow.full_name,
    company_id: targetMembership.company_id,
    company_cnpj: formatCnpj(targetMembership.cnpj),
    company_trade_name: targetMembership.trade_name,
    company_legal_name: targetMembership.legal_name,
    company_modality: targetMembership.modality,
    role_id: cuRow.role_id,
    role_slug: targetMembership.role_slug,
    role_name: targetMembership.role_name,
    active: userRow.active === 1,
    created_at: userRow.created_at,
    permissions: permRows.map((r) => r.key),
    companies: memberships,
  };
}

export function hasAnyAdmin(db: Database.Database): boolean {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM company_users cu
       JOIN roles r ON r.id = cu.role_id
       WHERE r.slug = 'admin'`,
    )
    .get() as { cnt: number };
  return row.cnt > 0;
}

export function createSession(
  db: Database.Database,
  userId: number,
  companyId: number,
  ipAddress: string,
): { token: string; expiresAt: string } {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(rawToken);
  const expiresAtDate = new Date(Date.now() + SESSION_HOURS * 60 * 60 * 1000);
  const expiresAt = expiresAtDate.toISOString();

  db.prepare(
    `INSERT INTO user_sessions (user_id, company_id, token_hash, expires_at, ip_address)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(userId, companyId, tokenHash, expiresAt, ipAddress);

  return { token: rawToken, expiresAt };
}

export function verifySessionToken(
  db: Database.Database,
  rawToken: string,
): UserPublic | null {
  if (!rawToken) return null;
  const tokenHash = hashSessionToken(rawToken);
  const row = db
    .prepare(
      `SELECT s.user_id, s.company_id, s.expires_at, s.revoked_at, u.active AS user_active,
              cu.active AS link_active, c.active AS company_active
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       JOIN company_users cu ON cu.user_id = s.user_id AND cu.company_id = s.company_id
       JOIN companies c ON c.id = s.company_id
       WHERE s.token_hash = ?`,
    )
    .get(tokenHash) as
    | {
        user_id: number;
        company_id: number;
        expires_at: string;
        revoked_at: string | null;
        user_active: number;
        link_active: number;
        company_active: number;
      }
    | undefined;

  if (!row) return null;
  if (row.revoked_at !== null) return null;
  if (row.user_active !== 1 || row.link_active !== 1 || row.company_active !== 1) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;

  return getUserWithPermissions(db, row.user_id, row.company_id);
}

export function switchSessionCompany(
  db: Database.Database,
  rawToken: string,
  actor: UserPublic,
  targetCompanyId: number,
): UserPublic {
  const membership = getUserMemberships(db, actor.id).find((m) => m.company_id === targetCompanyId);
  if (!membership) {
    const err = new Error('Acesso negado: usuário não está vinculado à empresa solicitada.');
    (err as Error & { status?: number }).status = 403;
    throw err;
  }

  const tokenHash = hashSessionToken(rawToken);
  db.prepare(`UPDATE user_sessions SET company_id = ? WHERE token_hash = ? AND revoked_at IS NULL`).run(
    targetCompanyId,
    tokenHash,
  );

  const updated = getUserWithPermissions(db, actor.id, targetCompanyId)!;
  logAudit(db, {
    companyId: targetCompanyId,
    userId: updated.id,
    username: updated.username,
    roleName: updated.role_name,
    action: 'SWITCH_COMPANY',
    entity: 'companies',
    entityId: targetCompanyId,
    details: `Contexto alternado para ${updated.company_trade_name} (${updated.company_cnpj})`,
  });

  return updated;
}

export function revokeSessionByToken(db: Database.Database, rawToken: string): void {
  const tokenHash = hashSessionToken(rawToken);
  db.prepare(
    `UPDATE user_sessions SET revoked_at = datetime('now') WHERE token_hash = ? AND revoked_at IS NULL`,
  ).run(tokenHash);
}

export function revokeAllUserSessions(db: Database.Database, userId: number, exceptToken?: string): number {
  if (exceptToken) {
    const keepHash = hashSessionToken(exceptToken);
    const info = db
      .prepare(
        `UPDATE user_sessions SET revoked_at = datetime('now')
         WHERE user_id = ? AND revoked_at IS NULL AND token_hash != ?`,
      )
      .run(userId, keepHash);
    return info.changes;
  }
  const info = db
    .prepare(
      `UPDATE user_sessions SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL`,
    )
    .run(userId);
  return info.changes;
}

export function authenticateUser(
  db: Database.Database,
  username: string,
  password: string,
  ipAddress: string,
  requestedCompanyCnpjOrId?: { companyId?: number; cnpj?: string },
):
  | { ok: true; user: UserPublic; token: string; expiresAt: string }
  | { ok: false; status: number; message: string } {
  const normalizedUser = username.trim().toLowerCase();
  const rateKey = `${normalizedUser}::${ipAddress}`;
  const now = Date.now();

  const rateRow = db
    .prepare('SELECT id, attempts, first_attempt_at, locked_until FROM login_attempts WHERE rate_key = ?')
    .get(rateKey) as
    | { id: number; attempts: number; first_attempt_at: string; locked_until: string | null }
    | undefined;

  if (rateRow?.locked_until) {
    const lockUntilMs = new Date(rateRow.locked_until).getTime();
    if (lockUntilMs > now) {
      const remainingMin = Math.ceil((lockUntilMs - now) / 60000);
      return {
        ok: false,
        status: 429,
        message: `Muitas tentativas inválidas. Tente novamente em ${remainingMin} minuto(s).`,
      };
    }
  }

  const userRecord = db
    .prepare(
      `SELECT id, username, password_hash, password_salt, active
       FROM users
       WHERE LOWER(username) = ?`,
    )
    .get(normalizedUser) as
    | { id: number; username: string; password_hash: string; password_salt: string; active: number }
    | undefined;

  const envAdminPass = process.env.ADMIN_INITIAL_PASSCODE?.trim();
  let passwordMatches = false;

  if (userRecord) {
    passwordMatches = verifyPassword(password, userRecord.password_salt, userRecord.password_hash);
    if (!passwordMatches && envAdminPass) {
      const memberships = getUserMemberships(db, userRecord.id);
      if (memberships.some((m) => m.role_slug === 'admin') && password === envAdminPass) {
        passwordMatches = true;
      }
    }
  }

  if (!userRecord || !passwordMatches) {
    const windowExpired =
      rateRow && now - new Date(rateRow.first_attempt_at).getTime() > LOCK_MINUTES * 60 * 1000;
    const nextAttempts = !rateRow || windowExpired ? 1 : rateRow.attempts + 1;
    const lockedUntil =
      nextAttempts >= MAX_LOGIN_ATTEMPTS
        ? new Date(now + LOCK_MINUTES * 60 * 1000).toISOString()
        : null;

    if (!rateRow) {
      db.prepare(
        `INSERT INTO login_attempts (rate_key, attempts, first_attempt_at, locked_until)
         VALUES (?, ?, ?, ?)`,
      ).run(rateKey, nextAttempts, new Date(now).toISOString(), lockedUntil);
    } else {
      db.prepare(
        `UPDATE login_attempts
         SET attempts = ?, first_attempt_at = ?, locked_until = ?
         WHERE rate_key = ?`,
      ).run(
        nextAttempts,
        windowExpired ? new Date(now).toISOString() : rateRow.first_attempt_at,
        lockedUntil,
        rateKey,
      );
    }

    if (lockedUntil) {
      return {
        ok: false,
        status: 429,
        message: `Conta temporariamente bloqueada após ${MAX_LOGIN_ATTEMPTS} tentativas inválidas. Aguarde ${LOCK_MINUTES} minutos.`,
      };
    }

    return {
      ok: false,
      status: 401,
      message: 'Usuário ou senha inválidos.',
    };
  }

  if (userRecord.active !== 1) {
    return {
      ok: false,
      status: 403,
      message: 'Usuário inativo. Contate o administrador.',
    };
  }

  const memberships = getUserMemberships(db, userRecord.id);
  if (memberships.length === 0) {
    return {
      ok: false,
      status: 403,
      message: 'Usuário não possui vínculo ativo com nenhuma empresa.',
    };
  }

  let selectedCompanyId = memberships[0].company_id;
  if (requestedCompanyCnpjOrId?.companyId) {
    const found = memberships.find((m) => m.company_id === requestedCompanyCnpjOrId.companyId);
    if (!found) {
      return {
        ok: false,
        status: 403,
        message: 'Usuário não está vinculado à empresa informada.',
      };
    }
    selectedCompanyId = found.company_id;
  } else if (requestedCompanyCnpjOrId?.cnpj) {
    const norm = normalizeCnpj(requestedCompanyCnpjOrId.cnpj);
    const found = memberships.find((m) => m.cnpj === norm);
    if (!found) {
      return {
        ok: false,
        status: 403,
        message: 'Usuário não está vinculado ao CNPJ informado.',
      };
    }
    selectedCompanyId = found.company_id;
  }

  db.prepare('DELETE FROM login_attempts WHERE rate_key = ?').run(rateKey);

  const user = getUserWithPermissions(db, userRecord.id, selectedCompanyId)!;
  const session = createSession(db, user.id, selectedCompanyId, ipAddress);

  logAudit(db, {
    companyId: selectedCompanyId,
    userId: user.id,
    username: user.username,
    roleName: user.role_name,
    action: 'LOGIN',
    entity: 'user_sessions',
    entityId: user.id,
    details: `Sessão iniciada na empresa ${user.company_trade_name} (${user.company_cnpj})`,
  });

  return {
    ok: true,
    user,
    token: session.token,
    expiresAt: session.expiresAt,
  };
}

export function changeOwnPassword(
  db: Database.Database,
  actor: UserPublic,
  currentToken: string | undefined,
  currentPassword: string,
  newPassword: string,
): void {
  if (newPassword.length < 6) {
    const err = new Error('A nova senha deve ter pelo menos 6 caracteres.');
    (err as Error & { status?: number }).status = 400;
    throw err;
  }

  runInImmediateTransaction(db, () => {
    const row = db
      .prepare('SELECT password_hash, password_salt FROM users WHERE id = ?')
      .get(actor.id) as { password_hash: string; password_salt: string } | undefined;

    if (!row || !verifyPassword(currentPassword, row.password_salt, row.password_hash)) {
      const err = new Error('Senha atual incorreta.');
      (err as Error & { status?: number }).status = 403;
      throw err;
    }

    const next = hashPassword(newPassword);
    db.prepare(
      `UPDATE users SET password_hash = ?, password_salt = ?, updated_at = datetime('now') WHERE id = ?`,
    ).run(next.hash, next.salt, actor.id);

    // Revoke other sessions so stolen tokens cannot persist after password change
    revokeAllUserSessions(db, actor.id, currentToken);

    logAudit(db, {
      companyId: actor.company_id,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'CHANGE_PASSWORD',
      entity: 'users',
      entityId: actor.id,
      details: 'Senha alterada pelo próprio usuário (demais sessões revogadas)',
    });
  });
}

export function initializeCompanyDefaults(
  db: Database.Database,
  companyId: number,
  taxRegime: TaxRegime,
  demoMode: boolean,
): void {
  db.prepare(
    `INSERT OR IGNORE INTO company_settings (
      company_id, alert_days_before_expiry, operator_max_discount_bps,
      tax_regime, simples_das_bps, presumido_irpj_csll_bps, backup_interval_hours, demo_mode
    ) VALUES (?, 15, 500, ?, 400, 228, 24, ?)`,
  ).run(companyId, taxRegime, demoMode ? 1 : 0);

  const insertPm = db.prepare(
    `INSERT OR IGNORE INTO payment_methods (company_id, code, name, fee_bps, settlement_days, is_physical_cash, active)
     VALUES (?, ?, ?, ?, ?, ?, 1)`,
  );
  insertPm.run(companyId, 'CASH', 'Dinheiro', 0, 0, 1);
  insertPm.run(companyId, 'PIX', 'Pix', 0, 0, 0);
  insertPm.run(companyId, 'DEBIT', 'Cartão de Débito', 199, 1, 0);
  insertPm.run(companyId, 'CREDIT', 'Cartão de Crédito', 349, 30, 0);

  const insertTax = db.prepare(
    `INSERT OR IGNORE INTO tax_rules (company_id, name, description, icms_bps, pis_bps, cofins_bps, extra_bps, total_bps, active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
  );
  insertTax.run(
    companyId,
    'Simples Nacional Padrão (4,00%)',
    'Faixa inicial Anexo I para mercadorias gerais',
    125,
    65,
    110,
    100,
    400,
  );
  insertTax.run(
    companyId,
    'Cesta Básica / Reduzida (1,50%)',
    'Alíquota reduzida estimada para alimentos essenciais',
    50,
    30,
    70,
    0,
    150,
  );
  insertTax.run(
    companyId,
    'Bebidas e Tributação Integral (7,50%)',
    'Bebidas industrializadas e itens com carga tributária maior',
    400,
    65,
    285,
    0,
    750,
  );
  insertTax.run(
    companyId,
    'Substituição Tributária / Isento (0,00%)',
    'Itens com recolhimento antecipado ou isenção gerencial',
    0,
    0,
    0,
    0,
    0,
  );

  const insertFinCat = db.prepare(
    `INSERT OR IGNORE INTO financial_categories (company_id, name, transaction_type, is_operational, active)
     VALUES (?, ?, ?, ?, 1)`,
  );
  insertFinCat.run(companyId, 'Vendas PDV', 'receita', 1);
  insertFinCat.run(companyId, 'Vendas Externas', 'receita', 1);
  insertFinCat.run(companyId, 'Liquidação Cartão / Recebíveis', 'receita', 1);
  insertFinCat.run(companyId, 'Outras Receitas', 'receita', 1);
  insertFinCat.run(companyId, 'Estornos', 'receita', 0);
  insertFinCat.run(companyId, 'Fornecedores', 'despesa', 1);
  insertFinCat.run(companyId, 'Utilidades', 'despesa', 1);
  insertFinCat.run(companyId, 'Operacional', 'despesa', 1);
  insertFinCat.run(companyId, 'Aluguel', 'despesa', 1);
  insertFinCat.run(companyId, 'Folha / Serviços', 'despesa', 1);
}

export function bootstrapFirstAdmin(
  db: Database.Database,
  input: {
    username: string;
    fullName: string;
    password: string;
    companyCnpj?: string;
    companyLegalName?: string;
    companyTradeName?: string;
    companyAddress?: string;
    companyPhone?: string;
    companyEmail?: string;
    companyTaxRegime?: TaxRegime;
    companyModality?: CompanyModality;
    createDemoCashier?: boolean;
    demoCashierPassword?: string;
    enableDemoData?: boolean;
  },
  seedDemoFn?: (
    primaryCompanyId: number,
    adminId: number,
    cashierId: number | null,
    financeDemoPassword: string | null,
  ) => void,
): { admin: UserPublic } {
  return runInImmediateTransaction(db, () => {
    if (hasAnyAdmin(db)) {
      const err = new Error('O cadastro inicial do administrador já foi concluído e está bloqueado.');
      (err as Error & { status?: number }).status = 403;
      throw err;
    }

    const rawCnpj = input.companyCnpj?.trim() || '11.222.333/0001-81';
    if (!isValidCnpj(rawCnpj)) {
      const err = new Error('CNPJ inválido. Informe um CNPJ válido com 14 dígitos.');
      (err as Error & { status?: number }).status = 400;
      throw err;
    }
    const cleanCnpj = normalizeCnpj(rawCnpj);
    const legalName = input.companyLegalName?.trim() || 'Mercearia Bom Preço Ltda';
    const tradeName = input.companyTradeName?.trim() || 'Mercearia Bom Preço';
    const taxRegime: TaxRegime = input.companyTaxRegime || 'simples_nacional';
    const modality: CompanyModality = input.companyModality || 'integrated';
    const enableDemo = Boolean(input.enableDemoData);

    const compRes = db
      .prepare(
        `INSERT INTO companies (
          cnpj, legal_name, trade_name, address, phone, email, tax_regime, modality, active, is_demo
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0)`,
      )
      .run(
        cleanCnpj,
        legalName,
        tradeName,
        input.companyAddress?.trim() || 'Rua das Palmeiras, 145 - Centro',
        input.companyPhone?.trim() || '(11) 3456-7890',
        input.companyEmail?.trim() || 'contato@merceariabompreco.com.br',
        taxRegime,
        modality,
      );
    const primaryCompanyId = Number(compRes.lastInsertRowid);
    initializeCompanyDefaults(db, primaryCompanyId, taxRegime, enableDemo);

    const adminRole = db.prepare(`SELECT id FROM roles WHERE slug = 'admin'`).get() as { id: number };
    const cashierRole = db.prepare(`SELECT id FROM roles WHERE slug = 'cashier'`).get() as {
      id: number;
    };

    const { salt, hash } = hashPassword(input.password);
    const adminRes = db
      .prepare(
        `INSERT INTO users (username, full_name, password_hash, password_salt, active, is_demo)
         VALUES (?, ?, ?, ?, 1, 0)`,
      )
      .run(input.username.trim(), input.fullName.trim(), hash, salt);
    const adminId = Number(adminRes.lastInsertRowid);

    db.prepare(
      `INSERT INTO company_users (company_id, user_id, role_id, active, is_default, is_demo)
       VALUES (?, ?, ?, 1, 1, 0)`,
    ).run(primaryCompanyId, adminId, adminRole.id);

    let cashierId: number | null = null;
    if (input.createDemoCashier && input.demoCashierPassword) {
      const cHash = hashPassword(input.demoCashierPassword);
      const cRes = db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, password_salt, active, is_demo)
           VALUES (?, ?, ?, ?, 1, 1)`,
        )
        .run('caixa', 'Operador de Caixa (Demo)', cHash.hash, cHash.salt);
      cashierId = Number(cRes.lastInsertRowid);

      db.prepare(
        `INSERT INTO company_users (company_id, user_id, role_id, active, is_default, is_demo)
         VALUES (?, ?, ?, 1, 1, 1)`,
      ).run(primaryCompanyId, cashierId, cashierRole.id);
    }

    if (enableDemo && seedDemoFn) {
      seedDemoFn(primaryCompanyId, adminId, cashierId, input.demoCashierPassword || input.password);
    }

    logAudit(db, {
      companyId: primaryCompanyId,
      userId: adminId,
      username: input.username.trim(),
      roleName: 'Administrador',
      action: 'BOOTSTRAP_ADMIN',
      entity: 'companies',
      entityId: primaryCompanyId,
      details: `Empresa ${tradeName} (${formatCnpj(cleanCnpj)}) e administrador inicial configurados`,
    });

    return { admin: getUserWithPermissions(db, adminId, primaryCompanyId)! };
  });
}

export function registerIsolatedCompany(
  db: Database.Database,
  input: {
    cnpj: string;
    legal_name: string;
    trade_name: string;
    address?: string;
    phone?: string;
    email?: string;
    tax_regime?: TaxRegime;
    modality?: CompanyModality;
    admin_username: string;
    admin_full_name: string;
    admin_password: string;
  },
): { companyId: number; admin: UserPublic } {
  if (!isValidCnpj(input.cnpj)) {
    const err = new Error('CNPJ inválido. Verifique os 14 dígitos informados.');
    (err as Error & { status?: number }).status = 400;
    throw err;
  }
  const cleanCnpj = normalizeCnpj(input.cnpj);
  if (!input.legal_name.trim() || !input.trade_name.trim()) {
    const err = new Error('Razão social e nome fantasia são obrigatórios.');
    (err as Error & { status?: number }).status = 400;
    throw err;
  }
  if (input.admin_username.trim().length < 3 || input.admin_password.length < 6) {
    const err = new Error('Usuário (mín. 3 caracteres) e senha (mín. 6 caracteres) são obrigatórios.');
    (err as Error & { status?: number }).status = 400;
    throw err;
  }

  return runInImmediateTransaction(db, () => {
    const existingCompany = db.prepare('SELECT id FROM companies WHERE cnpj = ?').get(cleanCnpj);
    if (existingCompany) {
      const err = new Error('Já existe uma empresa cadastrada com este CNPJ.');
      (err as Error & { status?: number }).status = 409;
      throw err;
    }

    const existingUser = db
      .prepare('SELECT id FROM users WHERE LOWER(username) = ?')
      .get(input.admin_username.trim().toLowerCase());
    if (existingUser) {
      const err = new Error('Nome de usuário já está em uso.');
      (err as Error & { status?: number }).status = 409;
      throw err;
    }

    const taxRegime: TaxRegime = input.tax_regime || 'simples_nacional';
    const modality: CompanyModality = input.modality || 'integrated';
    const compRes = db
      .prepare(
        `INSERT INTO companies (
          cnpj, legal_name, trade_name, address, phone, email, tax_regime, modality, active, is_demo
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0)`,
      )
      .run(
        cleanCnpj,
        input.legal_name.trim(),
        input.trade_name.trim(),
        input.address?.trim() || '',
        input.phone?.trim() || '',
        input.email?.trim() || '',
        taxRegime,
        modality,
      );
    const companyId = Number(compRes.lastInsertRowid);
    initializeCompanyDefaults(db, companyId, taxRegime, false);

    const adminRole = db.prepare(`SELECT id FROM roles WHERE slug = 'admin'`).get() as { id: number };
    const { salt, hash } = hashPassword(input.admin_password);
    const uRes = db
      .prepare(
        `INSERT INTO users (username, full_name, password_hash, password_salt, active, is_demo)
         VALUES (?, ?, ?, ?, 1, 0)`,
      )
      .run(input.admin_username.trim(), input.admin_full_name.trim(), hash, salt);
    const userId = Number(uRes.lastInsertRowid);

    db.prepare(
      `INSERT INTO company_users (company_id, user_id, role_id, active, is_default, is_demo)
       VALUES (?, ?, ?, 1, 1, 0)`,
    ).run(companyId, userId, adminRole.id);

    logAudit(db, {
      companyId,
      userId,
      username: input.admin_username.trim(),
      roleName: 'Administrador',
      action: 'REGISTER_COMPANY',
      entity: 'companies',
      entityId: companyId,
      details: `Nova empresa registrada: ${input.trade_name.trim()} (${formatCnpj(cleanCnpj)}, modalidade ${modality})`,
    });

    return {
      companyId,
      admin: getUserWithPermissions(db, userId, companyId)!,
    };
  });
}
