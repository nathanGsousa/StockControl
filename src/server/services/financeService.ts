import type Database from 'better-sqlite3';
import { runInImmediateTransaction } from '../db/connection.ts';
import { logAudit } from './auditService.ts';
import { BusinessError, listProducts } from './inventoryService.ts';
import { addDaysIsoDate, formatDateBR, todayIsoDate } from '../../shared/formatters.ts';
import { formatCnpj, isValidCnpj, normalizeCnpj } from '../../shared/cnpj.ts';
import { PERMISSIONS } from '../../shared/permissions.ts';
import type {
  AccountPayable,
  AccountReceivable,
  CashSession,
  CashSessionMovement,
  Company,
  CompanyModality,
  CompanySettings,
  DashboardPayload,
  DashboardSeriesPoint,
  FinancialSummary,
  FinancialTransaction,
  TaxEstimate,
  TaxRegime,
  TaxRule,
  UserPublic,
} from '../../shared/types.ts';

export function getCompanyById(db: Database.Database, companyId: number): Company {
  const row = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as
    | (Omit<Company, 'active' | 'is_demo' | 'cnpj_formatted'> & { active: number; is_demo: number })
    | undefined;
  if (!row) {
    throw new BusinessError('Empresa não encontrada.', 404);
  }
  return {
    ...row,
    cnpj_formatted: formatCnpj(row.cnpj),
    active: row.active === 1,
    is_demo: row.is_demo === 1,
  };
}

export function getCompanySettings(db: Database.Database, companyId: number): CompanySettings {
  const company = getCompanyById(db, companyId);
  const row = db
    .prepare('SELECT * FROM company_settings WHERE company_id = ?')
    .get(companyId) as Omit<CompanySettings, 'demo_mode' | 'company'> & { demo_mode: number };
  return {
    ...row,
    demo_mode: row.demo_mode === 1,
    company,
  };
}

export function updateCompanySettings(
  db: Database.Database,
  actor: UserPublic,
  input: Partial<{
    cnpj: string;
    legal_name: string;
    trade_name: string;
    address: string;
    phone: string;
    email: string;
    modality: CompanyModality;
    alert_days_before_expiry: number;
    operator_max_discount_bps: number;
    tax_regime: TaxRegime;
    simples_das_bps: number;
    presumido_irpj_csll_bps: number;
    backup_interval_hours: number;
  }>,
): CompanySettings {
  return runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const current = getCompanySettings(db, cid);
    const alertDays = input.alert_days_before_expiry ?? current.alert_days_before_expiry;
    const maxDisc = input.operator_max_discount_bps ?? current.operator_max_discount_bps;
    const backupHours = input.backup_interval_hours ?? current.backup_interval_hours;
    if (alertDays < 1 || maxDisc < 0 || maxDisc > 10000 || backupHours < 1) {
      throw new BusinessError('Parâmetros de configuração fora dos limites válidos.');
    }

    let nextCnpj = current.company.cnpj;
    if (input.cnpj !== undefined && input.cnpj.trim()) {
      if (!isValidCnpj(input.cnpj)) {
        throw new BusinessError('CNPJ inválido. Informe um CNPJ válido de 14 dígitos.');
      }
      nextCnpj = normalizeCnpj(input.cnpj);
      if (nextCnpj !== current.company.cnpj) {
        const dup = db
          .prepare('SELECT id FROM companies WHERE cnpj = ? AND id != ?')
          .get(nextCnpj, cid);
        if (dup) {
          throw new BusinessError('Já existe outra empresa cadastrada com este CNPJ.', 409);
        }
      }
    }

    const nextRegime = input.tax_regime ?? current.tax_regime;
    const nextModality = input.modality ?? current.company.modality;

    db.prepare(
      `UPDATE companies
       SET cnpj = ?, legal_name = ?, trade_name = ?, address = ?, phone = ?, email = ?,
           tax_regime = ?, modality = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(
      nextCnpj,
      input.legal_name?.trim() || current.company.legal_name,
      input.trade_name?.trim() || current.company.trade_name,
      input.address !== undefined ? input.address.trim() : current.company.address,
      input.phone !== undefined ? input.phone.trim() : current.company.phone,
      input.email !== undefined ? input.email.trim() : current.company.email,
      nextRegime,
      nextModality,
      cid,
    );

    db.prepare(
      `UPDATE company_settings
       SET alert_days_before_expiry = ?, operator_max_discount_bps = ?,
           tax_regime = ?, simples_das_bps = ?, presumido_irpj_csll_bps = ?,
           backup_interval_hours = ?, updated_at = datetime('now')
       WHERE company_id = ?`,
    ).run(
      alertDays,
      maxDisc,
      nextRegime,
      input.simples_das_bps ?? current.simples_das_bps,
      input.presumido_irpj_csll_bps ?? current.presumido_irpj_csll_bps,
      backupHours,
      cid,
    );

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'UPDATE_SETTINGS',
      entity: 'companies',
      entityId: cid,
      details: `Configurações da empresa atualizadas (modalidade: ${nextModality}, regime: ${nextRegime})`,
    });

    return getCompanySettings(db, cid);
  });
}

function hydrateCashSession(
  db: Database.Database,
  companyId: number,
  row: Record<string, unknown>,
): CashSession {
  const sessionId = Number(row.id);

  const salesAgg = db
    .prepare(
      `SELECT pm.code, COALESCE(SUM(s.net_cents), 0) AS total_cents
       FROM sales s
       JOIN payment_methods pm ON pm.id = s.payment_method_id
       WHERE s.company_id = ? AND s.cash_session_id = ? AND s.status = 'concluida'
       GROUP BY pm.code`,
    )
    .all(companyId, sessionId) as { code: string; total_cents: number }[];

  const byCode = new Map(salesAgg.map((r) => [r.code, r.total_cents]));
  const cashSales = byCode.get('CASH') ?? 0;
  const pixSales = byCode.get('PIX') ?? 0;
  const debitSales = byCode.get('DEBIT') ?? 0;
  const creditSales = byCode.get('CREDIT') ?? 0;

  const cashRefundRow = db
    .prepare(
      `SELECT COALESCE(SUM(s.net_cents), 0) AS refund_cents
       FROM sales s
       JOIN payment_methods pm ON pm.id = s.payment_method_id
       WHERE s.company_id = ? AND s.cash_session_id = ? AND s.status = 'cancelada' AND pm.is_physical_cash = 1`,
    )
    .get(companyId, sessionId) as { refund_cents: number };

  const movements = db
    .prepare(
      `SELECT m.*, u.username
       FROM cash_movements m
       JOIN users u ON u.id = m.user_id
       WHERE m.company_id = ? AND m.cash_session_id = ?
       ORDER BY m.created_at DESC, m.id DESC`,
    )
    .all(companyId, sessionId) as CashSessionMovement[];

  let suprimentos = 0;
  let sangrias = 0;
  for (const m of movements) {
    if (m.movement_type === 'suprimento') suprimentos += m.amount_cents;
    if (m.movement_type === 'sangria') sangrias += m.amount_cents;
  }

  const opening = Number(row.opening_balance_cents);
  const expectedCash =
    opening + cashSales + suprimentos - sangrias - cashRefundRow.refund_cents;

  return {
    id: sessionId,
    company_id: companyId,
    user_id: Number(row.user_id),
    username: row.username as string | undefined,
    full_name: row.full_name as string | undefined,
    status: row.status as 'aberto' | 'fechado',
    opening_balance_cents: opening,
    expected_cash_cents:
      row.expected_cash_cents !== null && row.expected_cash_cents !== undefined
        ? Number(row.expected_cash_cents)
        : expectedCash,
    counted_cash_cents:
      row.counted_cash_cents !== null && row.counted_cash_cents !== undefined
        ? Number(row.counted_cash_cents)
        : null,
    difference_cents:
      row.difference_cents !== null && row.difference_cents !== undefined
        ? Number(row.difference_cents)
        : null,
    cash_sales_cents: cashSales,
    pix_sales_cents: pixSales,
    debit_sales_cents: debitSales,
    credit_sales_cents: creditSales,
    suprimentos_cents: suprimentos,
    sangrias_cents: sangrias,
    cash_refunds_cents: cashRefundRow.refund_cents,
    notes: (row.notes as string | null) ?? null,
    opened_at: row.opened_at as string,
    closed_at: (row.closed_at as string | null) ?? null,
    movements,
  };
}

export function getActiveCashSession(
  db: Database.Database,
  companyId: number,
  userId: number,
): CashSession | null {
  const row = db
    .prepare(
      `SELECT cs.*, u.username, u.full_name
       FROM cash_sessions cs
       JOIN users u ON u.id = cs.user_id
       WHERE cs.company_id = ? AND cs.user_id = ? AND cs.status = 'aberto'
       ORDER BY cs.id DESC LIMIT 1`,
    )
    .get(companyId, userId) as Record<string, unknown> | undefined;
  return row ? hydrateCashSession(db, companyId, row) : null;
}

export function listCashSessions(db: Database.Database, actor: UserPublic): CashSession[] {
  const cid = actor.company_id;
  const canReadAll = actor.permissions.includes(PERMISSIONS.CASH_READ_ALL);
  const rows = db
    .prepare(
      `SELECT cs.*, u.username, u.full_name
       FROM cash_sessions cs
       JOIN users u ON u.id = cs.user_id
       WHERE cs.company_id = ? ${canReadAll ? '' : 'AND cs.user_id = ?'}
       ORDER BY cs.opened_at DESC, cs.id DESC
       LIMIT 50`,
    )
    .all(...(canReadAll ? [cid] : [cid, actor.id])) as Record<string, unknown>[];
  return rows.map((r) => hydrateCashSession(db, cid, r));
}

export function openCashSession(
  db: Database.Database,
  actor: UserPublic,
  openingBalanceCents: number,
  notes?: string,
): CashSession {
  if (openingBalanceCents < 0) {
    throw new BusinessError('O saldo de abertura não pode ser negativo.');
  }
  return runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const existing = getActiveCashSession(db, cid, actor.id);
    if (existing) {
      throw new BusinessError('Você já possui uma sessão de caixa aberta nesta empresa.', 409);
    }

    const res = db
      .prepare(
        `INSERT INTO cash_sessions (company_id, user_id, status, opening_balance_cents, notes, is_demo)
         VALUES (?, ?, 'aberto', ?, ?, 0)`,
      )
      .run(cid, actor.id, Math.round(openingBalanceCents), notes?.trim() || null);

    const sessionId = Number(res.lastInsertRowid);
    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'OPEN_CASH_SESSION',
      entity: 'cash_sessions',
      entityId: sessionId,
      details: `Caixa #${sessionId} aberto com R$ ${(openingBalanceCents / 100).toFixed(2)}`,
    });

    const row = db
      .prepare(
        `SELECT cs.*, u.username, u.full_name FROM cash_sessions cs JOIN users u ON u.id = cs.user_id WHERE cs.id = ? AND cs.company_id = ?`,
      )
      .get(sessionId, cid) as Record<string, unknown>;
    return hydrateCashSession(db, cid, row);
  });
}

