import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { runInImmediateTransaction } from '../db/connection.ts';
import { logAudit } from './auditService.ts';
import { BusinessError } from './inventoryService.ts';
import { getCompanySettings, registerExternalSale } from './financeService.ts';
import { parseMoneyInputToCents, todayIsoDate } from '../../shared/formatters.ts';
import type {
  CsvImportPreviewRow,
  ExternalIntegration,
  ImportHistory,
  UserPublic,
} from '../../shared/types.ts';

function parseCsvLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function normalizeHeader(h: string): string {
  return h
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

function parseFlexibleDate(raw: string | undefined): string | null {
  const clean = (raw || '').trim();
  if (!clean) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
  const br = clean.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;
  return null;
}

function normalizePaymentCode(raw: string | undefined): string {
  const v = (raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (!v || v === 'pix') return 'PIX';
  if (v === 'cash' || v === 'dinheiro' || v === 'especie') return 'CASH';
  if (v === 'debit' || v === 'debito' || v === 'cartao de debito') return 'DEBIT';
  if (v === 'credit' || v === 'credito' || v === 'cartao de credito') return 'CREDIT';
  return 'PIX';
}

export function previewCsvImport(
  db: Database.Database,
  companyId: number,
  csvText: string,
): {
  rows: CsvImportPreviewRow[];
  counts: { total: number; valid: number; duplicate: number; error: number };
} {
  const cleanText = csvText.replace(/^\uFEFF/, '').trim();
  if (!cleanText) {
    throw new BusinessError('O conteúdo CSV está vazio.');
  }
  const lines = cleanText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    throw new BusinessError('O CSV deve conter cabeçalho e ao menos uma linha de dados.');
  }

  const firstLine = lines[0];
  const delimiter =
    (firstLine.match(/;/g)?.length ?? 0) >= (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const headers = parseCsvLine(firstLine, delimiter).map(normalizeHeader);

  const findIdx = (aliases: string[]): number =>
    headers.findIndex((h) => aliases.includes(h));

  const idxRef = findIdx(['referencia', 'external_ref', 'id_externo', 'codigo', 'ref']);
  const idxDate = findIdx(['data', 'data_operacao', 'operation_date', 'data_venda']);
  const idxDueDate = findIdx(['vencimento', 'data_vencimento', 'due_date']);
  const idxSettled = findIdx(['data_liquidacao', 'data_pagamento', 'settled_at']);
  const idxType = findIdx(['tipo', 'type', 'transaction_type', 'tipo_movimentacao']);
  const idxDesc = findIdx(['descricao', 'description', 'historico']);
  const idxCat = findIdx(['categoria', 'category']);
  const idxPm = findIdx(['forma_pagamento', 'pagamento', 'payment_method']);
  const idxAmount = findIdx(['valor', 'amount', 'valor_bruto']);
  const idxDiscount = findIdx(['desconto', 'discount']);
  const idxFee = findIdx(['taxa', 'fee']);
  const idxCmv = findIdx(['cmv', 'custo', 'cost']);
  const idxTax = findIdx(['imposto', 'impostos', 'tax']);

  if (idxDesc === -1 || idxAmount === -1) {
    throw new BusinessError(
      'Cabeçalho CSV inválido. Inclua ao menos as colunas "descricao" e "valor" (opcionais: referencia, data, tipo, categoria, forma_pagamento, desconto, taxa, cmv, imposto).',
    );
  }

  const existingRefs = new Set<string>();
  const txRefs = db
    .prepare(
      `SELECT external_ref FROM financial_transactions WHERE company_id = ? AND external_ref IS NOT NULL`,
    )
    .all(companyId) as { external_ref: string }[];
  for (const r of txRefs) existingRefs.add(r.external_ref);

  const saleRefs = db
    .prepare(`SELECT external_ref FROM sales WHERE company_id = ? AND external_ref IS NOT NULL`)
    .all(companyId) as { external_ref: string }[];
  for (const r of saleRefs) existingRefs.add(r.external_ref);

  const seenInFile = new Set<string>();
  const rows: CsvImportPreviewRow[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i], delimiter);
    const description = (cols[idxDesc] || '').trim();
    const rawDate = idxDate >= 0 ? cols[idxDate] : todayIsoDate();
    const opDate = parseFlexibleDate(rawDate);
    const dueDate = idxDueDate >= 0 ? parseFlexibleDate(cols[idxDueDate]) : opDate;
    const settledAt = idxSettled >= 0 ? parseFlexibleDate(cols[idxSettled]) : opDate;

    const rawType = (idxType >= 0 ? cols[idxType] : 'receita')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    const isExternalSale = rawType === 'venda' || rawType === 'venda_externa' || rawType === 'sale';
    const transactionType: 'receita' | 'despesa' =
      rawType === 'despesa' || rawType === 'saida' || rawType === 'expense' ? 'despesa' : 'receita';

    const category =
      (idxCat >= 0 ? cols[idxCat] : '').trim() ||
      (isExternalSale ? 'Vendas Externas' : transactionType === 'receita' ? 'Outras Receitas' : 'Operacional');
    const pmCode = normalizePaymentCode(idxPm >= 0 ? cols[idxPm] : 'PIX');
    const amountCents = parseMoneyInputToCents(cols[idxAmount] || '0');
    const discountCents =
      idxDiscount >= 0 ? Math.max(0, parseMoneyInputToCents(cols[idxDiscount] || '0')) : 0;
    const feeCents = idxFee >= 0 ? Math.max(0, parseMoneyInputToCents(cols[idxFee] || '0')) : 0;
    const cmvRaw = idxCmv >= 0 ? (cols[idxCmv] || '').trim() : '';
    const cmvCents = cmvRaw ? Math.max(0, parseMoneyInputToCents(cmvRaw)) : null;
    const taxRaw = idxTax >= 0 ? (cols[idxTax] || '').trim() : '';
    const taxCents = taxRaw ? Math.max(0, parseMoneyInputToCents(taxRaw)) : null;

    let externalRef = idxRef >= 0 ? (cols[idxRef] || '').trim() : '';
    if (!externalRef) {
      externalRef =
        'CSV-' +
        crypto
          .createHash('sha256')
          .update(`${opDate || ''}|${transactionType}|${description}|${amountCents}|${pmCode}`)
          .digest('hex')
          .slice(0, 14)
          .toUpperCase();
    }

    let status: 'valido' | 'duplicado' | 'erro' = 'valido';
    let reason: string | null = null;

    if (!description) {
      status = 'erro';
      reason = 'Descrição ausente.';
    } else if (!opDate) {
      status = 'erro';
      reason = 'Data da operação inválida (use DD/MM/AAAA ou AAAA-MM-DD).';
    } else if (amountCents <= 0) {
      status = 'erro';
      reason = 'Valor deve ser maior que zero.';
    } else if (discountCents > amountCents) {
      status = 'erro';
      reason = 'Desconto excede o valor informado.';
    } else if (existingRefs.has(externalRef) || seenInFile.has(externalRef)) {
      status = 'duplicado';
      reason = `Registro duplicado (${externalRef}).`;
    }

    if (status === 'valido') {
      seenInFile.add(externalRef);
    }

    rows.push({
      row_number: i + 1,
      external_ref: externalRef,
      operation_date: opDate || todayIsoDate(),
      due_date: dueDate,
      settled_at: settledAt,
      transaction_type: transactionType,
      is_external_sale: isExternalSale,
      description,
      category,
      payment_method_code: pmCode,
      amount_cents: amountCents,
      discount_cents: discountCents,
      fee_cents: feeCents,
      cmv_cents: cmvCents,
      tax_estimated_cents: taxCents,
      status,
      reason,
    });
  }

  return {
    rows,
    counts: {
      total: rows.length,
      valid: rows.filter((r) => r.status === 'valido').length,
      duplicate: rows.filter((r) => r.status === 'duplicado').length,
      error: rows.filter((r) => r.status === 'erro').length,
    },
  };
}

