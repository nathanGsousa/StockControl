import type Database from 'better-sqlite3';
import { runInImmediateTransaction } from '../db/connection.ts';
import { logAudit } from './auditService.ts';
import { allocateLotsForSale, BusinessError } from './inventoryService.ts';
import { addDaysIsoDate, todayIsoDate } from '../../shared/formatters.ts';
import { PERMISSIONS } from '../../shared/permissions.ts';
import type { ReturnCondition, Sale, SaleItem, SalePayment, TaxRegime, UserPublic } from '../../shared/types.ts';

export interface CreateSaleItemInput {
  product_id: number;
  qty_milli: number;
  discount_cents?: number;
}

export interface CreateSaleInput {
  idempotency_key: string;
  payment_method_id: number;
  items: CreateSaleItemInput[];
  global_discount_cents?: number;
  cash_received_cents?: number | null;
}

function getSaleById(db: Database.Database, companyId: number, saleId: number): Sale | null {
  const row = db
    .prepare(
      `SELECT s.*,
              u.full_name AS operator_name,
              pm.name AS payment_method_name,
              pm.code AS payment_method_code,
              cu.full_name AS cancelled_by_name
       FROM sales s
       JOIN users u ON u.id = s.user_id
       JOIN payment_methods pm ON pm.id = s.payment_method_id
       LEFT JOIN users cu ON cu.id = s.cancelled_by
       WHERE s.id = ? AND s.company_id = ?`,
    )
    .get(saleId, companyId) as Sale | undefined;
  if (!row) return null;

  const items = db
    .prepare('SELECT * FROM sale_items WHERE sale_id = ? AND company_id = ? ORDER BY id ASC')
    .all(saleId, companyId) as SaleItem[];

  const payments = db
    .prepare(
      `SELECT sp.*, pm.name AS payment_method_name, pm.code AS payment_method_code
       FROM sale_payments sp
       JOIN payment_methods pm ON pm.id = sp.payment_method_id
       WHERE sp.sale_id = ? AND sp.company_id = ?
       ORDER BY sp.id ASC`,
    )
    .all(saleId, companyId) as SalePayment[];

  return { ...row, items, payments };
}

export function listSales(
  db: Database.Database,
  actor: UserPublic,
  options: { startDate?: string; endDate?: string; limit?: number } = {},
): Sale[] {
  const cid = actor.company_id;
  const canSeeAll = actor.permissions.includes(PERMISSIONS.SALES_READ_ALL);
  let sql = `
    SELECT s.*,
           u.full_name AS operator_name,
           pm.name AS payment_method_name,
           pm.code AS payment_method_code,
           cu.full_name AS cancelled_by_name
    FROM sales s
    JOIN users u ON u.id = s.user_id
    JOIN payment_methods pm ON pm.id = s.payment_method_id
    LEFT JOIN users cu ON cu.id = s.cancelled_by
    WHERE s.company_id = ?
  `;
  const params: (string | number)[] = [cid];

  if (!canSeeAll) {
    sql += ` AND s.user_id = ?`;
    params.push(actor.id);
  }
  if (options.startDate) {
    sql += ` AND date(s.created_at) >= date(?)`;
    params.push(options.startDate);
  }
  if (options.endDate) {
    sql += ` AND date(s.created_at) <= date(?)`;
    params.push(options.endDate);
  }
  sql += ` ORDER BY s.created_at DESC, s.id DESC LIMIT ?`;
  params.push(options.limit ?? 100);

  const sales = db.prepare(sql).all(...params) as Sale[];
  if (sales.length === 0) return [];

  const getItems = db.prepare('SELECT * FROM sale_items WHERE sale_id = ? AND company_id = ? ORDER BY id ASC');
  const getPayments = db.prepare(
    `SELECT sp.*, pm.name AS payment_method_name, pm.code AS payment_method_code
     FROM sale_payments sp
     JOIN payment_methods pm ON pm.id = sp.payment_method_id
     WHERE sp.sale_id = ? AND sp.company_id = ? ORDER BY sp.id ASC`,
  );
  return sales.map((s) => ({
    ...s,
    items: getItems.all(s.id, cid) as SaleItem[],
    payments: getPayments.all(s.id, cid) as SalePayment[],
  }));
}

