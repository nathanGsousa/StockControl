import { Router } from 'express';
import { getDb, runInImmediateTransaction } from '../db/connection.ts';
import { requireAuth, requirePermission, type AuthenticatedRequest } from '../middleware/auth.ts';
import { BusinessError } from '../services/inventoryService.ts';
import {
  createExpense,
  createManualRevenue,
  createManualTaxEstimate,
  createPayable,
  getDashboardPayload,
  getFinancialSummary,
  getProductMargins,
  getTaxEstimationReport,
  listFinancialTransactions,
  listPayables,
  listReceivables,
  payPayable,
  registerExternalSale,
  settleDueReceivables,
  settleReceivable,
} from '../services/financeService.ts';
import {
  buildImportTemplate,
  commitCsvImport,
  ingestExternalSaleByApiKey,
  listImportHistory,
  previewCsvImport,
} from '../services/importService.ts';
import type { ImportEntityType } from '../../shared/types.ts';
import { logAudit } from '../services/auditService.ts';
import { addDaysIsoDate, formatCurrency, formatDateBR, todayIsoDate } from '../../shared/formatters.ts';
import { PERMISSIONS } from '../../shared/permissions.ts';

export const financeRouter = Router();

// Public REST API endpoint for future external systems authenticated by per-company API Key
financeRouter.post('/integrations/external-sales', (req, res) => {
  const apiKey =
    (typeof req.headers['x-api-key'] === 'string' && req.headers['x-api-key']) ||
    (typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('ApiKey ')
      ? req.headers.authorization.slice(7).trim()
      : '');
  if (!apiKey) {
    res.status(401).json({ error: 'Informe a chave de integração no cabeçalho X-API-Key.' });
    return;
  }
  try {
    const db = getDb();
    const result = ingestExternalSaleByApiKey(db, apiKey, req.body || {});
    res.status(201).json({ ok: true, ...result });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

financeRouter.use(['/dashboard', '/finance', '/taxes', '/reports', '/import'], requireAuth);

function resolvePeriod(query: Record<string, unknown>): { startDate: string; endDate: string } {
  const today = todayIsoDate();
  const period = typeof query.period === 'string' ? query.period : 'monthly';
  if (period === 'daily') return { startDate: today, endDate: today };
  if (period === 'weekly') return { startDate: addDaysIsoDate(today, -6), endDate: today };
  if (period === 'monthly') return { startDate: addDaysIsoDate(today, -29), endDate: today };
  if (period === 'quarter') return { startDate: addDaysIsoDate(today, -89), endDate: today };
  if (period === 'annual') return { startDate: addDaysIsoDate(today, -364), endDate: today };
  const start = typeof query.startDate === 'string' && query.startDate ? query.startDate : addDaysIsoDate(today, -29);
  const end = typeof query.endDate === 'string' && query.endDate ? query.endDate : today;
  return { startDate: start, endDate: end };
}

function escapeCsvCell(value: string | number | null | undefined): string {
  const raw = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

financeRouter.get('/dashboard', requirePermission(PERMISSIONS.DASHBOARD_READ), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const { startDate, endDate } = resolvePeriod(req.query);
  res.json(getDashboardPayload(db, req.companyId!, startDate, endDate));
});

financeRouter.get('/finance/summary', requirePermission(PERMISSIONS.FINANCE_READ_SUMMARY), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const { startDate, endDate } = resolvePeriod(req.query);
  res.json({ summary: getFinancialSummary(db, req.companyId!, startDate, endDate) });
});

financeRouter.get('/finance/categories', requirePermission(PERMISSIONS.FINANCE_READ_SUMMARY), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM financial_categories WHERE company_id = ? AND active = 1 ORDER BY transaction_type, name')
    .all(req.companyId!);
  res.json({ categories: rows });
});

financeRouter.get('/finance/transactions', requirePermission(PERMISSIONS.FINANCE_READ_DETAILED), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const { startDate, endDate } = resolvePeriod(req.query);
  const type =
    req.query.type === 'receita' || req.query.type === 'despesa' ? req.query.type : undefined;
  res.json({
    transactions: listFinancialTransactions(db, req.companyId!, { type, startDate, endDate }),
  });
});

financeRouter.get('/finance/revenues', requirePermission(PERMISSIONS.FINANCE_READ_DETAILED), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const { startDate, endDate } = resolvePeriod(req.query);
  res.json({
    revenues: listFinancialTransactions(db, req.companyId!, {
      type: 'receita',
      startDate,
      endDate,
    }),
  });
});

financeRouter.post('/finance/revenues', requirePermission(PERMISSIONS.FINANCE_WRITE), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    createManualRevenue(db, req.user!, req.body);
    res.status(201).json({ ok: true });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

financeRouter.get('/finance/expenses', requirePermission(PERMISSIONS.FINANCE_READ_DETAILED), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const { startDate, endDate } = resolvePeriod(req.query);
  res.json({
    expenses: listFinancialTransactions(db, req.companyId!, {
      type: 'despesa',
      startDate,
      endDate,
    }),
  });
});