export function addCashMovement(
  db: Database.Database,
  actor: UserPublic,
  sessionId: number,
  input: { movement_type: 'suprimento' | 'sangria'; amount_cents: number; notes?: string },
): CashSession {
  if (input.amount_cents <= 0) {
    throw new BusinessError('O valor da movimentação deve ser maior que zero.');
  }
  return runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const sessionRow = db
      .prepare(
        `SELECT cs.*, u.username, u.full_name FROM cash_sessions cs JOIN users u ON u.id = cs.user_id WHERE cs.id = ? AND cs.company_id = ?`,
      )
      .get(sessionId, cid) as Record<string, unknown> | undefined;
    if (!sessionRow) throw new BusinessError('Sessão de caixa não encontrada.', 404);
    if (sessionRow.status !== 'aberto') {
      throw new BusinessError('Não é possível movimentar um caixa fechado.', 409);
    }
    const canReadAll = actor.permissions.includes(PERMISSIONS.CASH_READ_ALL);
    if (!canReadAll && Number(sessionRow.user_id) !== actor.id) {
      throw new BusinessError('Você só pode movimentar seu próprio caixa.', 403);
    }

    const hydrated = hydrateCashSession(db, cid, sessionRow);
    if (input.movement_type === 'sangria' && input.amount_cents > hydrated.expected_cash_cents) {
      throw new BusinessError('Saldo em espécie na gaveta insuficiente para esta sangria.', 409);
    }

    db.prepare(
      `INSERT INTO cash_movements (company_id, cash_session_id, movement_type, amount_cents, notes, user_id, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, 0)`,
    ).run(
      cid,
      sessionId,
      input.movement_type,
      Math.round(input.amount_cents),
      input.notes?.trim() || null,
      actor.id,
    );

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: input.movement_type === 'suprimento' ? 'CASH_SUPPLY' : 'CASH_WITHDRAWAL',
      entity: 'cash_sessions',
      entityId: sessionId,
      details: `${input.movement_type} de R$ ${(input.amount_cents / 100).toFixed(2)} (transferência interna de gaveta)`,
    });

    return hydrateCashSession(db, cid, sessionRow);
  });
}

