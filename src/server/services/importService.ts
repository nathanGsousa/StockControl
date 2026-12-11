import crypto from 'node:crypto';
import * as XLSX from 'xlsx';
import type Database from 'better-sqlite3';
import { runInImmediateTransaction } from '../db/connection.ts';
import { logAudit } from './auditService.ts';
import { addProductLot, BusinessError, createProduct } from './inventoryService.ts';
import { getCompanySettings, registerExternalSale } from './financeService.ts';
import {
  addDaysIsoDate,
  parseMoneyInputToCents,
  parseQtyInputToMilli,
  todayIsoDate,
} from '../../shared/formatters.ts';
import type {
  CsvImportPreviewRow,
  ExternalIntegration,
  ImportEntityType,
  ImportHistory,
  ProductImportPreviewRow,
  SupplierImportPreviewRow,
  UnitType,
  UserPublic,
} from '../../shared/types.ts';

const MAX_IMPORT_ROWS = 2000;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export interface SpreadsheetUploadInput {
  csv_text?: string;
  file_base64?: string;
  filename?: string;
  source_system?: string;
}

type CellValue = string | number | boolean | Date | null | undefined;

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

function cellToString(val: CellValue): string {
  if (val === null || val === undefined) return '';
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const adjusted = new Date(val.getTime() + 12 * 3600 * 1000);
    return adjusted.toISOString().slice(0, 10);
  }
  return String(val).trim();
}

function cellToMoneyCents(val: CellValue): number {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? Math.round(val * 100) : 0;
  }
  return parseMoneyInputToCents(cellToString(val) || '0');
}

function cellToQtyMilli(val: CellValue, allowsFraction: boolean): number {
  if (typeof val === 'number') {
    return parseQtyInputToMilli(val, allowsFraction);
  }
  return parseQtyInputToMilli(cellToString(val) || '0', allowsFraction);
}