financeRouter.post('/finance/expenses', requirePermission(PERMISSIONS.FINANCE_WRITE), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    createExpense(db, req.user!, req.body);
    res.status(201).json({ ok: true });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

financeRouter.post('/finance/external-sales', requirePermission(PERMISSIONS.FINANCE_WRITE), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const created = registerExternalSale(db, req.user!, req.body);
    res.status(201).json({ ok: true, ...created });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

financeRouter.post('/finance/import/preview', requirePermission(PERMISSIONS.FINANCE_IMPORT), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const { csv_text, file_base64, filename } = req.body || {};
    if (typeof csv_text !== 'string' && typeof file_base64 !== 'string') {
      res.status(400).json({ error: 'Envie um arquivo CSV/XLSX ou texto CSV para pré-visualização.' });
      return;
    }
    res.json(
      previewCsvImport(db, req.companyId!, {
        csv_text: typeof csv_text === 'string' ? csv_text : undefined,
        file_base64: typeof file_base64 === 'string' ? file_base64 : undefined,
        filename: typeof filename === 'string' ? filename : undefined,
      }),
    );
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

financeRouter.post('/finance/import/commit', requirePermission(PERMISSIONS.FINANCE_IMPORT), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const { filename, source_system, csv_text, file_base64 } = req.body || {};
    if (typeof csv_text !== 'string' && typeof file_base64 !== 'string') {
      res.status(400).json({ error: 'Envie um arquivo CSV/XLSX ou texto CSV para importação.' });
      return;
    }
    const result = commitCsvImport(db, req.user!, {
      filename: typeof filename === 'string' ? filename : 'importacao.csv',
      source_system: typeof source_system === 'string' ? source_system : 'Planilha CSV/XLSX',
      csv_text: typeof csv_text === 'string' ? csv_text : undefined,
      file_base64: typeof file_base64 === 'string' ? file_base64 : undefined,
    });
    res.status(201).json(result);
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

financeRouter.get('/finance/import/history', requirePermission(PERMISSIONS.FINANCE_IMPORT), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  res.json({ history: listImportHistory(db, req.companyId!) });
});

financeRouter.get('/import/template', (req: AuthenticatedRequest, res) => {
  const rawType = typeof req.query.type === 'string' ? req.query.type : 'financeiro';
  const type: ImportEntityType =
    rawType === 'produtos' || rawType === 'fornecedores' ? rawType : 'financeiro';
  const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
  const tpl = buildImportTemplate(type, format);
  res.setHeader('Content-Type', tpl.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${tpl.filename}"`);
  res.send(tpl.buffer);
});

financeRouter.get('/finance/payables', requirePermission(PERMISSIONS.FINANCE_READ_DETAILED), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  res.json({ payables: listPayables(db, req.companyId!) });
});

financeRouter.post('/finance/payables', requirePermission(PERMISSIONS.FINANCE_WRITE), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    createPayable(db, req.user!, req.body);
    res.status(201).json({ ok: true });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

financeRouter.post('/finance/payables/:id/pay', requirePermission(PERMISSIONS.FINANCE_WRITE), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    payPayable(db, req.user!, Number(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

financeRouter.get('/finance/receivables', requirePermission(PERMISSIONS.FINANCE_READ_DETAILED), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  res.json({ receivables: listReceivables(db, req.companyId!) });
});

financeRouter.post('/finance/receivables/settle-due', requirePermission(PERMISSIONS.FINANCE_WRITE), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const settledCount = settleDueReceivables(db, req.user!);
    res.json({ settledCount });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

financeRouter.post('/finance/receivables/:id/settle', requirePermission(PERMISSIONS.FINANCE_WRITE), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    settleReceivable(db, req.user!, Number(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

financeRouter.get('/finance/margins', requirePermission(PERMISSIONS.FINANCE_READ_DETAILED), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  res.json({ margins: getProductMargins(db, req.companyId!) });
});

financeRouter.get('/taxes', requirePermission(PERMISSIONS.TAXES_READ), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const { startDate, endDate } = resolvePeriod(req.query);
  res.json(getTaxEstimationReport(db, req.companyId!, startDate, endDate));
});

financeRouter.post('/taxes/estimates', requirePermission(PERMISSIONS.FINANCE_WRITE), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const estimate = createManualTaxEstimate(db, req.user!, req.body);
    res.status(201).json({ estimate });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

financeRouter.post('/taxes/rules', requirePermission(PERMISSIONS.TAXES_CONFIGURE), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const cid = req.companyId!;
  const { name, description, icms_bps, pis_bps, cofins_bps, extra_bps } = req.body || {};
  if (typeof name !== 'string' || !name.trim()) {
    res.status(400).json({ error: 'Nome da regra tributária é obrigatório.' });
    return;
  }
  const icms = Math.max(0, Math.round(Number(icms_bps ?? 0)));
  const pis = Math.max(0, Math.round(Number(pis_bps ?? 0)));
  const cofins = Math.max(0, Math.round(Number(cofins_bps ?? 0)));
  const extra = Math.max(0, Math.round(Number(extra_bps ?? 0)));
  const total = icms + pis + cofins + extra;

  try {
    const rule = runInImmediateTransaction(db, () => {
      const info = db
        .prepare(
          `INSERT INTO tax_rules (company_id, name, description, icms_bps, pis_bps, cofins_bps, extra_bps, total_bps, active)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .run(cid, name.trim(), description?.trim() || null, icms, pis, cofins, extra, total);
      logAudit(db, {
        companyId: cid,
        userId: req.user!.id,
        username: req.user!.username,
        roleName: req.user!.role_name,
        action: 'CREATE_TAX_RULE',
        entity: 'tax_rules',
        entityId: Number(info.lastInsertRowid),
        details: `Regra tributária criada: ${name.trim()} (${(total / 100).toFixed(2)}%)`,
      });
      return db.prepare('SELECT * FROM tax_rules WHERE id = ?').get(info.lastInsertRowid);
    });
    res.status(201).json({ rule });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

financeRouter.put('/taxes/rules/:id', requirePermission(PERMISSIONS.TAXES_CONFIGURE), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const cid = req.companyId!;
  const id = Number(req.params.id);
  const existing = db
    .prepare('SELECT * FROM tax_rules WHERE id = ? AND company_id = ?')
    .get(id, cid) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Regra tributária não encontrada nesta empresa.' });
    return;
  }
  const { name, description, icms_bps, pis_bps, cofins_bps, extra_bps, active } = req.body || {};
  const icms = icms_bps !== undefined ? Math.max(0, Math.round(Number(icms_bps))) : Number(existing.icms_bps);
  const pis = pis_bps !== undefined ? Math.max(0, Math.round(Number(pis_bps))) : Number(existing.pis_bps);
  const cofins = cofins_bps !== undefined ? Math.max(0, Math.round(Number(cofins_bps))) : Number(existing.cofins_bps);
  const extra = extra_bps !== undefined ? Math.max(0, Math.round(Number(extra_bps))) : Number(existing.extra_bps);
  const total = icms + pis + cofins + extra;

  runInImmediateTransaction(db, () => {
    db.prepare(
      `UPDATE tax_rules
       SET name = ?, description = ?, icms_bps = ?, pis_bps = ?, cofins_bps = ?, extra_bps = ?, total_bps = ?, active = ?
       WHERE id = ? AND company_id = ?`,
    ).run(
      typeof name === 'string' && name.trim() ? name.trim() : existing.name,
      description !== undefined ? description?.trim() || null : existing.description,
      icms,
      pis,
      cofins,
      extra,
      total,
      active !== undefined ? (active ? 1 : 0) : existing.active,
      id,
      cid,
    );
    logAudit(db, {
      companyId: cid,
      userId: req.user!.id,
      username: req.user!.username,
      roleName: req.user!.role_name,
      action: 'UPDATE_TAX_RULE',
      entity: 'tax_rules',
      entityId: id,
      details: `Regra tributária atualizada: ${name || existing.name} (${(total / 100).toFixed(2)}%)`,
    });
  });

  res.json({ rule: db.prepare('SELECT * FROM tax_rules WHERE id = ?').get(id) });
});

financeRouter.get('/reports/export', requirePermission(PERMISSIONS.REPORTS_EXPORT), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const cid = req.companyId!;
  const { startDate, endDate } = resolvePeriod(req.query);
  const format = req.query.format === 'csv' ? 'csv' : 'json';
  const summary = getFinancialSummary(db, cid, startDate, endDate);
  const taxReport = getTaxEstimationReport(db, cid, startDate, endDate);
  const margins = summary.modality === 'integrated' ? getProductMargins(db, cid) : [];
  const transactions = listFinancialTransactions(db, cid, { startDate, endDate });
  const revenues = transactions.filter((t) => t.transaction_type === 'receita');
  const expenses = transactions.filter((t) => t.transaction_type === 'despesa');

  if (format === 'csv') {
    const lines: string[] = [];
    lines.push(
      [
        escapeCsvCell(`StockControl - ${taxReport.settings.company.trade_name} (${taxReport.settings.company.cnpj_formatted})`),
        escapeCsvCell(`${formatDateBR(startDate)} a ${formatDateBR(endDate)}`),
      ].join(';'),
    );
    lines.push('');
    lines.push([escapeCsvCell('Indicador'), escapeCsvCell('Valor')].join(';'));
    lines.push([escapeCsvCell('Vendas Concluídas'), escapeCsvCell(summary.total_sales_count)].join(';'));
    lines.push([escapeCsvCell('Ticket Médio'), escapeCsvCell(formatCurrency(summary.ticket_medio_cents))].join(';'));
    lines.push([escapeCsvCell('Vendas Canceladas no Período'), escapeCsvCell(summary.cancelled_sales_count)].join(';'));
    lines.push([escapeCsvCell('Faturamento Bruto'), escapeCsvCell(formatCurrency(summary.faturamento_bruto_cents))].join(';'));
    lines.push([escapeCsvCell('Descontos Comerciais'), escapeCsvCell(formatCurrency(summary.descontos_comerciais_cents))].join(';'));
    lines.push([escapeCsvCell('Estornos do Período'), escapeCsvCell(formatCurrency(summary.estornos_periodo_cents))].join(';'));
    lines.push([escapeCsvCell('Faturamento após Descontos e Estornos'), escapeCsvCell(formatCurrency(summary.faturamento_liquido_cents))].join(';'));
    lines.push([escapeCsvCell('Receitas Efetivamente Recebidas'), escapeCsvCell(formatCurrency(summary.receitas_recebidas_cents))].join(';'));
    lines.push([
      escapeCsvCell('CMV (Custo das Mercadorias Vendidas)'),
      escapeCsvCell(summary.cmv_cents !== null ? formatCurrency(summary.cmv_cents) : 'Não disponível'),
    ].join(';'));
    lines.push([
      escapeCsvCell('Lucro Bruto'),
      escapeCsvCell(summary.lucro_bruto_cents !== null ? formatCurrency(summary.lucro_bruto_cents) : 'Não disponível'),
    ].join(';'));
    lines.push([escapeCsvCell('Despesas Operacionais'), escapeCsvCell(formatCurrency(summary.despesas_operacionais_cents))].join(';'));
    lines.push([escapeCsvCell('Taxas Financeiras / Cartão'), escapeCsvCell(formatCurrency(summary.taxas_pagamento_cents))].join(';'));
    lines.push([escapeCsvCell('Perdas / Avarias / Vencimentos'), escapeCsvCell(formatCurrency(summary.perdas_estoque_cents))].join(';'));
    lines.push([escapeCsvCell('Impostos Estimados (Gerencial)'), escapeCsvCell(formatCurrency(summary.impostos_estimados_cents))].join(';'));
    lines.push([
      escapeCsvCell('Resultado Líquido Estimado'),
      escapeCsvCell(
        summary.resultado_liquido_estimado_cents !== null
          ? formatCurrency(summary.resultado_liquido_estimado_cents)
          : 'Não disponível',
      ),
    ].join(';'));
    lines.push([
      escapeCsvCell('Margem Líquida Estimada'),
      escapeCsvCell(
        summary.margem_liquida_percent !== null
          ? `${summary.margem_liquida_percent.toFixed(2).replace('.', ',')}%`
          : 'Não disponível',
      ),
    ].join(';'));
    lines.push([escapeCsvCell('Fluxo de Caixa - Entradas Recebidas'), escapeCsvCell(formatCurrency(summary.fluxo_caixa_entradas_cents))].join(';'));
    lines.push([escapeCsvCell('Fluxo de Caixa - Saídas Pagas'), escapeCsvCell(formatCurrency(summary.fluxo_caixa_saidas_cents))].join(';'));
    lines.push([escapeCsvCell('Fluxo de Caixa - Saldo'), escapeCsvCell(formatCurrency(summary.fluxo_caixa_saldo_cents))].join(';'));
    lines.push([escapeCsvCell('Saldo Financeiro Acumulado'), escapeCsvCell(formatCurrency(summary.saldo_financeiro_cents))].join(';'));
    lines.push('');
    lines.push([escapeCsvCell('Estimativa Tributária por Regra'), escapeCsvCell('Alíquota'), escapeCsvCell('Base de Cálculo'), escapeCsvCell('Imposto Estimado')].join(';'));
    for (const r of taxReport.by_rule) {
      lines.push([
        escapeCsvCell(r.tax_rule_name),
        escapeCsvCell(`${(r.tax_rate_bps / 100).toFixed(2)}%`),
        escapeCsvCell(formatCurrency(r.base_revenue_cents)),
        escapeCsvCell(formatCurrency(r.estimated_tax_cents)),
      ].join(';'));
    }

    const csvContent = '\uFEFF' + lines.join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="stockcontrol-relatorio-${startDate}-${endDate}.csv"`);
    res.send(csvContent);
    return;
  }

  res.json({
    summary,
    taxReport,
    margins,
    transactions,
    revenues,
    expenses,
  });
});