export function closeCashSession(
  db: Database.Database,
  actor: UserPublic,
  sessionId: number,
  countedCashCents: number,
  notes?: string,
): CashSession {
  if (countedCashCents < 0) {
    throw new BusinessError('O valor contado não pode ser negativo.');
  }
  return runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const row = db
      .prepare(
        `SELECT cs.*, u.username, u.full_name FROM cash_sessions cs JOIN users u ON u.id = cs.user_id WHERE cs.id = ? AND cs.company_id = ?`,
      )
      .get(sessionId, cid) as Record<string, unknown> | undefined;
    if (!row) throw new BusinessError('Sessão de caixa não encontrada.', 404);
    if (row.status === 'fechado') throw new BusinessError('Este caixa já está fechado.', 409);

    const canReadAll = actor.permissions.includes(PERMISSIONS.CASH_READ_ALL);
    if (!canReadAll && Number(row.user_id) !== actor.id) {
      throw new BusinessError('Você só pode fechar seu próprio caixa.', 403);
    }

    const hydrated = hydrateCashSession(db, cid, row);
    const expectedCash = hydrated.expected_cash_cents;
    const difference = Math.round(countedCashCents) - expectedCash;

    db.prepare(
      `UPDATE cash_sessions
       SET status = 'fechado',
           expected_cash_cents = ?,
           counted_cash_cents = ?,
           difference_cents = ?,
           notes = COALESCE(?, notes),
           closed_at = datetime('now')
       WHERE id = ? AND company_id = ?`,
    ).run(expectedCash, Math.round(countedCashCents), difference, notes?.trim() || null, sessionId, cid);

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'CLOSE_CASH_SESSION',
      entity: 'cash_sessions',
      entityId: sessionId,
      details: `Caixa #${sessionId} fechado. Esperado espécie: R$ ${(expectedCash / 100).toFixed(2)}, Contado: R$ ${(countedCashCents / 100).toFixed(2)}, Diferença: R$ ${(difference / 100).toFixed(2)}`,
    });

    const updated = db
      .prepare(
        `SELECT cs.*, u.username, u.full_name FROM cash_sessions cs JOIN users u ON u.id = cs.user_id WHERE cs.id = ? AND cs.company_id = ?`,
      )
      .get(sessionId, cid) as Record<string, unknown>;
    return hydrateCashSession(db, cid, updated);
  });
}

/**
 * Fórmulas Gerenciais Obrigatórias (F5):
 * - Faturamento bruto = Soma dos valores das vendas antes dos descontos e estornos
 * - Faturamento após descontos e estornos = Faturamento bruto - Descontos - Estornos do período
 * - Lucro bruto = Faturamento após descontos e estornos - CMV ajustado (null se finance_only sem CMV informado)
 * - Resultado líquido estimado = Lucro bruto + Outras receitas - Despesas operacionais - Impostos estimados - Taxas financeiras - Perdas de estoque
 * - Fluxo de caixa = Entradas efetivamente recebidas - Saídas efetivamente pagas
 * - Margem líquida estimada = (Resultado líquido estimado / Faturamento após descontos e estornos) * 100 (null se <= 0 ou sem CMV)
 */