export function commitCsvImport(
  db: Database.Database,
  actor: UserPublic,
  input: { filename: string; source_system?: string; csv_text: string },
): {
  history: ImportHistory;
  counts: { total: number; imported: number; duplicate: number; error: number };
} {
  const preview = previewCsvImport(db, actor.company_id, input.csv_text);

  return runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const pms = db
      .prepare('SELECT id, code FROM payment_methods WHERE company_id = ?')
      .all(cid) as { id: number; code: string }[];
    const pmMap = new Map(pms.map((p) => [p.code, p.id]));
    const defaultPmId = pms[0]?.id;

    let imported = 0;
    const validRows = preview.rows.filter((r) => r.status === 'valido');

    const statusStr: 'concluido' | 'parcial' | 'falha' =
      validRows.length === 0
        ? 'falha'
        : preview.counts.duplicate > 0 || preview.counts.error > 0
          ? 'parcial'
          : 'concluido';

    const histRes = db
      .prepare(
        `INSERT INTO import_history (
          company_id, user_id, filename, source_system, total_rows, imported_rows,
          duplicate_rows, error_rows, status, summary_json, is_demo
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      )
      .run(
        cid,
        actor.id,
        input.filename?.trim() || 'importacao.csv',
        input.source_system?.trim() || 'Arquivo CSV',
        preview.counts.total,
        validRows.length,
        preview.counts.duplicate,
        preview.counts.error,
        statusStr,
        JSON.stringify(preview.counts),
      );
    const importId = Number(histRes.lastInsertRowid);

    const settings = getCompanySettings(db, cid);

    for (const row of validRows) {
      const pmId = pmMap.get(row.payment_method_code) ?? defaultPmId;
      if (row.is_external_sale) {
        registerExternalSale(db, actor, {
          external_ref: row.external_ref,
          description: row.description,
          payment_method_id: pmId,
          gross_cents: row.amount_cents,
          discount_cents: row.discount_cents,
          cmv_cents: row.cmv_cents,
          tax_estimated_cents: row.tax_estimated_cents,
          operation_date: row.operation_date,
          origin: 'importacao_csv',
        });
        db.prepare(
          `UPDATE financial_transactions SET import_id = ? WHERE company_id = ? AND external_ref = ?`,
        ).run(importId, cid, row.external_ref);
      } else {
        const net = Math.max(0, row.amount_cents - row.fee_cents);
        const settledStr = row.settled_at ? `${row.settled_at} 12:00:00` : `${row.operation_date} 12:00:00`;
        const txRes = db
          .prepare(
            `INSERT INTO financial_transactions (
              company_id, category, transaction_type, origin, payment_method_id,
              description, amount_cents, fee_cents, net_amount_cents, cmv_cents, tax_estimated_cents,
              operation_date, due_date, settled_at, status, external_ref, import_id, user_id, is_demo
            ) VALUES (?, ?, ?, 'importacao_csv', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'liquidado', ?, ?, ?, 0)`,
          )
          .run(
            cid,
            row.category,
            row.transaction_type,
            pmId,
            row.description,
            row.amount_cents,
            row.fee_cents,
            net,
            row.cmv_cents,
            row.tax_estimated_cents,
            row.operation_date,
            row.due_date || row.operation_date,
            settledStr,
            row.external_ref,
            importId,
            actor.id,
          );
        const txId = Number(txRes.lastInsertRowid);

        if (row.tax_estimated_cents && row.tax_estimated_cents > 0) {
          db.prepare(
            `INSERT INTO tax_estimates (
              company_id, financial_transaction_id, origin, tax_regime, tax_rule_name,
              tax_rate_bps, base_amount_cents, estimated_tax_cents, reference_date, notes, is_demo
            ) VALUES (?, ?, 'importacao_csv', ?, 'Imposto Importado (CSV)', ?, ?, ?, ?, ?, 0)`,
          ).run(
            cid,
            txId,
            settings.tax_regime,
            net > 0 ? Math.round((row.tax_estimated_cents * 10000) / net) : 0,
            net,
            row.tax_estimated_cents,
            row.operation_date,
            row.description,
          );
        }
      }
      imported++;
    }

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'CSV_IMPORT',
      entity: 'import_history',
      entityId: importId,
      details: `Importação CSV "${input.filename || 'importacao.csv'}": ${imported} importado(s), ${preview.counts.duplicate} duplicado(s), ${preview.counts.error} erro(s)`,
    });

    const history = db
      .prepare(
        `SELECT ih.*, u.username FROM import_history ih JOIN users u ON u.id = ih.user_id WHERE ih.id = ?`,
      )
      .get(importId) as ImportHistory;

    return {
      history,
      counts: {
        total: preview.counts.total,
        imported,
        duplicate: preview.counts.duplicate,
        error: preview.counts.error,
      },
    };
  });
}

export function listImportHistory(db: Database.Database, companyId: number): ImportHistory[] {
  return db
    .prepare(
      `SELECT ih.*, u.username
       FROM import_history ih
       JOIN users u ON u.id = ih.user_id
       WHERE ih.company_id = ?
       ORDER BY ih.created_at DESC, ih.id DESC
       LIMIT 50`,
    )
    .all(companyId) as ImportHistory[];
}

export function listExternalIntegrations(
  db: Database.Database,
  companyId: number,
): ExternalIntegration[] {
  return db
    .prepare(
      `SELECT id, company_id, name, system_name, endpoint_url, key_prefix, status, last_sync_at, created_at
       FROM external_integrations
       WHERE company_id = ?
       ORDER BY id DESC`,
    )
    .all(companyId) as ExternalIntegration[];
}

export function createExternalIntegration(
  db: Database.Database,
  actor: UserPublic,
  input: { name: string; system_name: string; endpoint_url?: string },
): { integration: ExternalIntegration; plainApiKey: string } {
  if (!input.name?.trim() || !input.system_name?.trim()) {
    throw new BusinessError('Nome da integração e sistema de origem são obrigatórios.');
  }

  return runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const rawKey = `sc_int_${crypto.randomBytes(24).toString('hex')}`;
    const hash = crypto.createHash('sha256').update(rawKey).digest('hex');
    const prefix = rawKey.slice(0, 14);

    const res = db
      .prepare(
        `INSERT INTO external_integrations (
          company_id, name, system_name, endpoint_url, api_key_hash, key_prefix, status, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, 'ativo', ?)`,
      )
      .run(
        cid,
        input.name.trim(),
        input.system_name.trim(),
        input.endpoint_url?.trim() || null,
        hash,
        prefix,
        actor.id,
      );

    const id = Number(res.lastInsertRowid);
    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'CREATE_INTEGRATION',
      entity: 'external_integrations',
      entityId: id,
      details: `Chave de integração API criada para ${input.system_name.trim()} (${prefix}...)`,
    });

    const integration = db
      .prepare(
        `SELECT id, company_id, name, system_name, endpoint_url, key_prefix, status, last_sync_at, created_at
         FROM external_integrations WHERE id = ?`,
      )
      .get(id) as ExternalIntegration;

    return { integration, plainApiKey: rawKey };
  });
}

export function toggleExternalIntegration(
  db: Database.Database,
  actor: UserPublic,
  integrationId: number,
  status: 'ativo' | 'inativo',
): ExternalIntegration {
  return runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const upd = db
      .prepare(
        `UPDATE external_integrations SET status = ? WHERE id = ? AND company_id = ?`,
      )
      .run(status, integrationId, cid);
    if (upd.changes !== 1) {
      throw new BusinessError('Integração não encontrada nesta empresa.', 404);
    }
    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'UPDATE_INTEGRATION',
      entity: 'external_integrations',
      entityId: integrationId,
      details: `Integração #${integrationId} alterada para status "${status}"`,
    });
    return db
      .prepare(
        `SELECT id, company_id, name, system_name, endpoint_url, key_prefix, status, last_sync_at, created_at
         FROM external_integrations WHERE id = ?`,
      )
      .get(integrationId) as ExternalIntegration;
  });
}

