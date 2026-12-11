import { Router } from 'express';
import { getDb, runInImmediateTransaction } from '../db/connection.ts';
import {
  requireAuth,
  requireModality,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { BusinessError } from '../services/inventoryService.ts';
import { cancelSale, createSale, getSaleReceipt, listSales } from '../services/salesService.ts';
import {
  addCashMovement,
  closeCashSession,
  getActiveCashSession,
  listCashSessions,
  openCashSession,
} from '../services/financeService.ts';
import { logAudit } from '../services/auditService.ts';
import { PERMISSIONS } from '../../shared/permissions.ts';

export const salesRouter = Router();

salesRouter.use(['/payment-methods', '/cash-sessions', '/sales'], requireAuth);

salesRouter.get('/payment-methods', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM payment_methods WHERE company_id = ? ORDER BY id ASC')
    .all(req.companyId!) as Record<string, unknown>[];
  res.json({
    paymentMethods: rows.map((r) => ({
      ...r,
      is_physical_cash: r.is_physical_cash === 1,
      active: r.active === 1,
    })),
  });
});

salesRouter.put('/payment-methods/:id', requirePermission(PERMISSIONS.SETTINGS_MANAGE), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const cid = req.companyId!;
  const id = Number(req.params.id);
  const { fee_bps, settlement_days, active } = req.body || {};
  const pm = db
    .prepare('SELECT * FROM payment_methods WHERE id = ? AND company_id = ?')
    .get(id, cid) as Record<string, unknown> | undefined;
  if (!pm) {
    res.status(404).json({ error: 'Forma de pagamento não encontrada nesta empresa.' });
    return;
  }
  const nextFee = fee_bps !== undefined ? Math.max(0, Math.round(Number(fee_bps))) : Number(pm.fee_bps);
  const nextDays =
    settlement_days !== undefined ? Math.max(0, Math.round(Number(settlement_days))) : Number(pm.settlement_days);
  const nextActive = active !== undefined ? (active ? 1 : 0) : Number(pm.active);

  runInImmediateTransaction(db, () => {
    db.prepare(
      `UPDATE payment_methods SET fee_bps = ?, settlement_days = ?, active = ? WHERE id = ? AND company_id = ?`,
    ).run(nextFee, nextDays, nextActive, id, cid);
    logAudit(db, {
      companyId: cid,
      userId: req.user!.id,
      username: req.user!.username,
      roleName: req.user!.role_name,
      action: 'UPDATE_PAYMENT_METHOD',
      entity: 'payment_methods',
      entityId: id,
      details: `Forma de pagamento ${pm.name} atualizada (taxa ${nextFee} bps, prazo D+${nextDays})`,
    });
  });

  const updated = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(id) as Record<
    string,
    unknown
  >;
  res.json({
    paymentMethod: {
      ...updated,
      is_physical_cash: updated.is_physical_cash === 1,
      active: updated.active === 1,
    },
  });
});

salesRouter.get('/cash-sessions/active', requirePermission(PERMISSIONS.CASH_OPEN_CLOSE_OWN), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  res.json({ session: getActiveCashSession(db, req.companyId!, req.user!.id) });
});

salesRouter.get('/cash-sessions', requirePermission(PERMISSIONS.CASH_OPEN_CLOSE_OWN), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  res.json({ sessions: listCashSessions(db, req.user!) });
});

salesRouter.post('/cash-sessions/open', requirePermission(PERMISSIONS.CASH_OPEN_CLOSE_OWN), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const { opening_balance_cents, notes } = req.body || {};
    const session = openCashSession(db, req.user!, Number(opening_balance_cents ?? 0), notes);
    res.status(201).json({ session });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

salesRouter.post('/cash-sessions/:id/movements', requirePermission(PERMISSIONS.CASH_OPEN_CLOSE_OWN), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const session = addCashMovement(db, req.user!, Number(req.params.id), req.body);
    res.status(201).json({ session });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

salesRouter.post('/cash-sessions/:id/close', requirePermission(PERMISSIONS.CASH_OPEN_CLOSE_OWN), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const { counted_cash_cents, notes } = req.body || {};
    const session = closeCashSession(db, req.user!, Number(req.params.id), Number(counted_cash_cents ?? 0), notes);
    res.json({ session });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

salesRouter.get('/sales', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const canReadOwn = req.user!.permissions.includes(PERMISSIONS.SALES_READ_OWN);
  const canReadAll = req.user!.permissions.includes(PERMISSIONS.SALES_READ_ALL);
  if (!canReadOwn && !canReadAll) {
    res.status(403).json({ error: 'Sem permissão para consultar vendas.' });
    return;
  }
  const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : undefined;
  const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : undefined;
  res.json({ sales: listSales(db, req.user!, { startDate, endDate }) });
});

salesRouter.get('/sales/:id', (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const sale = getSaleReceipt(db, req.user!, Number(req.params.id));
    res.json({ sale });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

salesRouter.post(
  '/sales',
  requirePermission(PERMISSIONS.SALES_CREATE),
  requireModality('integrated'),
  (req: AuthenticatedRequest, res) => {
    try {
      const db = getDb();
      const result = createSale(db, req.user!, req.body);
      res.status(result.idempotent ? 200 : 201).json(result);
    } catch (err) {
      const status = err instanceof BusinessError ? err.status : 400;
      res.status(status).json({ error: (err as Error).message });
    }
  },
);

salesRouter.post('/sales/:id/cancel', requirePermission(PERMISSIONS.SALES_CANCEL), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const sale = cancelSale(db, req.user!, Number(req.params.id), req.body);
    res.json({ sale });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});