export function getFinancialSummary(
  db: Database.Database,
  companyId: number,
  startDate: string,
  endDate: string,
): FinancialSummary {
  const company = getCompanyById(db, companyId);

  const salesCreated = db
    .prepare(
      `SELECT
         COUNT(CASE WHEN status = 'concluida' THEN 1 END) AS completed_count,
         COALESCE(SUM(gross_cents), 0) AS gross_sum,
         COALESCE(SUM(discount_cents), 0) AS discount_sum,
         COALESCE(SUM(CASE WHEN status = 'concluida' THEN cmv_cents ELSE 0 END), 0) AS active_cmv_sum,
         COUNT(CASE WHEN status = 'concluida' AND cmv_cents IS NOT NULL THEN 1 END) AS cmv_informed_count,
         COALESCE(SUM(CASE WHEN status = 'concluida' THEN payment_fee_cents ELSE 0 END), 0) AS fee_sum,
         COALESCE(SUM(CASE WHEN status = 'concluida' THEN tax_estimated_cents ELSE 0 END), 0) AS sale_tax_sum
       FROM sales
       WHERE company_id = ? AND date(created_at) >= date(?) AND date(created_at) <= date(?)`,
    )
    .get(companyId, startDate, endDate) as {
    completed_count: number;
    gross_sum: number;
    discount_sum: number;
    active_cmv_sum: number;
    cmv_informed_count: number;
    fee_sum: number;
    sale_tax_sum: number;
  };

  const cancelledInPeriod = db
    .prepare(
      `SELECT
         COUNT(*) AS cnt,
         COALESCE(SUM(net_cents), 0) AS estornos_net_sum
       FROM sales
       WHERE company_id = ? AND status = 'cancelada'
         AND date(cancelled_at) >= date(?) AND date(cancelled_at) <= date(?)`,
    )
    .get(companyId, startDate, endDate) as { cnt: number; estornos_net_sum: number };

  const txAgg = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN transaction_type = 'receita' AND status IN ('liquidado', 'estornado') THEN net_amount_cents ELSE 0 END), 0) AS receitas_recebidas_cents,
         COALESCE(SUM(CASE WHEN transaction_type = 'receita' AND status = 'liquidado' AND net_amount_cents > 0 THEN net_amount_cents ELSE 0 END), 0) AS inflows_cents,
         COALESCE(SUM(CASE WHEN transaction_type = 'receita' AND origin IN ('manual', 'importacao_csv') AND sale_id IS NULL AND status = 'liquidado' THEN net_amount_cents ELSE 0 END), 0) AS outras_receitas_cents,
         COALESCE(SUM(CASE WHEN transaction_type = 'receita' AND status = 'estornado' AND net_amount_cents < 0 THEN -net_amount_cents ELSE 0 END), 0) AS reversal_outflows_cents,
         COALESCE(SUM(CASE WHEN transaction_type = 'despesa' AND status = 'liquidado' THEN amount_cents ELSE 0 END), 0) AS despesas_operacionais_cents,
         COALESCE(SUM(CASE WHEN sale_id IS NULL AND status = 'liquidado' THEN COALESCE(fee_cents, 0) ELSE 0 END), 0) AS non_sale_fees_cents
       FROM financial_transactions
       WHERE company_id = ? AND date(operation_date) >= date(?) AND date(operation_date) <= date(?)`,
    )
    .get(companyId, startDate, endDate) as {
    receitas_recebidas_cents: number;
    inflows_cents: number;
    outras_receitas_cents: number;
    reversal_outflows_cents: number;
    despesas_operacionais_cents: number;
    non_sale_fees_cents: number;
  };

  // Tax estimates in period (from sales concluded or manual/imported tax entries)
  const taxAgg = db
    .prepare(
      `SELECT COALESCE(SUM(te.estimated_tax_cents), 0) AS total_tax
       FROM tax_estimates te
       LEFT JOIN sales s ON s.id = te.sale_id
       WHERE te.company_id = ?
         AND (te.sale_id IS NULL OR s.status = 'concluida')
         AND date(te.reference_date) >= date(?) AND date(te.reference_date) <= date(?)`,
    )
    .get(companyId, startDate, endDate) as { total_tax: number };

  const lossAgg = db
    .prepare(
      `SELECT COALESCE(SUM(total_cost_cents), 0) AS perdas_estoque_cents
       FROM stock_movements
       WHERE company_id = ?
         AND movement_type IN ('perda', 'avaria', 'vencido', 'estorno_avariado', 'estorno_vencido')
         AND date(created_at) >= date(?) AND date(created_at) <= date(?)`,
    )
    .get(companyId, startDate, endDate) as { perdas_estoque_cents: number };

  const pendingRec = db
    .prepare(
      `SELECT COALESCE(SUM(net_amount_cents), 0) AS total
       FROM accounts_receivable WHERE company_id = ? AND status = 'pendente'`,
    )
    .get(companyId) as { total: number };
  const pendingPay = db
    .prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM accounts_payable WHERE company_id = ? AND status = 'pendente'`,
    )
    .get(companyId) as { total: number };

  // Cumulative overall financial balance up to endDate
  const cumulativeBalanceRow = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN transaction_type = 'receita' AND status IN ('liquidado', 'estornado') THEN net_amount_cents ELSE 0 END), 0) -
         COALESCE(SUM(CASE WHEN transaction_type = 'despesa' AND status = 'liquidado' THEN amount_cents ELSE 0 END), 0) AS balance_cents
       FROM financial_transactions
       WHERE company_id = ? AND date(operation_date) <= date(?)`,
    )
    .get(companyId, endDate) as { balance_cents: number };

  const faturamentoBruto = salesCreated.gross_sum;
  const descontos = salesCreated.discount_sum;
  const estornos = cancelledInPeriod.estornos_net_sum;
  const faturamentoLiquido = faturamentoBruto - descontos - estornos;

  // In finance_only, if there are sales without ANY CMV informed, do NOT invent fake profit!
  const cmvAvailable =
    company.modality === 'integrated' ||
    salesCreated.completed_count === 0 ||
    salesCreated.cmv_informed_count > 0;

  const cmvCents = cmvAvailable ? salesCreated.active_cmv_sum : null;
  const lucroBrutoCents = cmvCents !== null ? faturamentoLiquido - cmvCents : null;

  const impostosEstimados = Math.max(taxAgg.total_tax, salesCreated.sale_tax_sum);
  const taxasFinanceiras = salesCreated.fee_sum + txAgg.non_sale_fees_cents;

  const resultadoLiquido =
    lucroBrutoCents !== null
      ? lucroBrutoCents +
        txAgg.outras_receitas_cents -
        txAgg.despesas_operacionais_cents -
        impostosEstimados -
        taxasFinanceiras -
        lossAgg.perdas_estoque_cents
      : null;

  const margemLiquidaPercent =
    resultadoLiquido !== null && faturamentoLiquido > 0
      ? Number(((resultadoLiquido / faturamentoLiquido) * 100).toFixed(2))
      : null;

  const cashInflows = txAgg.inflows_cents;
  const cashOutflows = txAgg.despesas_operacionais_cents + txAgg.reversal_outflows_cents;
  const ticketMedio =
    salesCreated.completed_count > 0 && faturamentoLiquido > 0
      ? Math.round(faturamentoLiquido / salesCreated.completed_count)
      : 0;

  return {
    modality: company.modality,
    period_start: startDate,
    period_end: endDate,
    total_sales_count: salesCreated.completed_count,
    cancelled_sales_count: cancelledInPeriod.cnt,
    ticket_medio_cents: ticketMedio,
    faturamento_bruto_cents: faturamentoBruto,
    descontos_comerciais_cents: descontos,
    estornos_periodo_cents: estornos,
    faturamento_liquido_cents: faturamentoLiquido,
    receitas_recebidas_cents: txAgg.receitas_recebidas_cents,
    outras_receitas_cents: txAgg.outras_receitas_cents,
    cmv_cents: cmvCents,
    lucro_bruto_cents: lucroBrutoCents,
    despesas_operacionais_cents: txAgg.despesas_operacionais_cents,
    taxas_pagamento_cents: taxasFinanceiras,
    perdas_estoque_cents: lossAgg.perdas_estoque_cents,
    impostos_estimados_cents: impostosEstimados,
    resultado_liquido_estimado_cents: resultadoLiquido,
    margem_liquida_percent: margemLiquidaPercent,
    fluxo_caixa_entradas_cents: cashInflows,
    fluxo_caixa_saidas_cents: cashOutflows,
    fluxo_caixa_saldo_cents: cashInflows - cashOutflows,
    saldo_financeiro_cents: cumulativeBalanceRow.balance_cents,
    recebiveis_pendentes_cents: pendingRec.total,
    pagaveis_pendentes_cents: pendingPay.total,
  };
}

export function getDashboardPayload(
  db: Database.Database,
  companyId: number,
  startDate: string,
  endDate: string,
): DashboardPayload {
  const company = getCompanyById(db, companyId);
  const summary = getFinancialSummary(db, companyId, startDate, endDate);
  const today = todayIsoDate();
  const alertDays = getCompanySettings(db, companyId).alert_days_before_expiry;
  const nearLimit = addDaysIsoDate(today, alertDays);

  let inventoryValue = 0;
  let totalProductsCount = 0;
  let unavailableProductsCount = 0;
  let okCount = 0;
  let lowCount = 0;
  const lowStockProducts = [];
  const nearExpiryLots: DashboardPayload['near_expiry_lots'] = [];
  const expiredLots: DashboardPayload['expired_lots'] = [];

  if (company.modality === 'integrated') {
    const products = listProducts(db, companyId, { includeInactive: false, includeLots: true });
    totalProductsCount = products.length;

    for (const p of products) {
      for (const lot of p.lots || []) {
        if (lot.expiry_date && lot.expiry_date < today) {
          expiredLots.push({ ...lot, product_name: p.name, unit_type: p.unit_type });
        } else {
          inventoryValue += Math.round((lot.qty_milli * lot.unit_cost_cents) / 1000);
          if (lot.expiry_date && lot.expiry_date <= nearLimit) {
            const d1 = new Date(`${today}T00:00:00Z`).getTime();
            const d2 = new Date(`${lot.expiry_date}T00:00:00Z`).getTime();
            const daysRem = Math.round((d2 - d1) / 86400000);
            nearExpiryLots.push({
              ...lot,
              product_name: p.name,
              unit_type: p.unit_type,
              days_remaining: daysRem,
            });
          }
        }
      }

      if (p.available_qty_milli <= 0) {
        unavailableProductsCount++;
        lowStockProducts.push(p);
      } else if (p.available_qty_milli <= p.min_stock_milli) {
        lowCount++;
        lowStockProducts.push(p);
      } else {
        okCount++;
      }
    }
    nearExpiryLots.sort((a, b) => a.days_remaining - b.days_remaining);
  }

  const lossPeriodAgg = db
    .prepare(
      `SELECT COALESCE(SUM(qty_milli), 0) AS qty, COALESCE(SUM(total_cost_cents), 0) AS val
       FROM stock_movements
       WHERE company_id = ?
         AND movement_type IN ('perda', 'avaria', 'vencido', 'estorno_avariado', 'estorno_vencido')
         AND date(created_at) >= date(?) AND date(created_at) <= date(?)`,
    )
    .get(companyId, startDate, endDate) as { qty: number; val: number };

  const salesByPayment = db
    .prepare(
      `SELECT pm.name AS payment_method_name, pm.code,
              COUNT(s.id) AS count,
              COALESCE(SUM(s.net_cents), 0) AS total_cents
       FROM sales s
       JOIN payment_methods pm ON pm.id = s.payment_method_id
       WHERE s.company_id = ? AND s.status = 'concluida'
         AND date(s.created_at) >= date(?) AND date(s.created_at) <= date(?)
       GROUP BY pm.id, pm.name, pm.code
       ORDER BY total_cents DESC`,
    )
    .all(companyId, startDate, endDate) as DashboardPayload['sales_by_payment_method'];

  const topProducts =
    company.modality === 'integrated'
      ? (db
          .prepare(
            `SELECT
               si.product_id,
               si.product_name,
               si.unit_type,
               SUM(si.qty_milli) AS total_qty_milli,
               SUM(si.net_cents) AS total_revenue_cents,
               SUM(si.net_cents - CAST(ROUND((si.qty_milli * si.unit_cost_cents) / 1000.0) AS INTEGER)) AS total_profit_cents
             FROM sale_items si
             JOIN sales s ON s.id = si.sale_id
             WHERE s.company_id = ? AND s.status = 'concluida'
               AND date(s.created_at) >= date(?) AND date(s.created_at) <= date(?)
             GROUP BY si.product_id, si.product_name, si.unit_type
             ORDER BY total_revenue_cents DESC
             LIMIT 6`,
          )
          .all(companyId, startDate, endDate) as DashboardPayload['top_products'])
      : [];

  // Daily series for charts
  const salesDaily = db
    .prepare(
      `SELECT date(created_at) AS d,
              SUM(net_cents) AS fat_liq,
              SUM(COALESCE(cmv_cents, 0)) AS cmv,
              SUM(tax_estimated_cents + payment_fee_cents) AS tax_fee
       FROM sales
       WHERE company_id = ? AND status = 'concluida'
         AND date(created_at) >= date(?) AND date(created_at) <= date(?)
       GROUP BY date(created_at)`,
    )
    .all(companyId, startDate, endDate) as { d: string; fat_liq: number; cmv: number; tax_fee: number }[];

  const txDaily = db
    .prepare(
      `SELECT operation_date AS d,
              SUM(CASE WHEN transaction_type = 'receita' AND status IN ('liquidado', 'estornado') THEN net_amount_cents ELSE 0 END) AS rec,
              SUM(CASE WHEN transaction_type = 'receita' AND origin IN ('manual', 'importacao_csv') AND sale_id IS NULL AND status = 'liquidado' THEN net_amount_cents ELSE 0 END) AS other_rec,
              SUM(CASE WHEN transaction_type = 'despesa' AND status = 'liquidado' THEN amount_cents ELSE 0 END) AS exp
       FROM financial_transactions
       WHERE company_id = ? AND date(operation_date) >= date(?) AND date(operation_date) <= date(?)
       GROUP BY operation_date`,
    )
    .all(companyId, startDate, endDate) as {
    d: string;
    rec: number;
    other_rec: number;
    exp: number;
  }[];

  const lossDaily = db
    .prepare(
      `SELECT date(created_at) AS d, SUM(total_cost_cents) AS loss
       FROM stock_movements
       WHERE company_id = ?
         AND movement_type IN ('perda', 'avaria', 'vencido', 'estorno_avariado', 'estorno_vencido')
         AND date(created_at) >= date(?) AND date(created_at) <= date(?)
       GROUP BY date(created_at)`,
    )
    .all(companyId, startDate, endDate) as { d: string; loss: number }[];

  const dateSet = new Set<string>();
  for (const r of salesDaily) dateSet.add(r.d);
  for (const r of txDaily) dateSet.add(r.d);
  for (const r of lossDaily) dateSet.add(r.d);
  if (dateSet.size === 0) dateSet.add(endDate);

  const salesMap = new Map(salesDaily.map((r) => [r.d, r]));
  const txMap = new Map(txDaily.map((r) => [r.d, r]));
  const lossMap = new Map(lossDaily.map((r) => [r.d, r.loss]));

  const series: DashboardSeriesPoint[] = Array.from(dateSet)
    .sort()
    .map((d) => {
      const s = salesMap.get(d);
      const t = txMap.get(d);
      const fatLiq = s?.fat_liq ?? 0;
      const cmv = s?.cmv ?? 0;
      const taxFee = s?.tax_fee ?? 0;
      const rec = t?.rec ?? 0;
      const otherRec = t?.other_rec ?? 0;
      const exp = t?.exp ?? 0;
      const loss = lossMap.get(d) ?? 0;
      return {
        iso_date: d,
        date_label: formatDateBR(d).slice(0, 5),
        faturamento_liquido_cents: fatLiq,
        receitas_recebidas_cents: rec,
        despesas_totais_cents: exp + taxFee + loss,
        fluxo_caixa_cents: rec - exp,
        resultado_liquido_cents: fatLiq - cmv + otherRec - exp - taxFee - loss,
      };
    });

  return {
    modality: company.modality,
    summary,
    total_products_count: totalProductsCount,
    unavailable_products_count: unavailableProductsCount,
    inventory_value_cents: inventoryValue,
    stock_losses_qty_milli: lossPeriodAgg.qty,
    stock_losses_value_cents: lossPeriodAgg.val,
    stock_status_breakdown: {
      ok_count: okCount,
      low_count: lowCount,
      unavailable_count: unavailableProductsCount,
      expired_lots_count: expiredLots.length,
    },
    sales_by_payment_method: salesByPayment,
    low_stock_products: lowStockProducts,
    near_expiry_lots: nearExpiryLots,
    expired_lots: expiredLots,
    top_products: topProducts,
    series,
  };
}

export function listFinancialTransactions(
  db: Database.Database,
  companyId: number,
  options: { type?: 'receita' | 'despesa'; startDate?: string; endDate?: string } = {},
): FinancialTransaction[] {
  let sql = `
    SELECT ft.*,
           u.full_name AS created_by_name,
           u.username AS created_by_username,
           r.name AS created_by_role_name,
           r.slug AS created_by_role_slug,
           su.full_name AS sale_operator_name,
           su.username AS sale_operator_username,
           sr.name AS sale_operator_role_name,
           sr.slug AS sale_operator_role_slug,
           pm.name AS payment_method_name
    FROM financial_transactions ft
    JOIN users u ON u.id = ft.user_id
    LEFT JOIN company_users cu ON cu.company_id = ft.company_id AND cu.user_id = ft.user_id
    LEFT JOIN roles r ON r.id = cu.role_id
    LEFT JOIN sales s ON s.id = ft.sale_id AND s.company_id = ft.company_id
    LEFT JOIN users su ON su.id = s.user_id
    LEFT JOIN company_users scu ON scu.company_id = ft.company_id AND scu.user_id = s.user_id
    LEFT JOIN roles sr ON sr.id = scu.role_id
    LEFT JOIN payment_methods pm ON pm.id = ft.payment_method_id
    WHERE ft.company_id = ?
  `;
  const params: (string | number)[] = [companyId];
  if (options.type) {
    sql += ` AND ft.transaction_type = ?`;
    params.push(options.type);
  }
  if (options.startDate) {
    sql += ` AND date(ft.operation_date) >= date(?)`;
    params.push(options.startDate);
  }
  if (options.endDate) {
    sql += ` AND date(ft.operation_date) <= date(?)`;
    params.push(options.endDate);
  }
  sql += ` ORDER BY ft.operation_date DESC, ft.id DESC LIMIT 250`;

  const rows = db.prepare(sql).all(...params) as (Omit<FinancialTransaction, 'is_demo'> & {
    is_demo: number;
  })[];
  return rows.map((r) => ({ ...r, is_demo: r.is_demo === 1 }));
}

export function createManualRevenue(
  db: Database.Database,
  actor: UserPublic,
  input: {
    description: string;
    category: string;
    amount_cents: number;
    payment_method_id?: number | null;
    operation_date?: string;
    due_date?: string | null;
  },
): void {
  if (input.amount_cents <= 0 || !input.description.trim()) {
    throw new BusinessError('Descrição e valor positivo são obrigatórios.');
  }
  runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const opDate = input.operation_date?.slice(0, 10) || todayIsoDate();
    const settledAt = `${opDate} 12:00:00`;
    const amt = Math.round(input.amount_cents);

    const res = db
      .prepare(
        `INSERT INTO financial_transactions (
          company_id, category, transaction_type, origin, payment_method_id,
          description, amount_cents, fee_cents, net_amount_cents,
          operation_date, due_date, settled_at, status, user_id, is_demo
        ) VALUES (?, ?, 'receita', 'manual', ?, ?, ?, 0, ?, ?, ?, ?, 'liquidado', ?, 0)`,
      )
      .run(
        cid,
        input.category.trim() || 'Outras Receitas',
        input.payment_method_id ?? null,
        input.description.trim(),
        amt,
        amt,
        opDate,
        input.due_date || opDate,
        settledAt,
        actor.id,
      );

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'CREATE_REVENUE',
      entity: 'financial_transactions',
      entityId: Number(res.lastInsertRowid),
      details: `Receita avulsa lançada: ${input.description}`,
    });
  });
}

export function createExpense(
  db: Database.Database,
  actor: UserPublic,
  input: {
    description: string;
    category: string;
    amount_cents: number;
    payment_method_id?: number | null;
    operation_date?: string;
    due_date?: string | null;
  },
): void {
  if (input.amount_cents <= 0 || !input.description.trim()) {
    throw new BusinessError('Descrição e valor positivo são obrigatórios.');
  }
  runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const opDate = input.operation_date?.slice(0, 10) || todayIsoDate();
    const settledAt = `${opDate} 12:00:00`;
    const amt = Math.round(input.amount_cents);

    const res = db
      .prepare(
        `INSERT INTO financial_transactions (
          company_id, category, transaction_type, origin, payment_method_id,
          description, amount_cents, fee_cents, net_amount_cents,
          operation_date, due_date, settled_at, status, user_id, is_demo
        ) VALUES (?, ?, 'despesa', 'manual', ?, ?, ?, 0, ?, ?, ?, ?, 'liquidado', ?, 0)`,
      )
      .run(
        cid,
        input.category.trim() || 'Operacional',
        input.payment_method_id ?? null,
        input.description.trim(),
        amt,
        amt,
        opDate,
        input.due_date || opDate,
        settledAt,
        actor.id,
      );

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'CREATE_EXPENSE',
      entity: 'financial_transactions',
      entityId: Number(res.lastInsertRowid),
      details: `Despesa lançada: ${input.description} (R$ ${(amt / 100).toFixed(2)})`,
    });
  });
}

/**
 * Registra venda proveniente de sistema externo sem tocar no estoque interno.
 */
export function registerExternalSale(
  db: Database.Database,
  actor: UserPublic,
  input: {
    external_ref: string;
    description?: string;
    payment_method_id: number;
    gross_cents: number;
    discount_cents?: number;
    cmv_cents?: number | null;
    tax_estimated_cents?: number | null;
    operation_date?: string;
    origin?: 'sistema_externo' | 'importacao_csv';
  },
): { saleId: number; transactionId: number | null } {
  if (!input.external_ref?.trim()) {
    throw new BusinessError('Informe a referência externa da venda.');
  }
  if (!Number.isFinite(input.gross_cents) || input.gross_cents <= 0) {
    throw new BusinessError('O valor bruto da venda externa deve ser maior que zero.');
  }

  return runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const extRef = input.external_ref.trim();

    const dupSale = db
      .prepare('SELECT id FROM sales WHERE company_id = ? AND external_ref = ?')
      .get(cid, extRef);
    const dupTx = db
      .prepare('SELECT id FROM financial_transactions WHERE company_id = ? AND external_ref = ?')
      .get(cid, extRef);
    if (dupSale || dupTx) {
      throw new BusinessError(`Registro externo "${extRef}" já foi lançado anteriormente (duplicidade bloqueada).`, 409);
    }

    const pm = db
      .prepare('SELECT * FROM payment_methods WHERE id = ? AND company_id = ? AND active = 1')
      .get(input.payment_method_id, cid) as
      | { id: number; name: string; code: string; fee_bps: number; settlement_days: number }
      | undefined;
    if (!pm) {
      throw new BusinessError('Forma de pagamento inválida para esta empresa.');
    }

    const settings = getCompanySettings(db, cid);
    const gross = Math.round(input.gross_cents);
    const discount = Math.max(0, Math.round(Number(input.discount_cents ?? 0)));
    if (discount > gross) {
      throw new BusinessError('O desconto não pode ultrapassar o valor bruto.');
    }
    const net = gross - discount;
    const fee = Math.round((net * pm.fee_bps) / 10000);
    const netSettlement = net - fee;
    const cmv =
      input.cmv_cents !== undefined && input.cmv_cents !== null && Number.isFinite(Number(input.cmv_cents))
        ? Math.max(0, Math.round(Number(input.cmv_cents)))
        : null;
    const taxEst =
      input.tax_estimated_cents !== undefined &&
      input.tax_estimated_cents !== null &&
      Number.isFinite(Number(input.tax_estimated_cents))
        ? Math.max(0, Math.round(Number(input.tax_estimated_cents)))
        : 0;

    const opDate = input.operation_date?.slice(0, 10) || todayIsoDate();
    const createdAt = `${opDate} 12:00:00`;
    const origin = input.origin || 'sistema_externo';

    const saleRes = db
      .prepare(
        `INSERT INTO sales (
          company_id, idempotency_key, source_type, external_ref, cash_session_id, user_id, payment_method_id,
          gross_cents, discount_cents, net_cents, cmv_cents, tax_regime_snapshot,
          tax_estimated_cents, payment_fee_cents, net_settlement_cents, status, is_demo, created_at
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'concluida', 0, ?)`,
      )
      .run(
        cid,
        `ext-${extRef}`,
        origin,
        extRef,
        actor.id,
        pm.id,
        gross,
        discount,
        net,
        cmv,
        settings.tax_regime,
        taxEst,
        fee,
        netSettlement,
        createdAt,
      );
    const saleId = Number(saleRes.lastInsertRowid);

    db.prepare(
      `INSERT INTO sale_payments (
        company_id, sale_id, payment_method_id, amount_cents, fee_cents, net_cents, settlement_days, is_demo, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    ).run(cid, saleId, pm.id, net, fee, netSettlement, pm.settlement_days, createdAt);

    let txId: number | null = null;
    const desc = input.description?.trim() || `Venda Externa ${extRef} (${pm.name})`;

    if (pm.settlement_days === 0) {
      const txRes = db
        .prepare(
          `INSERT INTO financial_transactions (
            company_id, category, transaction_type, origin, sale_id, payment_method_id,
            description, amount_cents, fee_cents, net_amount_cents, cmv_cents, tax_estimated_cents,
            operation_date, due_date, settled_at, status, external_ref, user_id, is_demo, created_at
          ) VALUES (?, 'Vendas Externas', 'receita', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'liquidado', ?, ?, 0, ?)`,
        )
        .run(
          cid,
          origin,
          saleId,
          pm.id,
          desc,
          net,
          fee,
          netSettlement,
          cmv,
          taxEst,
          opDate,
          opDate,
          createdAt,
          extRef,
          actor.id,
          createdAt,
        );
      txId = Number(txRes.lastInsertRowid);
    } else {
      const dueDate = addDaysIsoDate(opDate, pm.settlement_days);
      db.prepare(
        `INSERT INTO accounts_receivable (
          company_id, sale_id, payment_method_id, description, gross_amount_cents, fee_cents, net_amount_cents,
          due_date, status, is_demo, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pendente', 0, ?)`,
      ).run(cid, saleId, pm.id, `Recebível Externo ${extRef} (${pm.name})`, net, fee, netSettlement, dueDate, createdAt);
    }

    if (taxEst > 0) {
      db.prepare(
        `INSERT INTO tax_estimates (
          company_id, sale_id, financial_transaction_id, origin, tax_regime, tax_rule_name,
          tax_rate_bps, base_amount_cents, estimated_tax_cents, reference_date, notes, is_demo, created_at
        ) VALUES (?, ?, ?, ?, ?, 'Imposto Informado (Sistema Externo)', ?, ?, ?, ?, ?, 0, ?)`,
      ).run(
        cid,
        saleId,
        txId,
        origin,
        settings.tax_regime,
        net > 0 ? Math.round((taxEst * 10000) / net) : 0,
        net,
        taxEst,
        opDate,
        desc,
        createdAt,
      );
    }

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'REGISTER_EXTERNAL_SALE',
      entity: 'sales',
      entityId: saleId,
      details: `Venda externa ${extRef} registrada sem movimentação de estoque (${pm.name}): R$ ${(net / 100).toFixed(2)}`,
    });

    return { saleId, transactionId: txId };
  });
}