export function ingestExternalSaleByApiKey(
  db: Database.Database,
  rawApiKey: string,
  payload: {
    external_ref: string;
    description?: string;
    payment_method_code?: string;
    gross_cents: number;
    discount_cents?: number;
    cmv_cents?: number | null;
    tax_estimated_cents?: number | null;
    operation_date?: string;
  },
): { saleId: number; transactionId: number | null; companyId: number } {
  const keyHash = crypto.createHash('sha256').update(rawApiKey.trim()).digest('hex');
  const integ = db
    .prepare(
      `SELECT ei.*, c.modality, c.tax_regime, c.trade_name, c.cnpj
       FROM external_integrations ei
       JOIN companies c ON c.id = ei.company_id
       WHERE ei.api_key_hash = ? AND ei.status = 'ativo' AND c.active = 1`,
    )
    .get(keyHash) as
    | {
        id: number;
        company_id: number;
        created_by: number | null;
        modality: 'integrated' | 'finance_only';
        tax_regime: 'simples_nacional' | 'lucro_presumido' | 'personalizado';
        trade_name: string;
        cnpj: string;
      }
    | undefined;

  if (!integ) {
    throw new BusinessError('Chave de integração inválida ou inativa.', 401);
  }

  const pmCode = normalizePaymentCode(payload.payment_method_code || 'PIX');
  const pm = db
    .prepare('SELECT id FROM payment_methods WHERE company_id = ? AND code = ?')
    .get(integ.company_id, pmCode) as { id: number } | undefined;
  if (!pm) {
    throw new BusinessError('Forma de pagamento não configurada na empresa.', 400);
  }

  const fallbackUser = db
    .prepare('SELECT user_id FROM company_users WHERE company_id = ? AND active = 1 LIMIT 1')
    .get(integ.company_id) as { user_id: number };

  const actorStub: UserPublic = {
    id: integ.created_by ?? fallbackUser.user_id,
    username: `api:${integ.id}`,
    full_name: 'Integração Externa API',
    company_id: integ.company_id,
    company_cnpj: integ.cnpj,
    company_trade_name: integ.trade_name,
    company_legal_name: integ.trade_name,
    company_modality: integ.modality,
    role_id: 1,
    role_slug: 'admin',
    role_name: 'Integração API',
    active: true,
    created_at: '',
    permissions: [],
  };

  const result = registerExternalSale(db, actorStub, {
    external_ref: payload.external_ref,
    description: payload.description,
    payment_method_id: pm.id,
    gross_cents: payload.gross_cents,
    discount_cents: payload.discount_cents,
    cmv_cents: payload.cmv_cents,
    tax_estimated_cents: payload.tax_estimated_cents,
    operation_date: payload.operation_date,
    origin: 'sistema_externo',
  });

  db.prepare(`UPDATE external_integrations SET last_sync_at = datetime('now') WHERE id = ?`).run(
    integ.id,
  );

  return { ...result, companyId: integ.company_id };
}
