import { Router } from 'express';
import { getDb } from '../db/connection.ts';
import { seedDemoCompaniesData } from '../db/seed.ts';
import { requireAuth, type AuthenticatedRequest } from '../middleware/auth.ts';
import {
  authenticateUser,
  bootstrapFirstAdmin,
  changeOwnPassword,
  createSession,
  hasAnyAdmin,
  registerIsolatedCompany,
  revokeSessionByToken,
  switchSessionCompany,
} from '../services/authService.ts';
import { logAudit } from '../services/auditService.ts';
import { formatCnpj } from '../../shared/cnpj.ts';

export const authRouter = Router();

authRouter.get('/status', (_req, res) => {
  const db = getDb();
  const needsBootstrap = !hasAnyAdmin(db);

  // Only expose demo company hints when demo_mode is active (never expose private company details)
  const demoCompanies = db
    .prepare(
      `SELECT c.id, c.cnpj, c.trade_name, c.modality
       FROM companies c
       JOIN company_settings cs ON cs.company_id = c.id
       WHERE cs.demo_mode = 1 AND c.active = 1
       ORDER BY c.id ASC`,
    )
    .all() as { id: number; cnpj: string; trade_name: string; modality: string }[];

  res.json({
    needsBootstrap,
    demoMode: demoCompanies.length > 0,
    demoCompanies: demoCompanies.map((c) => ({
      ...c,
      cnpj_formatted: formatCnpj(c.cnpj),
    })),
  });
});

authRouter.post('/bootstrap-admin', (req, res) => {
  const db = getDb();
  const {
    username,
    full_name,
    password,
    company_cnpj,
    company_legal_name,
    company_trade_name,
    company_address,
    company_phone,
    company_email,
    company_tax_regime,
    company_modality,
    create_demo_cashier,
    demo_cashier_password,
    enable_demo_data,
  } = req.body || {};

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

  if (create_demo_cashier && (typeof demo_cashier_password !== 'string' || demo_cashier_password.length < 4)) {
    res.status(400).json({
      error: 'A senha das contas de demonstração deve ter pelo menos 4 caracteres.',
    });
    return;
  }

  try {
    const { admin } = bootstrapFirstAdmin(
      db,
      {
        username,
        fullName: full_name,
        password,
        companyCnpj: company_cnpj,
        companyLegalName: company_legal_name,
        companyTradeName: company_trade_name,
        companyAddress: company_address,
        companyPhone: company_phone,
        companyEmail: company_email,
        companyTaxRegime: company_tax_regime,
        companyModality: company_modality,
        createDemoCashier: Boolean(create_demo_cashier),
        demoCashierPassword: demo_cashier_password,
        enableDemoData: enable_demo_data !== false,
      },
      (primaryCompanyId, adminId, cashierId, finDemoPassword) => {
        seedDemoCompaniesData(db, primaryCompanyId, adminId, cashierId, finDemoPassword);
      },
    );

    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const session = createSession(db, admin.id, admin.company_id, ip);
    res.status(201).json({
      user: admin,
      token: session.token,
      expiresAt: session.expiresAt,
    });
  } catch (err) {
    const status = (err as Error & { status?: number }).status || 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

authRouter.post('/register-company', (req, res) => {
  const db = getDb();
  if (!hasAnyAdmin(db)) {
    res.status(403).json({
      error: 'Conclua primeiro a configuração inicial do administrador do sistema.',
    });
    return;
  }

  try {
    const b = req.body || {};
    const result = registerIsolatedCompany(db, {
      cnpj: String(b.cnpj ?? b.company_cnpj ?? ''),
      legal_name: String(b.legal_name ?? b.company_legal_name ?? ''),
      trade_name: String(b.trade_name ?? b.company_trade_name ?? ''),
      address: typeof (b.address ?? b.company_address) === 'string' ? String(b.address ?? b.company_address) : undefined,
      phone: typeof (b.phone ?? b.company_phone) === 'string' ? String(b.phone ?? b.company_phone) : undefined,
      email: typeof (b.email ?? b.company_email) === 'string' ? String(b.email ?? b.company_email) : undefined,
      tax_regime: b.tax_regime ?? b.company_tax_regime,
      modality: b.modality ?? b.company_modality,
      admin_username: String(b.admin_username ?? b.username ?? ''),
      admin_full_name: String(b.admin_full_name ?? b.full_name ?? ''),
      admin_password: String(b.admin_password ?? b.password ?? ''),
    });
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const session = createSession(db, result.admin.id, result.companyId, ip);
    res.status(201).json({
      user: result.admin,
      token: session.token,
      expiresAt: session.expiresAt,
    });
  } catch (err) {
    const status = (err as Error & { status?: number }).status || 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

authRouter.post('/login', (req, res) => {
  const { username, password, cnpj, company_id } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
    res.status(400).json({ error: 'Informe usuário e senha.' });
    return;
  }

  const db = getDb();
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const result = authenticateUser(db, username, password, ip, {
    cnpj: typeof cnpj === 'string' && cnpj.trim() ? cnpj : undefined,
    companyId: company_id ? Number(company_id) : undefined,
  });
  if (!result.ok) {
    const errRes = result as { ok: false; status: number; message: string };
    res.status(errRes.status).json({ error: errRes.message });
    return;
  }

  res.json({
    user: result.user,
    token: result.token,
    expiresAt: result.expiresAt,
  });
});

authRouter.post('/switch-company', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const companyId = Number(req.body?.company_id);
    if (!Number.isFinite(companyId)) {
      res.status(400).json({ error: 'Informe a empresa de destino.' });
      return;
    }
    const updatedUser = switchSessionCompany(db, req.authToken!, req.user!, companyId);
    res.json({ user: updatedUser });
  } catch (err) {
    const status = (err as Error & { status?: number }).status || 403;
    res.status(status).json({ error: (err as Error).message });
  }
});

authRouter.post('/change-password', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const { current_password, new_password } = req.body || {};
    if (typeof current_password !== 'string' || typeof new_password !== 'string') {
      res.status(400).json({ error: 'Informe a senha atual e a nova senha.' });
      return;
    }
    changeOwnPassword(db, req.user!, req.authToken, current_password, new_password);
    res.json({ ok: true, message: 'Senha alterada com sucesso.' });
  } catch (err) {
    const status = (err as Error & { status?: number }).status || 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

authRouter.post('/logout', requireAuth, (req: AuthenticatedRequest, res) => {
  const db = getDb();
  if (req.authToken) {
    revokeSessionByToken(db, req.authToken);
  }
  if (req.user) {
    logAudit(db, {
      companyId: req.companyId,
      userId: req.user.id,
      username: req.user.username,
      roleName: req.user.role_name,
      action: 'LOGOUT',
      entity: 'user_sessions',
      entityId: req.user.id,
      details: 'Sessão encerrada pelo usuário',
    });
  }
  res.json({ ok: true });
});

authRouter.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user });
});