function parseFlexibleDate(raw: CellValue): string | null {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const adjusted = new Date(raw.getTime() + 12 * 3600 * 1000);
    return adjusted.toISOString().slice(0, 10);
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 90000) {
    const parsed = XLSX.SSF.parse_date_code(raw);
    if (parsed) {
      return `${String(parsed.y).padStart(4, '0')}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
    }
  }
  const clean = cellToString(raw);
  if (!clean) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(clean)) return clean.slice(0, 10);
  const br = clean.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;
  return null;
}

function parseBooleanCell(raw: CellValue, defaultVal: boolean): boolean {
  const s = cellToString(raw)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (!s) return defaultVal;
  if (['sim', 's', 'true', '1', 'yes', 'y'].includes(s)) return true;
  if (['nao', 'n', 'false', '0', 'no'].includes(s)) return false;
  return defaultVal;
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

function extractSpreadsheetRows(input: SpreadsheetUploadInput): {
  headers: string[];
  rows: { rowNumber: number; cells: CellValue[] }[];
} {
  let rawRows: CellValue[][] = [];

  if (input.file_base64 && input.file_base64.trim()) {
    const cleanB64 = input.file_base64.includes(',')
      ? input.file_base64.split(',').pop()!.trim()
      : input.file_base64.trim();
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.length === 0) {
      throw new BusinessError('O arquivo enviado está vazio.');
    }
    if (buf.length > MAX_UPLOAD_BYTES) {
      throw new BusinessError('Arquivo excede o limite máximo de 10 MB.');
    }

    const lowerName = (input.filename || '').toLowerCase();
    const isZipOrOle =
      (buf[0] === 0x50 && buf[1] === 0x4b) || (buf[0] === 0xd0 && buf[1] === 0xcf);

    if (lowerName.endsWith('.csv') && !isZipOrOle) {
      const text = buf.toString('utf8').replace(/^\uFEFF/, '').trim();
      if (!text) throw new BusinessError('O arquivo CSV está vazio.');
      const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      if (lines.length < 2) {
        throw new BusinessError('A planilha deve conter cabeçalho e ao menos uma linha de dados.');
      }
      const delimiter =
        (lines[0].match(/;/g)?.length ?? 0) >= (lines[0].match(/,/g)?.length ?? 0) ? ';' : ',';
      rawRows = lines.map((l) => parseCsvLine(l, delimiter));
    } else {
      let wb: XLSX.WorkBook;
      try {
        wb = XLSX.read(buf, { type: 'buffer', cellDates: true });
      } catch {
        throw new BusinessError('Não foi possível ler o arquivo XLSX/XLS enviado. Verifique se está íntegro.');
      }
      const firstSheetName = wb.SheetNames[0];
      if (!firstSheetName) {
        throw new BusinessError('A planilha não contém abas legíveis.');
      }
      const sheet = wb.Sheets[firstSheetName];
      const matrix = XLSX.utils.sheet_to_json<CellValue[]>(sheet, {
        header: 1,
        defval: '',
        raw: true,
      });
      rawRows = matrix.filter((r) =>
        Array.isArray(r) && r.some((cell) => cellToString(cell).length > 0),
      );
    }
  } else {
    const cleanText = (input.csv_text || '').replace(/^\uFEFF/, '').trim();
    if (!cleanText) {
      throw new BusinessError('Envie um arquivo CSV/XLSX ou cole o conteúdo CSV para pré-visualização.');
    }
    const lines = cleanText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length < 2) {
      throw new BusinessError('O CSV deve conter cabeçalho e ao menos uma linha de dados.');
    }
    const delimiter =
      (lines[0].match(/;/g)?.length ?? 0) >= (lines[0].match(/,/g)?.length ?? 0) ? ';' : ',';
    rawRows = lines.map((l) => parseCsvLine(l, delimiter));
  }

  if (rawRows.length < 2) {
    throw new BusinessError('A planilha deve conter cabeçalho e ao menos uma linha de dados.');
  }
  if (rawRows.length - 1 > MAX_IMPORT_ROWS) {
    throw new BusinessError(`Limite máximo de ${MAX_IMPORT_ROWS} linhas por importação excedido.`);
  }

  const headers = rawRows[0].map((c) => normalizeHeader(cellToString(c)));
  const rows = rawRows.slice(1).map((cells, idx) => ({
    rowNumber: idx + 2,
    cells,
  }));

  return { headers, rows };
}

export function previewCsvImport(
  db: Database.Database,
  companyId: number,
  inputOrCsv: string | SpreadsheetUploadInput,
): {
  rows: CsvImportPreviewRow[];
  counts: { total: number; valid: number; duplicate: number; error: number };
} {
  const input: SpreadsheetUploadInput =
    typeof inputOrCsv === 'string' ? { csv_text: inputOrCsv } : inputOrCsv;
  const { headers, rows: parsedRows } = extractSpreadsheetRows(input);

  const findIdx = (aliases: string[]): number => headers.findIndex((h) => aliases.includes(h));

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
      'Cabeçalho inválido. Inclua ao menos as colunas "descricao" e "valor" (opcionais: referencia, data, tipo, categoria, forma_pagamento, desconto, taxa, cmv, imposto).',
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

  for (const { rowNumber, cells } of parsedRows) {
    const description = cellToString(cells[idxDesc]);
    const opDate = idxDate >= 0 ? parseFlexibleDate(cells[idxDate]) : todayIsoDate();
    const dueDate = idxDueDate >= 0 ? parseFlexibleDate(cells[idxDueDate]) : opDate;
    const settledAt = idxSettled >= 0 ? parseFlexibleDate(cells[idxSettled]) : opDate;

    const rawType = (idxType >= 0 ? cellToString(cells[idxType]) : 'receita')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    const isExternalSale = rawType === 'venda' || rawType === 'venda_externa' || rawType === 'sale';
    const transactionType: 'receita' | 'despesa' =
      rawType === 'despesa' || rawType === 'saida' || rawType === 'expense' ? 'despesa' : 'receita';

    const category =
      (idxCat >= 0 ? cellToString(cells[idxCat]) : '') ||
      (isExternalSale ? 'Vendas Externas' : transactionType === 'receita' ? 'Outras Receitas' : 'Operacional');
    const pmCode = normalizePaymentCode(idxPm >= 0 ? cellToString(cells[idxPm]) : 'PIX');
    const amountCents = cellToMoneyCents(cells[idxAmount]);
    const discountCents = idxDiscount >= 0 ? Math.max(0, cellToMoneyCents(cells[idxDiscount])) : 0;
    const feeCents = idxFee >= 0 ? Math.max(0, cellToMoneyCents(cells[idxFee])) : 0;
    const cmvRaw = idxCmv >= 0 ? cellToString(cells[idxCmv]) : '';
    const cmvCents = cmvRaw ? Math.max(0, cellToMoneyCents(cells[idxCmv])) : null;
    const taxRaw = idxTax >= 0 ? cellToString(cells[idxTax]) : '';
    const taxCents = taxRaw ? Math.max(0, cellToMoneyCents(cells[idxTax])) : null;

    let externalRef = idxRef >= 0 ? cellToString(cells[idxRef]) : '';
    if (!externalRef) {
      externalRef =
        'IMP-' +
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
      row_number: rowNumber,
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
  input: SpreadsheetUploadInput & { filename: string; source_system?: string },
): {
  history: ImportHistory;
  counts: { total: number; imported: number; duplicate: number; error: number };
} {
  const preview = previewCsvImport(db, actor.company_id, input);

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
        input.source_system?.trim() || 'Planilha CSV/XLSX',
        preview.counts.total,
        validRows.length,
        preview.counts.duplicate,
        preview.counts.error,
        statusStr,
        JSON.stringify({ ...preview.counts, entity_type: 'financeiro' }),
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
            ) VALUES (?, ?, 'importacao_csv', ?, 'Imposto Importado (Planilha)', ?, ?, ?, ?, ?, 0)`,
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
      details: `Importação financeira "${input.filename || 'importacao'}": ${imported} importado(s), ${preview.counts.duplicate} duplicado(s), ${preview.counts.error} erro(s)`,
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

// ============================================================================
// IMPORTAÇÃO DE PRODUTOS E LOTES (CSV / XLSX)
// ============================================================================

export function previewProductsImport(
  db: Database.Database,
  companyId: number,
  input: SpreadsheetUploadInput,
): {
  rows: ProductImportPreviewRow[];
  counts: { total: number; valid: number; duplicate: number; error: number };
} {
  const { headers, rows: parsedRows } = extractSpreadsheetRows(input);
  const findIdx = (aliases: string[]) => headers.findIndex((h) => aliases.includes(h));

  const idxSku = findIdx(['sku', 'codigo', 'codigo_interno']);
  const idxBarcode = findIdx(['codigo_barras', 'ean', 'gtin', 'barcode']);
  const idxName = findIdx(['nome', 'produto', 'name', 'titulo']);
  const idxDesc = findIdx(['descricao', 'description', 'detalhes', 'observacao']);
  const idxCat = findIdx(['categoria', 'category']);
  const idxSup = findIdx(['fornecedor', 'supplier']);
  const idxTax = findIdx(['regra_tributaria', 'tributacao', 'aliquota', 'tax_rule']);
  const idxUnit = findIdx(['unidade', 'un', 'unit', 'unit_type']);
  const idxFrac = findIdx(['fracionado', 'permite_fracao', 'allows_fraction']);
  const idxExp = findIdx(['perecivel', 'tem_validade', 'controla_validade', 'has_expiry']);
  const idxCost = findIdx(['custo', 'preco_custo', 'custo_unitario', 'cost_price']);
  const idxSale = findIdx(['preco', 'preco_venda', 'valor_venda', 'sale_price']);
  const idxMin = findIdx(['estoque_minimo', 'minimo', 'min_stock']);
  const idxLotCode = findIdx(['lote', 'codigo_lote', 'lot_code']);
  const idxLotExpiry = findIdx(['validade', 'data_validade', 'vencimento', 'expiry_date']);
  const idxLotQty = findIdx(['quantidade', 'qtd', 'estoque_inicial', 'qty']);
  const idxLotCost = findIdx(['custo_lote', 'lot_cost']);

  if (idxSku === -1 || idxName === -1 || idxSale === -1) {
    throw new BusinessError(
      'Cabeçalho inválido para produtos. Inclua ao menos as colunas "sku", "nome" e "preco_venda" (opcionais: codigo_barras, descricao, categoria, fornecedor, regra_tributaria, unidade, fracionado, perecivel, preco_custo, estoque_minimo, lote, validade, quantidade, custo_lote).',
    );
  }

  const existingProducts = db
    .prepare('SELECT id, sku, allows_fraction, has_expiry FROM products WHERE company_id = ?')
    .all(companyId) as { id: number; sku: string; allows_fraction: number; has_expiry: number }[];
  const existingBySku = new Map(existingProducts.map((p) => [p.sku.toUpperCase(), p]));

  const existingLots = db
    .prepare('SELECT product_id, lot_code FROM product_lots WHERE company_id = ?')
    .all(companyId) as { product_id: number; lot_code: string }[];
  const lotSet = new Set(existingLots.map((l) => `${l.product_id}::${l.lot_code.toUpperCase()}`));

  const defaultTax = db
    .prepare('SELECT name FROM tax_rules WHERE company_id = ? AND active = 1 ORDER BY id ASC LIMIT 1')
    .get(companyId) as { name: string } | undefined;

  const seenSkusInFile = new Set<string>();
  const rows: ProductImportPreviewRow[] = [];

  for (const { rowNumber, cells } of parsedRows) {
    const sku = cellToString(cells[idxSku]).toUpperCase();
    const barcode = idxBarcode >= 0 ? cellToString(cells[idxBarcode]) || null : null;
    const name = cellToString(cells[idxName]);
    const description = idxDesc >= 0 ? cellToString(cells[idxDesc]) || null : null;
    const categoryName = (idxCat >= 0 ? cellToString(cells[idxCat]) : '') || 'Geral';
    const supplierName = idxSup >= 0 ? cellToString(cells[idxSup]) || null : null;
    const taxRuleName =
      (idxTax >= 0 ? cellToString(cells[idxTax]) : '') || defaultTax?.name || 'Simples Nacional Padrão (4,00%)';

    const rawUnit = (idxUnit >= 0 ? cellToString(cells[idxUnit]) : 'UN').toUpperCase();
    const validUnit = (['UN', 'KG', 'G', 'L', 'ML'] as UnitType[]).includes(rawUnit as UnitType)
      ? (rawUnit as UnitType)
      : null;
    const unitType: UnitType = validUnit || 'UN';

    const allowsFraction =
      unitType === 'UN'
        ? false
        : idxFrac >= 0
          ? parseBooleanCell(cells[idxFrac], true)
          : true;

    const lotExpiryRaw = idxLotExpiry >= 0 ? cells[idxLotExpiry] : '';
    const lotExpiryDate = parseFlexibleDate(lotExpiryRaw);
    const hasExpiry = idxExp >= 0 ? parseBooleanCell(cells[idxExp], true) : Boolean(lotExpiryDate || true);

    const costCents = idxCost >= 0 ? Math.max(0, cellToMoneyCents(cells[idxCost])) : 0;
    const saleCents = cellToMoneyCents(cells[idxSale]);
    const minStockMilli =
      idxMin >= 0 && cellToString(cells[idxMin])
        ? Math.max(0, cellToQtyMilli(cells[idxMin], allowsFraction))
        : 10000;

    const lotCodeRaw = idxLotCode >= 0 ? cellToString(cells[idxLotCode]).toUpperCase() : '';
    const lotQtyMilli =
      idxLotQty >= 0 && cellToString(cells[idxLotQty])
        ? cellToQtyMilli(cells[idxLotQty], allowsFraction)
        : 0;
    const lotCode = lotCodeRaw || (lotQtyMilli > 0 ? `L-${sku}-${rowNumber}` : null);
    const lotUnitCostCents =
      idxLotCost >= 0 && cellToString(cells[idxLotCost])
        ? Math.max(0, cellToMoneyCents(cells[idxLotCost]))
        : costCents;

    const existing = sku ? existingBySku.get(sku) : undefined;
    let actionType: 'create_product' | 'add_lot_existing' = 'create_product';
    let status: 'valido' | 'duplicado' | 'erro' = 'valido';
    let reason: string | null = null;

    if (!sku || !name) {
      status = 'erro';
      reason = 'SKU e nome do produto são obrigatórios.';
    } else if (!validUnit) {
      status = 'erro';
      reason = `Unidade inválida "${rawUnit}". Use UN, KG, G, L ou ML.`;
    } else if (saleCents <= 0) {
      status = 'erro';
      reason = 'Preço de venda deve ser maior que zero.';
    } else if (seenSkusInFile.has(sku)) {
      status = 'duplicado';
      reason = `SKU "${sku}" repetido nesta planilha.`;
    } else if (existing) {
      if (lotCode && lotQtyMilli > 0) {
        actionType = 'add_lot_existing';
        if (lotSet.has(`${existing.id}::${lotCode}`)) {
          status = 'duplicado';
          reason = `Lote "${lotCode}" já existe para o produto ${sku}.`;
        } else if (existing.has_expiry === 1 && !lotExpiryDate) {
          status = 'erro';
          reason = 'Produto perecível exige data de validade para o novo lote.';
        } else if (existing.allows_fraction === 0 && lotQtyMilli % 1000 !== 0) {
          status = 'erro';
          reason = 'Produto existente não permite quantidade fracionada.';
        }
      } else {
        status = 'duplicado';
        reason = `SKU "${sku}" já está cadastrado (informe lote e quantidade para adicionar entrada).`;
      }
    } else if (lotQtyMilli > 0 && hasExpiry && !lotExpiryDate) {
      status = 'erro';
      reason = 'Informe a validade do lote inicial para produto perecível.';
    } else if (idxLotExpiry >= 0 && cellToString(lotExpiryRaw) && !lotExpiryDate) {
      status = 'erro';
      reason = 'Data de validade inválida (use DD/MM/AAAA ou AAAA-MM-DD).';
    }

    if (status === 'valido') {
      seenSkusInFile.add(sku);
    }

    rows.push({
      row_number: rowNumber,
      sku,
      barcode,
      name,
      description,
      category_name: categoryName,
      supplier_name: supplierName,
      tax_rule_name: taxRuleName,
      unit_type: unitType,
      allows_fraction: allowsFraction,
      has_expiry: hasExpiry,
      cost_price_cents: costCents,
      sale_price_cents: saleCents,
      min_stock_milli: minStockMilli,
      lot_code: lotCode,
      lot_expiry_date: lotExpiryDate,
      lot_qty_milli: lotQtyMilli,
      lot_unit_cost_cents: lotUnitCostCents,
      action_type: actionType,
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

export function commitProductsImport(
  db: Database.Database,
  actor: UserPublic,
  input: SpreadsheetUploadInput & { filename?: string; source_system?: string },
): {
  history: ImportHistory;
  counts: { total: number; imported: number; duplicate: number; error: number };
} {
  const preview = previewProductsImport(db, actor.company_id, input);

  return runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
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
        input.filename?.trim() || 'produtos.xlsx',
        input.source_system?.trim() || 'Estoque (Planilha)',
        preview.counts.total,
        validRows.length,
        preview.counts.duplicate,
        preview.counts.error,
        statusStr,
        JSON.stringify({ ...preview.counts, entity_type: 'produtos' }),
      );
    const importId = Number(histRes.lastInsertRowid);

    const catCache = new Map(
      (
        db.prepare('SELECT id, name FROM categories WHERE company_id = ?').all(cid) as {
          id: number;
          name: string;
        }[]
      ).map((c) => [c.name.trim().toLowerCase(), c.id]),
    );
    const supCache = new Map(
      (
        db.prepare('SELECT id, name FROM suppliers WHERE company_id = ?').all(cid) as {
          id: number;
          name: string;
        }[]
      ).map((s) => [s.name.trim().toLowerCase(), s.id]),
    );
    const taxRows = db
      .prepare('SELECT id, name FROM tax_rules WHERE company_id = ? AND active = 1 ORDER BY id ASC')
      .all(cid) as { id: number; name: string }[];
    const taxCache = new Map(taxRows.map((t) => [t.name.trim().toLowerCase(), t.id]));
    const fallbackTaxId = taxRows[0]?.id;
    if (!fallbackTaxId) {
      throw new BusinessError('Cadastre ao menos uma regra tributária antes de importar produtos.');
    }

    let imported = 0;
    for (const row of validRows) {
      let categoryId = catCache.get(row.category_name.trim().toLowerCase());
      if (!categoryId) {
        const cRes = db
          .prepare('INSERT INTO categories (company_id, name, active, is_demo) VALUES (?, ?, 1, 0)')
          .run(cid, row.category_name.trim());
        categoryId = Number(cRes.lastInsertRowid);
        catCache.set(row.category_name.trim().toLowerCase(), categoryId);
      }

      let supplierId: number | null = null;
      if (row.supplier_name) {
        supplierId = supCache.get(row.supplier_name.trim().toLowerCase()) ?? null;
        if (!supplierId) {
          const sRes = db
            .prepare('INSERT INTO suppliers (company_id, name, active, is_demo) VALUES (?, ?, 1, 0)')
            .run(cid, row.supplier_name.trim());
          supplierId = Number(sRes.lastInsertRowid);
          supCache.set(row.supplier_name.trim().toLowerCase(), supplierId);
        }
      }

      const taxRuleId =
        taxCache.get(row.tax_rule_name.trim().toLowerCase()) ??
        taxRows.find((t) => t.name.toLowerCase().includes(row.tax_rule_name.trim().toLowerCase()))?.id ??
        fallbackTaxId;

      if (row.action_type === 'add_lot_existing') {
        const existingProd = db
          .prepare('SELECT id FROM products WHERE company_id = ? AND sku = ?')
          .get(cid, row.sku) as { id: number };
        if (row.lot_code && row.lot_qty_milli > 0) {
          addProductLot(db, actor, {
            product_id: existingProd.id,
            lot_code: row.lot_code,
            expiry_date: row.lot_expiry_date,
            qty_milli: row.lot_qty_milli,
            unit_cost_cents: row.lot_unit_cost_cents,
            supplier_id: supplierId,
            reason: `Entrada via planilha (${input.filename || 'planilha'})`,
          });
        }
      } else {
        const created = createProduct(db, actor, {
          sku: row.sku,
          barcode: row.barcode,
          name: row.name,
          description: row.description,
          category_id: categoryId,
          supplier_id: supplierId,
          tax_rule_id: taxRuleId,
          unit_type: row.unit_type,
          allows_fraction: row.allows_fraction,
          has_expiry: row.has_expiry,
          cost_price_cents: row.cost_price_cents,
          sale_price_cents: row.sale_price_cents,
          min_stock_milli: row.min_stock_milli,
        });

        if (row.lot_code && row.lot_qty_milli > 0) {
          addProductLot(db, actor, {
            product_id: created.id,
            lot_code: row.lot_code,
            expiry_date: row.has_expiry ? row.lot_expiry_date : null,
            qty_milli: row.lot_qty_milli,
            unit_cost_cents: row.lot_unit_cost_cents,
            supplier_id: supplierId,
            reason: `Carga inicial via planilha (${input.filename || 'planilha'})`,
          });
        }
      }
      imported++;
    }

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'IMPORT_PRODUCTS',
      entity: 'import_history',
      entityId: importId,
      details: `Importação de produtos/lotes "${input.filename || 'planilha'}": ${imported} importado(s), ${preview.counts.duplicate} duplicado(s), ${preview.counts.error} erro(s)`,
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

// ============================================================================
// IMPORTAÇÃO DE FORNECEDORES (CSV / XLSX)
// ============================================================================

export function previewSuppliersImport(
  db: Database.Database,
  companyId: number,
  input: SpreadsheetUploadInput,
): {
  rows: SupplierImportPreviewRow[];
  counts: { total: number; valid: number; duplicate: number; error: number };
} {
  const { headers, rows: parsedRows } = extractSpreadsheetRows(input);
  const findIdx = (aliases: string[]) => headers.findIndex((h) => aliases.includes(h));

  const idxName = findIdx(['nome', 'razao_social', 'fornecedor', 'name']);
  const idxDoc = findIdx(['documento', 'cnpj', 'cpf', 'cnpj_cpf', 'document']);
  const idxPhone = findIdx(['telefone', 'fone', 'celular', 'whatsapp', 'phone']);
  const idxEmail = findIdx(['email', 'e_mail']);
  const idxAddr = findIdx(['endereco', 'logradouro', 'address']);

  if (idxName === -1) {
    throw new BusinessError(
      'Cabeçalho inválido para fornecedores. Inclua ao menos a coluna "nome" (opcionais: documento, telefone, email, endereco).',
    );
  }

  const existing = db
    .prepare('SELECT name, document FROM suppliers WHERE company_id = ?')
    .all(companyId) as { name: string; document: string | null }[];
  const existingNames = new Set(existing.map((s) => s.name.trim().toLowerCase()));
  const existingDocs = new Set(
    existing
      .map((s) => (s.document || '').replace(/\D/g, ''))
      .filter((d) => d.length >= 11),
  );

  const seenNames = new Set<string>();
  const seenDocs = new Set<string>();
  const rows: SupplierImportPreviewRow[] = [];

  for (const { rowNumber, cells } of parsedRows) {
    const name = cellToString(cells[idxName]);
    const document = idxDoc >= 0 ? cellToString(cells[idxDoc]) || null : null;
    const phone = idxPhone >= 0 ? cellToString(cells[idxPhone]) || null : null;
    const email = idxEmail >= 0 ? cellToString(cells[idxEmail]) || null : null;
    const address = idxAddr >= 0 ? cellToString(cells[idxAddr]) || null : null;

    const cleanName = name.toLowerCase();
    const cleanDoc = (document || '').replace(/\D/g, '');

    let status: 'valido' | 'duplicado' | 'erro' = 'valido';
    let reason: string | null = null;

    if (!name) {
      status = 'erro';
      reason = 'Nome do fornecedor é obrigatório.';
    } else if (existingNames.has(cleanName) || seenNames.has(cleanName)) {
      status = 'duplicado';
      reason = `Fornecedor "${name}" já existe.`;
    } else if (cleanDoc.length >= 11 && (existingDocs.has(cleanDoc) || seenDocs.has(cleanDoc))) {
      status = 'duplicado';
      reason = `Documento "${document}" já cadastrado.`;
    }

    if (status === 'valido') {
      seenNames.add(cleanName);
      if (cleanDoc.length >= 11) seenDocs.add(cleanDoc);
    }

    rows.push({
      row_number: rowNumber,
      name,
      document,
      phone,
      email,
      address,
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

export function commitSuppliersImport(
  db: Database.Database,
  actor: UserPublic,
  input: SpreadsheetUploadInput & { filename?: string; source_system?: string },
): {
  history: ImportHistory;
  counts: { total: number; imported: number; duplicate: number; error: number };
} {
  const preview = previewSuppliersImport(db, actor.company_id, input);

  return runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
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
        input.filename?.trim() || 'fornecedores.xlsx',
        input.source_system?.trim() || 'Fornecedores (Planilha)',
        preview.counts.total,
        validRows.length,
        preview.counts.duplicate,
        preview.counts.error,
        statusStr,
        JSON.stringify({ ...preview.counts, entity_type: 'fornecedores' }),
      );
    const importId = Number(histRes.lastInsertRowid);

    const insertSup = db.prepare(
      `INSERT INTO suppliers (company_id, name, document, phone, email, address, active, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, 1, 0)`,
    );

    let imported = 0;
    for (const row of validRows) {
      insertSup.run(cid, row.name, row.document, row.phone, row.email, row.address);
      imported++;
    }

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'IMPORT_SUPPLIERS',
      entity: 'import_history',
      entityId: importId,
      details: `Importação de fornecedores "${input.filename || 'planilha'}": ${imported} importado(s), ${preview.counts.duplicate} duplicado(s), ${preview.counts.error} erro(s)`,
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

// ============================================================================
// MODELOS DE PLANILHA PARA DOWNLOAD (CSV / XLSX)
// ============================================================================

export function buildImportTemplate(
  type: ImportEntityType,
  format: 'csv' | 'xlsx',
): { filename: string; contentType: string; buffer: Buffer } {
  const today = todayIsoDate();
  const expirySample = addDaysIsoDate(today, 90);

  let headers: string[] = [];
  let sampleRows: (string | number)[][] = [];
  let sheetName = 'Modelo';

  if (type === 'produtos') {
    sheetName = 'Produtos';
    headers = [
      'sku',
      'codigo_barras',
      'nome',
      'descricao',
      'categoria',
      'fornecedor',
      'regra_tributaria',
      'unidade',
      'fracionado',
      'perecivel',
      'preco_custo',
      'preco_venda',
      'estoque_minimo',
      'lote',
      'validade',
      'quantidade',
      'custo_lote',
    ];
    sampleRows = [
      [
        'IMP-ARZ-01',
        '7891000999011',
        'Arroz Parboilizado 1kg',
        'Pacote 1kg selecionado',
        'Mercearia Seca',
        'Atacado Central Alimentos',
        'Cesta Básica / Reduzida (1,50%)',
        'UN',
        'nao',
        'sim',
        4.8,
        6.9,
        15,
        'L-IMP-01',
        expirySample,
        30,
        4.8,
      ],
      [
        'IMP-DET-01',
        '7891000999028',
        'Detergente Neutro 500ml',
        'Uso doméstico',
        'Higiene & Limpeza',
        'Bebidas & Utilidades Sul',
        'Simples Nacional Padrão (4,00%)',
        'UN',
        'nao',
        'nao',
        1.75,
        2.99,
        20,
        'L-IMP-02',
        '',
        40,
        1.75,
      ],
    ];
  } else if (type === 'fornecedores') {
    sheetName = 'Fornecedores';
    headers = ['nome', 'documento', 'telefone', 'email', 'endereco'];
    sampleRows = [
      [
        'Distribuidora Nova Safra Ltda',
        '27.865.757/0001-02',
        '(11) 3344-5566',
        'contato@novasafra.com.br',
        'Av. Industrial, 450 - São Paulo/SP',
      ],
      [
        'Padaria & Panificação Aurora',
        '33.111.222/0001-44',
        '(11) 99888-7766',
        'pedidos@padariaaurora.com.br',
        'Rua das Flores, 88 - Centro',
      ],
    ];
  } else {
    sheetName = 'Financeiro';
    headers = [
      'referencia',
      'data',
      'tipo',
      'descricao',
      'categoria',
      'forma_pagamento',
      'valor',
      'desconto',
      'taxa',
      'cmv',
      'imposto',
    ];
    sampleRows = [
      [
        `EXT-${today.replace(/-/g, '')}-01`,
        today,
        'venda_externa',
        'Pedido Loja Virtual #101',
        'Vendas Externas',
        'PIX',
        250.0,
        0.0,
        0.0,
        135.0,
        10.0,
      ],
      [
        `DESP-${today.replace(/-/g, '')}-01`,
        today,
        'despesa',
        'Frete Entrega Terceirizada',
        'Operacional',
        'PIX',
        45.0,
        0.0,
        0.0,
        '',
        '',
      ],
    ];
  }

  if (format === 'xlsx') {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([headers, ...sampleRows]);
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
    const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    return {
      filename: `modelo-stockcontrol-${type}.xlsx`,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: Buffer.from(out),
    };
  }

  const csvLines = [headers, ...sampleRows].map((row) =>
    row
      .map((cell) => {
        if (typeof cell === 'number') return cell.toFixed(2).replace('.', ',');
        return `"${String(cell).replace(/"/g, '""')}"`;
      })
      .join(';'),
  );
  const csvBuffer = Buffer.from('\uFEFF' + csvLines.join('\r\n'), 'utf8');
  return {
    filename: `modelo-stockcontrol-${type}.csv`,
    contentType: 'text/csv; charset=utf-8',
    buffer: csvBuffer,
  };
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