export function listPayables(db: Database.Database, companyId: number): AccountPayable[] {
  return db
    .prepare(
      `SELECT ap.*, s.name AS supplier_name
       FROM accounts_payable ap
       LEFT JOIN suppliers s ON s.id = ap.supplier_id
       WHERE ap.company_id = ?
       ORDER BY CASE WHEN ap.status = 'pendente' THEN 0 ELSE 1 END, ap.due_date ASC`,
    )
    .all(companyId) as AccountPayable[];
}

export function createPayable(
  db: Database.Database,
  actor: UserPublic,
  input: {
    description: string;
    supplier_id?: number | null;
    category: string;
    amount_cents: number;
    due_date: string;
  },
): void {
  if (input.amount_cents <= 0 || !input.description.trim() || !input.due_date) {
    throw new BusinessError('Descrição, vencimento e valor positivo são obrigatórios.');
  }
  runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const res = db
      .prepare(
        `INSERT INTO accounts_payable (company_id, description, supplier_id, category, amount_cents, due_date, status, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, 'pendente', 0)`,
      )
      .run(
        cid,
        input.description.trim(),
        input.supplier_id ?? null,
        input.category.trim() || 'Fornecedores',
        Math.round(input.amount_cents),
        input.due_date,
      );
    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'CREATE_PAYABLE',
      entity: 'accounts_payable',
      entityId: Number(res.lastInsertRowid),
      details: `Conta a pagar criada: ${input.description}`,
    });
  });
}