export function getSaleReceipt(db: Database.Database, actor: UserPublic, saleId: number): Sale {
  const sale = getSaleById(db, actor.company_id, saleId);
  if (!sale) {
    throw new BusinessError('Venda não encontrada nesta empresa.', 404);
  }
  const canSeeAll = actor.permissions.includes(PERMISSIONS.SALES_READ_ALL);
  if (!canSeeAll && sale.user_id !== actor.id) {
    throw new BusinessError('Sem permissão para consultar venda de outro operador.', 403);
  }
  return sale;
}

export function createSale(
  db: Database.Database,
  actor: UserPublic,
  input: CreateSaleInput,
): { sale: Sale; idempotent: boolean } {
  if (actor.company_modality !== 'integrated') {
    throw new BusinessError(
      'O PDV interno está disponível apenas na modalidade Gestão Integrada.',
      409,
    );
  }

  const idempotencyKey = input.idempotency_key?.trim();
  if (!idempotencyKey || idempotencyKey.length < 8) {
    throw new BusinessError('Chave de idempotência inválida para o pedido de venda.');
  }
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new BusinessError('Adicione ao menos um produto ao carrinho.');
  }

  return runInImmediateTransaction(db, () => {
    const cid = actor.company_id;

    // 1. Prevent duplicate sale submission
    const existingSale = db
      .prepare('SELECT id FROM sales WHERE company_id = ? AND idempotency_key = ?')
      .get(cid, idempotencyKey) as { id: number } | undefined;
    if (existingSale) {
      return { sale: getSaleById(db, cid, existingSale.id)!, idempotent: true };
    }

    // 2. Verify active open cash session for this user in this company
    const openSession = db
      .prepare(
        `SELECT id FROM cash_sessions WHERE company_id = ? AND user_id = ? AND status = 'aberto' ORDER BY id DESC LIMIT 1`,
      )
      .get(cid, actor.id) as { id: number } | undefined;
    if (!openSession) {
      throw new BusinessError(
        'É necessário abrir seu caixa antes de registrar vendas no PDV.',
        409,
      );
    }

    // 3. Payment method scoped to company
    const pm = db
      .prepare('SELECT * FROM payment_methods WHERE id = ? AND company_id = ? AND active = 1')
      .get(input.payment_method_id, cid) as
      | {
          id: number;
          code: string;
          name: string;
          fee_bps: number;
          settlement_days: number;
          is_physical_cash: number;
        }
      | undefined;
    if (!pm) {
      throw new BusinessError('Forma de pagamento inválida ou inativa para esta empresa.');
    }

    const settings = db
      .prepare(
        `SELECT operator_max_discount_bps, tax_regime, simples_das_bps, presumido_irpj_csll_bps
         FROM company_settings WHERE company_id = ?`,
      )
      .get(cid) as {
      operator_max_discount_bps: number;
      tax_regime: TaxRegime;
      simples_das_bps: number;
      presumido_irpj_csll_bps: number;
    };

    const today = todayIsoDate();

    const requestedItems = input.items.map((it) => ({
      product_id: Number(it.product_id),
      qty_milli: Math.round(Number(it.qty_milli)),
      discount_cents: Math.max(0, Math.round(Number(it.discount_cents ?? 0))),
    }));

    let totalGrossCents = 0;
    let totalItemDiscountsCents = 0;
    let totalCmvCents = 0;

    interface PreparedLotLine {
      product_id: number;
      product_name: string;
      unit_type: string;
      lot_id: number;
      lot_code: string;
      qty_milli: number;
      unit_price_cents: number;
      unit_cost_cents: number;
      gross_cents: number;
      discount_cents: number;
      tax_rule_name: string;
      tax_rate_bps: number;
    }

    const preparedLines: PreparedLotLine[] = [];

    for (const item of requestedItems) {
      if (!Number.isFinite(item.qty_milli) || item.qty_milli <= 0) {
        throw new BusinessError('Quantidade inválida no carrinho.');
      }

      const prod = db
        .prepare(
          `SELECT p.*, t.name AS tax_rule_name, t.total_bps AS tax_rule_bps
           FROM products p
           JOIN tax_rules t ON t.id = p.tax_rule_id
           WHERE p.id = ? AND p.company_id = ?`,
        )
        .get(item.product_id, cid) as
        | {
            id: number;
            name: string;
            unit_type: string;
            allows_fraction: number;
            sale_price_cents: number;
            active: number;
            tax_rule_name: string;
            tax_rule_bps: number;
          }
        | undefined;

      if (!prod || prod.active !== 1) {
        throw new BusinessError('Produto não encontrado ou inativo para esta empresa.');
      }
      if (prod.allows_fraction === 0 && item.qty_milli % 1000 !== 0) {
        throw new BusinessError(
          `O produto "${prod.name}" é vendido por unidade inteira e não aceita quantidade fracionada.`,
        );
      }

      const lineGross = Math.round((item.qty_milli * prod.sale_price_cents) / 1000);
      if (item.discount_cents > lineGross) {
        throw new BusinessError(`Desconto no item "${prod.name}" excede o valor do item.`);
      }

      totalGrossCents += lineGross;
      totalItemDiscountsCents += item.discount_cents;

      const allocations = allocateLotsForSale(
        db,
        cid,
        prod.id,
        prod.name,
        item.qty_milli,
        today,
      );

      let effectiveTaxBps = prod.tax_rule_bps;
      if (settings.tax_regime === 'lucro_presumido' && prod.tax_rule_bps > 0) {
        effectiveTaxBps = prod.tax_rule_bps + settings.presumido_irpj_csll_bps;
      }

      let remainingItemDiscount = item.discount_cents;
      allocations.forEach((alloc, idx) => {
        const allocGross = Math.round((alloc.qty_milli * prod.sale_price_cents) / 1000);
        const allocDiscount =
          idx === allocations.length - 1
            ? remainingItemDiscount
            : Math.min(
                remainingItemDiscount,
                Math.round((allocGross / Math.max(1, lineGross)) * item.discount_cents),
              );
        remainingItemDiscount -= allocDiscount;

        const allocCmv = Math.round((alloc.qty_milli * alloc.unit_cost_cents) / 1000);
        totalCmvCents += allocCmv;

        preparedLines.push({
          product_id: prod.id,
          product_name: prod.name,
          unit_type: prod.unit_type,
          lot_id: alloc.lot_id,
          lot_code: alloc.lot_code,
          qty_milli: alloc.qty_milli,
          unit_price_cents: prod.sale_price_cents,
          unit_cost_cents: alloc.unit_cost_cents,
          gross_cents: allocGross,
          discount_cents: allocDiscount,
          tax_rule_name: prod.tax_rule_name,
          tax_rate_bps: effectiveTaxBps,
        });
      });
    }

    const globalDiscount = Math.max(0, Math.round(Number(input.global_discount_cents ?? 0)));
    const totalDiscountCents = totalItemDiscountsCents + globalDiscount;

    if (totalDiscountCents > totalGrossCents) {
      throw new BusinessError('O desconto total não pode ultrapassar o valor bruto da venda.');
    }

    const hasUnlimitedDiscount = actor.permissions.includes(PERMISSIONS.SALES_DISCOUNT_UNLIMITED);
    if (!hasUnlimitedDiscount && totalGrossCents > 0) {
      const maxAllowedDiscount = Math.floor(
        (totalGrossCents * settings.operator_max_discount_bps) / 10000,
      );
      if (totalDiscountCents > maxAllowedDiscount) {
        throw new BusinessError(
          `Desconto acima do limite permitido para operador (${(settings.operator_max_discount_bps / 100).toFixed(2)}%). Solicite autorização do administrador.`,
          403,
        );
      }
    }

    const netCents = totalGrossCents - totalDiscountCents;

    let remainingGlobal = globalDiscount;
    const subtotalAfterItemDisc = Math.max(1, totalGrossCents - totalItemDiscountsCents);
    let totalTaxEstimatedCents = 0;

    const finalizedLines = preparedLines.map((line, idx) => {
      const afterItemDisc = line.gross_cents - line.discount_cents;
      const extraDisc =
        idx === preparedLines.length - 1
          ? remainingGlobal
          : Math.min(
              remainingGlobal,
              Math.round((afterItemDisc / subtotalAfterItemDisc) * globalDiscount),
            );
      remainingGlobal -= extraDisc;
      const lineTotalDisc = line.discount_cents + extraDisc;
      const lineNet = Math.max(0, line.gross_cents - lineTotalDisc);
      const lineTax = Math.round((lineNet * line.tax_rate_bps) / 10000);
      totalTaxEstimatedCents += lineTax;

      return {
        ...line,
        discount_cents: lineTotalDisc,
        net_cents: lineNet,
        tax_amount_cents: lineTax,
      };
    });

    let cashReceivedCents: number | null = null;
    let changeCents = 0;
    if (pm.is_physical_cash === 1) {
      cashReceivedCents =
        input.cash_received_cents !== undefined && input.cash_received_cents !== null
          ? Math.round(Number(input.cash_received_cents))
          : netCents;
      if (cashReceivedCents < netCents) {
        throw new BusinessError('Valor recebido em dinheiro é inferior ao total da venda.');
      }
      changeCents = cashReceivedCents - netCents;
    }

    const paymentFeeCents = Math.round((netCents * pm.fee_bps) / 10000);
    const netSettlementCents = netCents - paymentFeeCents;

    const saleRes = db
      .prepare(
        `INSERT INTO sales (
          company_id, idempotency_key, source_type, cash_session_id, user_id, payment_method_id,
          gross_cents, discount_cents, net_cents, cmv_cents,
          tax_regime_snapshot, tax_estimated_cents, payment_fee_cents, net_settlement_cents,
          cash_received_cents, change_cents, status, is_demo
        ) VALUES (?, ?, 'pdv_interno', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'concluida', 0)`,
      )
      .run(
        cid,
        idempotencyKey,
        openSession.id,
        actor.id,
        pm.id,
        totalGrossCents,
        totalDiscountCents,
        netCents,
        totalCmvCents,
        settings.tax_regime,
        totalTaxEstimatedCents,
        paymentFeeCents,
        netSettlementCents,
        cashReceivedCents,
        changeCents,
      );
    const saleId = Number(saleRes.lastInsertRowid);

    // Record sale_payments
    db.prepare(
      `INSERT INTO sale_payments (
        company_id, sale_id, payment_method_id, amount_cents, fee_cents, net_cents,
        settlement_days, cash_received_cents, change_cents, is_demo
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    ).run(
      cid,
      saleId,
      pm.id,
      netCents,
      paymentFeeCents,
      netSettlementCents,
      pm.settlement_days,
      cashReceivedCents,
      changeCents,
    );

    const insertItem = db.prepare(
      `INSERT INTO sale_items (
        company_id, sale_id, product_id, product_name, unit_type, lot_id, lot_code,
        qty_milli, unit_price_cents, unit_cost_cents, gross_cents, discount_cents, net_cents,
        tax_rule_name, tax_rate_bps, tax_amount_cents
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const deductLot = db.prepare(
      `UPDATE product_lots SET qty_milli = qty_milli - ? WHERE id = ? AND company_id = ? AND qty_milli >= ?`,
    );
    const insertMove = db.prepare(
      `INSERT INTO stock_movements (
        company_id, product_id, lot_id, movement_type, qty_milli, unit_cost_cents, total_cost_cents,
        reason, reference_type, reference_id, user_id, is_demo
      ) VALUES (?, ?, ?, 'saida_venda', ?, ?, ?, ?, 'sales', ?, ?, 0)`,
    );
    const insertTaxEst = db.prepare(
      `INSERT INTO tax_estimates (
        company_id, sale_id, origin, tax_regime, tax_rule_name, tax_rate_bps,
        base_amount_cents, estimated_tax_cents, reference_date, notes, is_demo
      ) VALUES (?, ?, 'pdv_interno', ?, ?, ?, ?, ?, ?, ?, 0)`,
    );

    for (const line of finalizedLines) {
      const upd = deductLot.run(line.qty_milli, line.lot_id, cid, line.qty_milli);
      if (upd.changes !== 1) {
        throw new BusinessError(
          `Concorrência detectada no estoque de "${line.product_name}". Tente novamente.`,
          409,
        );
      }
      insertItem.run(
        cid,
        saleId,
        line.product_id,
        line.product_name,
        line.unit_type,
        line.lot_id,
        line.lot_code,
        line.qty_milli,
        line.unit_price_cents,
        line.unit_cost_cents,
        line.gross_cents,
        line.discount_cents,
        line.net_cents,
        line.tax_rule_name,
        line.tax_rate_bps,
        line.tax_amount_cents,
      );
      const lineCmv = Math.round((line.qty_milli * line.unit_cost_cents) / 1000);
      insertMove.run(
        cid,
        line.product_id,
        line.lot_id,
        line.qty_milli,
        line.unit_cost_cents,
        lineCmv,
        `Venda PDV #${saleId}`,
        saleId,
        actor.id,
      );
      insertTaxEst.run(
        cid,
        saleId,
        settings.tax_regime,
        line.tax_rule_name,
        line.tax_rate_bps,
        line.net_cents,
        line.tax_amount_cents,
        today,
        `Venda PDV #${saleId} - ${line.product_name}`,
      );
    }

    if (pm.settlement_days === 0) {
      db.prepare(
        `INSERT INTO financial_transactions (
          company_id, category, transaction_type, origin, sale_id, payment_method_id,
          description, amount_cents, fee_cents, net_amount_cents, cmv_cents, tax_estimated_cents,
          operation_date, due_date, settled_at, status, user_id, is_demo
        ) VALUES (?, 'Vendas PDV', 'receita', 'pdv_interno', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), 'liquidado', ?, 0)`,
      ).run(
        cid,
        saleId,
        pm.id,
        `Venda PDV #${saleId} (${pm.name})`,
        netCents,
        paymentFeeCents,
        netSettlementCents,
        totalCmvCents,
        totalTaxEstimatedCents,
        today,
        today,
        actor.id,
      );
    } else {
      const dueDate = addDaysIsoDate(today, pm.settlement_days);
      db.prepare(
        `INSERT INTO accounts_receivable (
          company_id, sale_id, payment_method_id, description, gross_amount_cents, fee_cents, net_amount_cents,
          due_date, status, is_demo
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pendente', 0)`,
      ).run(
        cid,
        saleId,
        pm.id,
        `Recebível ${pm.name} - Venda #${saleId}`,
        netCents,
        paymentFeeCents,
        netSettlementCents,
        dueDate,
      );
    }

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'CREATE_SALE',
      entity: 'sales',
      entityId: saleId,
      details: `Venda #${saleId} concluída (${pm.name}) - Líquido: R$ ${(netCents / 100).toFixed(2)}`,
    });

    return { sale: getSaleById(db, cid, saleId)!, idempotent: false };
  });
}