export function payPayable(db: Database.Database, actor: UserPublic, payableId: number): void {
  runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const row = db
      .prepare('SELECT * FROM accounts_payable WHERE id = ? AND company_id = ?')
      .get(payableId, cid) as AccountPayable | undefined;
    if (!row) throw new BusinessError('Conta a pagar não encontrada nesta empresa.', 404);
    if (row.status !== 'pendente') {
      throw new BusinessError('Esta conta já foi paga ou cancelada.', 409);
    }

    const paidAt = new Date().toISOString();
    const opDate = paidAt.slice(0, 10);
    db.prepare(
      `UPDATE accounts_payable SET status = 'pago', paid_at = ? WHERE id = ? AND company_id = ?`,
    ).run(paidAt, payableId, cid);

    db.prepare(
      `INSERT INTO financial_transactions (
        company_id, category, transaction_type, origin, payable_id,
        description, amount_cents, fee_cents, net_amount_cents,
        operation_date, due_date, settled_at, status, user_id, is_demo
      ) VALUES (?, ?, 'despesa', 'pagamento_conta', ?, ?, ?, 0, ?, ?, ?, ?, 'liquidado', ?, 0)`,
    ).run(
      cid,
      row.category,
      payableId,
      `Pgto: ${row.description}`,
      row.amount_cents,
      row.amount_cents,
      opDate,
      row.due_date,
      paidAt,
      actor.id,
    );

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'PAY_PAYABLE',
      entity: 'accounts_payable',
      entityId: payableId,
      details: `Conta a pagar quitada: ${row.description}`,
    });
  });
}

export function listReceivables(db: Database.Database, companyId: number): AccountReceivable[] {
  return db
    .prepare(
      `SELECT ar.*,
              pm.name AS payment_method_name,
              su.full_name AS sale_operator_name,
              su.username AS sale_operator_username,
              sr.name AS sale_operator_role_name,
              sr.slug AS sale_operator_role_slug
       FROM accounts_receivable ar
       LEFT JOIN payment_methods pm ON pm.id = ar.payment_method_id
       LEFT JOIN sales s ON s.id = ar.sale_id AND s.company_id = ar.company_id
       LEFT JOIN users su ON su.id = s.user_id
       LEFT JOIN company_users scu ON scu.company_id = ar.company_id AND scu.user_id = s.user_id
       LEFT JOIN roles sr ON sr.id = scu.role_id
       WHERE ar.company_id = ?
       ORDER BY CASE WHEN ar.status = 'pendente' THEN 0 ELSE 1 END, ar.due_date ASC`,
    )
    .all(companyId) as AccountReceivable[];
}

export function settleReceivable(db: Database.Database, actor: UserPublic, receivableId: number): void {
  runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const rec = db
      .prepare('SELECT * FROM accounts_receivable WHERE id = ? AND company_id = ?')
      .get(receivableId, cid) as AccountReceivable | undefined;
    if (!rec) throw new BusinessError('Recebível não encontrado nesta empresa.', 404);
    if (rec.status !== 'pendente') {
      throw new BusinessError('Este recebível já foi liquidado ou cancelado.', 409);
    }

    const settledAt = new Date().toISOString();
    const opDate = settledAt.slice(0, 10);
    db.prepare(
      `UPDATE accounts_receivable SET status = 'recebido', settled_at = ? WHERE id = ? AND company_id = ?`,
    ).run(settledAt, receivableId, cid);

    db.prepare(
      `INSERT INTO financial_transactions (
        company_id, category, transaction_type, origin, receivable_id, payment_method_id,
        description, amount_cents, fee_cents, net_amount_cents,
        operation_date, due_date, settled_at, status, user_id, is_demo
      ) VALUES (?, 'Liquidação Cartão / Recebíveis', 'receita', 'liquidacao_recebivel', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'liquidado', ?, 0)`,
    ).run(
      cid,
      receivableId,
      rec.payment_method_id,
      `Recebido: ${rec.description}`,
      rec.gross_amount_cents,
      rec.fee_cents,
      rec.net_amount_cents,
      opDate,
      rec.due_date,
      settledAt,
      actor.id,
    );

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'SETTLE_RECEIVABLE',
      entity: 'accounts_receivable',
      entityId: receivableId,
      details: `Recebível liquidado: ${rec.description}`,
    });
  });
}