export function cancelSale(
  db: Database.Database,
  actor: UserPublic,
  saleId: number,
  input: {
    reason: string;
    item_conditions: { sale_item_id: number; return_condition: ReturnCondition }[];
  },
): Sale {
  const cleanReason = input.reason?.trim();
  if (!cleanReason) {
    throw new BusinessError('Informe o motivo do cancelamento da venda.');
  }

  return runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const sale = db
      .prepare('SELECT * FROM sales WHERE id = ? AND company_id = ?')
      .get(saleId, cid) as (Sale & { payment_method_id: number }) | undefined;
    if (!sale) {
      throw new BusinessError('Venda não encontrada nesta empresa.', 404);
    }
    if (sale.status === 'cancelada') {
      throw new BusinessError('Esta venda já foi cancelada anteriormente.', 409);
    }

    const cancelledAt = new Date().toISOString();
    const cancelDate = cancelledAt.slice(0, 10);
    const upd = db
      .prepare(
        `UPDATE sales
         SET status = 'cancelada', cancel_reason = ?, cancelled_by = ?, cancelled_at = ?
         WHERE id = ? AND company_id = ? AND status = 'concluida'`,
      )
      .run(cleanReason, actor.id, cancelledAt, saleId, cid);

    if (upd.changes !== 1) {
      throw new BusinessError('Não foi possível cancelar esta venda (status alterado).', 409);
    }

    const items = db
      .prepare('SELECT * FROM sale_items WHERE sale_id = ? AND company_id = ?')
      .all(saleId, cid) as SaleItem[];
    const conditionMap = new Map(
      (input.item_conditions || []).map((c) => [c.sale_item_id, c.return_condition]),
    );

    const updateItemCondition = db.prepare(
      `UPDATE sale_items SET return_condition = ? WHERE id = ? AND company_id = ?`,
    );
    const restoreLot = db.prepare(
      `UPDATE product_lots SET qty_milli = qty_milli + ? WHERE id = ? AND company_id = ?`,
    );
    const insertMove = db.prepare(
      `INSERT INTO stock_movements (
        company_id, product_id, lot_id, movement_type, qty_milli, unit_cost_cents, total_cost_cents,
        reason, reference_type, reference_id, user_id, is_demo, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'sales', ?, ?, 0, ?)`,
    );

    for (const item of items) {
      const cond: ReturnCondition = conditionMap.get(item.id) || 'integra';
      if (!['integra', 'avariada', 'vencida'].includes(cond)) {
        throw new BusinessError('Condição de devolução inválida.');
      }
      updateItemCondition.run(cond, item.id, cid);

      const totalCost = Math.round((item.qty_milli * item.unit_cost_cents) / 1000);

      if (cond === 'integra' && item.lot_id) {
        restoreLot.run(item.qty_milli, item.lot_id, cid);
        insertMove.run(
          cid,
          item.product_id,
          item.lot_id,
          'estorno_integro',
          item.qty_milli,
          item.unit_cost_cents,
          totalCost,
          `Estorno íntegro da venda #${saleId}: ${cleanReason}`,
          saleId,
          actor.id,
          cancelledAt,
        );
      } else {
        const moveType = cond === 'vencida' ? 'estorno_vencido' : 'estorno_avariado';
        insertMove.run(
          cid,
          item.product_id,
          item.lot_id,
          moveType,
          item.qty_milli,
          item.unit_cost_cents,
          totalCost,
          `Devolução descartada (${cond}) da venda #${saleId}: ${cleanReason}`,
          saleId,
          actor.id,
          cancelledAt,
        );
      }
    }

    const existingImmTx = db
      .prepare(
        `SELECT id, amount_cents, fee_cents, net_amount_cents, payment_method_id
         FROM financial_transactions WHERE sale_id = ? AND company_id = ?`,
      )
      .get(saleId, cid) as
      | {
          id: number;
          amount_cents: number;
          fee_cents: number;
          net_amount_cents: number;
          payment_method_id: number | null;
        }
      | undefined;

    if (existingImmTx) {
      db.prepare(
        `INSERT INTO financial_transactions (
          company_id, category, transaction_type, origin, reversal_of_sale_id, payment_method_id,
          description, amount_cents, fee_cents, net_amount_cents,
          operation_date, due_date, settled_at, status, user_id, is_demo, created_at
        ) VALUES (?, 'Estornos', 'receita', 'estorno', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'estornado', ?, 0, ?)`,
      ).run(
        cid,
        saleId,
        existingImmTx.payment_method_id,
        `Estorno Venda #${saleId} - ${cleanReason}`,
        -existingImmTx.amount_cents,
        -existingImmTx.fee_cents,
        -existingImmTx.net_amount_cents,
        cancelDate,
        cancelDate,
        cancelledAt,
        actor.id,
        cancelledAt,
      );
    } else {
      const rec = db
        .prepare('SELECT * FROM accounts_receivable WHERE sale_id = ? AND company_id = ?')
        .get(saleId, cid) as
        | {
            id: number;
            status: string;
            gross_amount_cents: number;
            fee_cents: number;
            net_amount_cents: number;
            payment_method_id: number | null;
          }
        | undefined;
      if (rec) {
        if (rec.status === 'pendente') {
          db.prepare(
            `UPDATE accounts_receivable SET status = 'cancelado' WHERE id = ? AND company_id = ?`,
          ).run(rec.id, cid);
        } else if (rec.status === 'recebido') {
          db.prepare(
            `INSERT INTO financial_transactions (
              company_id, category, transaction_type, origin, reversal_of_sale_id, payment_method_id,
              description, amount_cents, fee_cents, net_amount_cents,
              operation_date, due_date, settled_at, status, user_id, is_demo, created_at
            ) VALUES (?, 'Estornos', 'receita', 'estorno', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'estornado', ?, 0, ?)`,
          ).run(
            cid,
            saleId,
            rec.payment_method_id,
            `Estorno Recebível Venda #${saleId} - ${cleanReason}`,
            -rec.gross_amount_cents,
            -rec.fee_cents,
            -rec.net_amount_cents,
            cancelDate,
            cancelDate,
            cancelledAt,
            actor.id,
            cancelledAt,
          );
        }
      }
    }

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'CANCEL_SALE',
      entity: 'sales',
      entityId: saleId,
      details: `Venda #${saleId} cancelada em ${cancelledAt}. Motivo: ${cleanReason}`,
    });

    return getSaleById(db, cid, saleId)!;
  });
}