export function settleDueReceivables(db: Database.Database, actor: UserPublic): number {
  const today = todayIsoDate();
  const dueRows = db
    .prepare(
      `SELECT id FROM accounts_receivable WHERE company_id = ? AND status = 'pendente' AND date(due_date) <= date(?)`,
    )
    .all(actor.company_id, today) as { id: number }[];
  for (const r of dueRows) {
    settleReceivable(db, actor, r.id);
  }
  return dueRows.length;
}

export function getProductMargins(db: Database.Database, companyId: number) {
  const products = listProducts(db, companyId, { includeInactive: false });
  return products.map((p) => {
    const grossMarginCents = p.sale_price_cents - p.cost_price_cents;
    const taxEstCents = Math.round((p.sale_price_cents * (p.tax_rule_bps ?? 0)) / 10000);
    const netMarginCents = grossMarginCents - taxEstCents;
    const marginPercent =
      p.sale_price_cents > 0 ? Number(((netMarginCents / p.sale_price_cents) * 100).toFixed(2)) : 0;
    return {
      id: p.id,
      sku: p.sku,
      name: p.name,
      unit_type: p.unit_type,
      cost_price_cents: p.cost_price_cents,
      sale_price_cents: p.sale_price_cents,
      tax_rule_name: p.tax_rule_name,
      tax_rule_bps: p.tax_rule_bps ?? 0,
      tax_est_cents: taxEstCents,
      gross_margin_cents: grossMarginCents,
      net_margin_cents: netMarginCents,
      margin_percent: marginPercent,
    };
  });
}

export function createManualTaxEstimate(
  db: Database.Database,
  actor: UserPublic,
  input: {
    tax_rule_name: string;
    tax_rate_bps: number;
    base_amount_cents: number;
    estimated_tax_cents: number;
    reference_date?: string;
    notes?: string;
  },
): TaxEstimate {
  if (!input.tax_rule_name?.trim() || input.estimated_tax_cents < 0 || input.base_amount_cents < 0) {
    throw new BusinessError('Informe descrição da regra, base de cálculo e imposto estimado válidos.');
  }
  return runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const settings = getCompanySettings(db, cid);
    const refDate = input.reference_date?.slice(0, 10) || todayIsoDate();
    const res = db
      .prepare(
        `INSERT INTO tax_estimates (
          company_id, origin, tax_regime, tax_rule_name, tax_rate_bps,
          base_amount_cents, estimated_tax_cents, reference_date, notes, is_demo
        ) VALUES (?, 'manual', ?, ?, ?, ?, ?, ?, ?, 0)`,
      )
      .run(
        cid,
        settings.tax_regime,
        input.tax_rule_name.trim(),
        Math.max(0, Math.round(input.tax_rate_bps)),
        Math.round(input.base_amount_cents),
        Math.round(input.estimated_tax_cents),
        refDate,
        input.notes?.trim() || null,
      );

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'CREATE_TAX_ESTIMATE',
      entity: 'tax_estimates',
      entityId: Number(res.lastInsertRowid),
      details: `Estimativa tributária lançada (${input.tax_rule_name.trim()})`,
    });

    return db
      .prepare('SELECT * FROM tax_estimates WHERE id = ?')
      .get(res.lastInsertRowid) as TaxEstimate;
  });
}

export function getTaxEstimationReport(
  db: Database.Database,
  companyId: number,
  startDate: string,
  endDate: string,
) {
  const byRule = db
    .prepare(
      `SELECT
         te.tax_rule_name,
         te.tax_rate_bps,
         COUNT(*) AS sales_count,
         SUM(te.base_amount_cents) AS base_revenue_cents,
         SUM(te.estimated_tax_cents) AS estimated_tax_cents
       FROM tax_estimates te
       LEFT JOIN sales s ON s.id = te.sale_id
       WHERE te.company_id = ?
         AND (te.sale_id IS NULL OR s.status = 'concluida')
         AND date(te.reference_date) >= date(?) AND date(te.reference_date) <= date(?)
       GROUP BY te.tax_rule_name, te.tax_rate_bps
       ORDER BY estimated_tax_cents DESC`,
    )
    .all(companyId, startDate, endDate) as {
    tax_rule_name: string;
    tax_rate_bps: number;
    sales_count: number;
    base_revenue_cents: number;
    estimated_tax_cents: number;
  }[];

  const estimatesHistory = db
    .prepare(
      `SELECT te.*
       FROM tax_estimates te
       LEFT JOIN sales s ON s.id = te.sale_id
       WHERE te.company_id = ?
         AND (te.sale_id IS NULL OR s.status = 'concluida')
         AND date(te.reference_date) >= date(?) AND date(te.reference_date) <= date(?)
       ORDER BY te.reference_date DESC, te.id DESC
       LIMIT 100`,
    )
    .all(companyId, startDate, endDate) as TaxEstimate[];

  const rules = db
    .prepare('SELECT * FROM tax_rules WHERE company_id = ? ORDER BY id ASC')
    .all(companyId) as (Omit<TaxRule, 'active'> & { active: number })[];

  return {
    settings: getCompanySettings(db, companyId),
    by_rule: byRule,
    history: estimatesHistory,
    rules: rules.map((r) => ({ ...r, active: r.active === 1 })),
    disclaimer:
      'Estimativa tributária gerencial calculada a partir das regras configuradas ou valores informados. Não constitui apuração fiscal oficial, emissão de documento fiscal ou substituição da orientação contábil.',
  };
}
