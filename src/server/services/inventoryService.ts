import type Database from 'better-sqlite3';
import { runInImmediateTransaction } from '../db/connection.ts';
import { logAudit } from './auditService.ts';
import { addDaysIsoDate, todayIsoDate } from '../../shared/formatters.ts';
import type { Product, ProductLot, StockMovement, UnitType, UserPublic } from '../../shared/types.ts';

export class BusinessError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export function getAlertDays(db: Database.Database, companyId: number): number {
  const row = db
    .prepare('SELECT alert_days_before_expiry FROM company_settings WHERE company_id = ?')
    .get(companyId) as { alert_days_before_expiry: number } | undefined;
  return row?.alert_days_before_expiry ?? 15;
}

export function listProducts(
  db: Database.Database,
  companyId: number,
  options: { includeInactive?: boolean; includeLots?: boolean; search?: string; categoryId?: number } = {},
): Product[] {
  const today = todayIsoDate();
  const alertDays = getAlertDays(db, companyId);
  const nearLimit = addDaysIsoDate(today, alertDays);

  let sql = `
    SELECT p.*,
           c.name AS category_name,
           s.name AS supplier_name,
           t.name AS tax_rule_name,
           t.total_bps AS tax_rule_bps,
           (
             EXISTS (SELECT 1 FROM sale_items si WHERE si.product_id = p.id)
             OR EXISTS (SELECT 1 FROM stock_movements sm WHERE sm.product_id = p.id)
             OR EXISTS (SELECT 1 FROM product_lots pl WHERE pl.product_id = p.id)
           ) AS has_history
    FROM products p
    JOIN categories c ON c.id = p.category_id
    LEFT JOIN suppliers s ON s.id = p.supplier_id
    JOIN tax_rules t ON t.id = p.tax_rule_id
    WHERE p.company_id = ?
  `;
  const params: (string | number)[] = [companyId];

  if (!options.includeInactive) {
    sql += ` AND p.active = 1`;
  }
  if (options.categoryId) {
    sql += ` AND p.category_id = ?`;
    params.push(options.categoryId);
  }
  if (options.search && options.search.trim()) {
    const q = `%${options.search.trim()}%`;
    sql += ` AND (p.name LIKE ? OR p.barcode LIKE ? OR p.sku LIKE ? OR COALESCE(p.description, '') LIKE ?)`;
    params.push(q, q, q, q);
  }
  sql += ` ORDER BY p.name ASC`;

  const rows = db.prepare(sql).all(...params) as (Omit<
    Product,
    'allows_fraction' | 'has_expiry' | 'active' | 'is_demo' | 'has_history'
  > & {
    allows_fraction: number;
    has_expiry: number;
    active: number;
    is_demo: number;
    has_history: number;
  })[];

  const lotsRows = db
    .prepare(
      `SELECT l.*, s.name AS supplier_name
       FROM product_lots l
       LEFT JOIN suppliers s ON s.id = l.supplier_id
       WHERE l.company_id = ? AND l.qty_milli > 0
       ORDER BY CASE WHEN l.expiry_date IS NULL THEN 1 ELSE 0 END ASC, l.expiry_date ASC, l.received_at ASC, l.id ASC`,
    )
    .all(companyId) as (ProductLot & { supplier_name: string | null })[];

  const lotsByProduct = new Map<number, ProductLot[]>();
  for (const lot of lotsRows) {
    const isExpired = Boolean(lot.expiry_date && lot.expiry_date < today);
    const isNear = Boolean(lot.expiry_date && lot.expiry_date >= today && lot.expiry_date <= nearLimit);
    const enriched: ProductLot = {
      ...lot,
      is_expired: isExpired,
      is_near_expiry: isNear,
    };
    const arr = lotsByProduct.get(lot.product_id) || [];
    arr.push(enriched);
    lotsByProduct.set(lot.product_id, arr);
  }

  return rows.map((r) => {
    const pLots = lotsByProduct.get(r.id) || [];
    let available = 0;
    let expired = 0;
    let nearestExpiry: string | null = null;

    for (const l of pLots) {
      if (l.is_expired) {
        expired += l.qty_milli;
      } else {
        available += l.qty_milli;
        if (l.expiry_date && (!nearestExpiry || l.expiry_date < nearestExpiry)) {
          nearestExpiry = l.expiry_date;
        }
      }
    }

    return {
      ...r,
      allows_fraction: r.allows_fraction === 1,
      has_expiry: r.has_expiry === 1,
      active: r.active === 1,
      is_demo: r.is_demo === 1,
      has_history: r.has_history === 1,
      available_qty_milli: available,
      expired_qty_milli: expired,
      nearest_expiry: nearestExpiry,
      lots: options.includeLots ? pLots : undefined,
    };
  });
}

export function createProduct(
  db: Database.Database,
  actor: UserPublic,
  input: {
    sku: string;
    barcode?: string | null;
    name: string;
    description?: string | null;
    category_id: number;
    supplier_id?: number | null;
    tax_rule_id: number;
    unit_type: UnitType;
    allows_fraction: boolean;
    has_expiry: boolean;
    cost_price_cents: number;
    sale_price_cents: number;
    min_stock_milli: number;
  },
): Product {
  return runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const cleanSku = input.sku.trim().toUpperCase();
    const cleanBarcode = input.barcode?.trim() || null;
    const cleanName = input.name.trim();
    const cleanDesc = input.description?.trim() || null;
    if (!cleanSku || !cleanName) {
      throw new BusinessError('Código interno (SKU) e nome do produto são obrigatórios.');
    }
    if (input.cost_price_cents < 0 || input.sale_price_cents < 0 || input.min_stock_milli < 0) {
      throw new BusinessError('Preços e estoque mínimo não podem ser negativos.');
    }
    if (input.unit_type === 'UN' && input.allows_fraction) {
      throw new BusinessError('Produtos vendidos por unidade (UN) não permitem quantidade fracionada.');
    }

    // Enforce company ownership of category, tax rule and supplier
    const cat = db
      .prepare('SELECT id FROM categories WHERE id = ? AND company_id = ?')
      .get(input.category_id, cid);
    if (!cat) throw new BusinessError('Categoria inválida para esta empresa.');

    const tax = db
      .prepare('SELECT id FROM tax_rules WHERE id = ? AND company_id = ?')
      .get(input.tax_rule_id, cid);
    if (!tax) throw new BusinessError('Regra tributária inválida para esta empresa.');

    if (input.supplier_id) {
      const sup = db
        .prepare('SELECT id FROM suppliers WHERE id = ? AND company_id = ?')
        .get(input.supplier_id, cid);
      if (!sup) throw new BusinessError('Fornecedor inválido para esta empresa.');
    }

    const res = db
      .prepare(
        `INSERT INTO products (
          company_id, sku, barcode, name, description, category_id, supplier_id, tax_rule_id,
          unit_type, allows_fraction, has_expiry, cost_price_cents, sale_price_cents,
          min_stock_milli, active, is_demo
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0)`,
      )
      .run(
        cid,
        cleanSku,
        cleanBarcode,
        cleanName,
        cleanDesc,
        input.category_id,
        input.supplier_id ?? null,
        input.tax_rule_id,
        input.unit_type,
        input.allows_fraction ? 1 : 0,
        input.has_expiry ? 1 : 0,
        input.cost_price_cents,
        input.sale_price_cents,
        input.min_stock_milli,
      );

    const newId = Number(res.lastInsertRowid);
    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'CREATE_PRODUCT',
      entity: 'products',
      entityId: newId,
      details: `Produto cadastrado: ${cleanName} (${cleanSku})`,
    });

    return listProducts(db, cid, { includeInactive: true, includeLots: true }).find((p) => p.id === newId)!;
  });
}

export function updateProduct(
  db: Database.Database,
  actor: UserPublic,
  productId: number,
  input: Partial<{
    barcode: string | null;
    name: string;
    description: string | null;
    category_id: number;
    supplier_id: number | null;
    tax_rule_id: number;
    unit_type: UnitType;
    allows_fraction: boolean;
    has_expiry: boolean;
    cost_price_cents: number;
    sale_price_cents: number;
    min_stock_milli: number;
    active: boolean;
  }>,
): Product {
  return runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const current = db
      .prepare('SELECT * FROM products WHERE id = ? AND company_id = ?')
      .get(productId, cid) as Record<string, unknown> | undefined;
    if (!current) {
      throw new BusinessError('Produto não encontrado nesta empresa.', 404);
    }

    const unitType = input.unit_type ?? (current.unit_type as UnitType);
    const allowsFraction =
      input.allows_fraction !== undefined ? input.allows_fraction : current.allows_fraction === 1;
    if (unitType === 'UN' && allowsFraction) {
      throw new BusinessError('Produtos em unidade (UN) não permitem fração.');
    }

    const cost = input.cost_price_cents ?? Number(current.cost_price_cents);
    const sale = input.sale_price_cents ?? Number(current.sale_price_cents);
    const minStock = input.min_stock_milli ?? Number(current.min_stock_milli);
    if (cost < 0 || sale < 0 || minStock < 0) {
      throw new BusinessError('Valores de custo, venda e estoque mínimo devem ser não negativos.');
    }

    if (input.category_id !== undefined) {
      const cat = db
        .prepare('SELECT id FROM categories WHERE id = ? AND company_id = ?')
        .get(input.category_id, cid);
      if (!cat) throw new BusinessError('Categoria inválida para esta empresa.');
    }
    if (input.tax_rule_id !== undefined) {
      const tax = db
        .prepare('SELECT id FROM tax_rules WHERE id = ? AND company_id = ?')
        .get(input.tax_rule_id, cid);
      if (!tax) throw new BusinessError('Regra tributária inválida para esta empresa.');
    }
    if (input.supplier_id !== undefined && input.supplier_id !== null) {
      const sup = db
        .prepare('SELECT id FROM suppliers WHERE id = ? AND company_id = ?')
        .get(input.supplier_id, cid);
      if (!sup) throw new BusinessError('Fornecedor inválido para esta empresa.');
    }

    db.prepare(
      `UPDATE products
       SET barcode = ?, name = ?, description = ?, category_id = ?, supplier_id = ?, tax_rule_id = ?,
           unit_type = ?, allows_fraction = ?, has_expiry = ?, cost_price_cents = ?,
           sale_price_cents = ?, min_stock_milli = ?, active = ?, updated_at = datetime('now')
       WHERE id = ? AND company_id = ?`,
    ).run(
      input.barcode !== undefined ? (input.barcode?.trim() || null) : current.barcode,
      input.name !== undefined ? input.name.trim() : current.name,
      input.description !== undefined ? (input.description?.trim() || null) : current.description,
      input.category_id ?? current.category_id,
      input.supplier_id !== undefined ? input.supplier_id : current.supplier_id,
      input.tax_rule_id ?? current.tax_rule_id,
      unitType,
      allowsFraction ? 1 : 0,
      input.has_expiry !== undefined ? (input.has_expiry ? 1 : 0) : current.has_expiry,
      cost,
      sale,
      minStock,
      input.active !== undefined ? (input.active ? 1 : 0) : current.active,
      productId,
      cid,
    );

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'UPDATE_PRODUCT',
      entity: 'products',
      entityId: productId,
      details: `Produto atualizado: ${input.name?.trim() || current.name}`,
    });

    return listProducts(db, cid, { includeInactive: true, includeLots: true }).find((p) => p.id === productId)!;
  });
}

export function deleteProductWithoutHistory(
  db: Database.Database,
  actor: UserPublic,
  productId: number,
): void {
  runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const prod = db
      .prepare('SELECT id, name, sku FROM products WHERE id = ? AND company_id = ?')
      .get(productId, cid) as { id: number; name: string; sku: string } | undefined;
    if (!prod) {
      throw new BusinessError('Produto não encontrado nesta empresa.', 404);
    }

    const hasHistory = db
      .prepare(
        `SELECT (
           EXISTS (SELECT 1 FROM sale_items WHERE product_id = ?)
           OR EXISTS (SELECT 1 FROM stock_movements WHERE product_id = ?)
           OR EXISTS (SELECT 1 FROM product_lots WHERE product_id = ?)
         ) AS has_hist`,
      )
      .get(productId, productId, productId) as { has_hist: number };

    if (hasHistory.has_hist === 1) {
      throw new BusinessError(
        'Este produto possui histórico de lotes, movimentações ou vendas e não pode ser excluído permanentemente. Utilize a opção Inativar.',
        409,
      );
    }

    db.prepare('DELETE FROM products WHERE id = ? AND company_id = ?').run(productId, cid);

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'DELETE_PRODUCT',
      entity: 'products',
      entityId: productId,
      details: `Produto sem histórico excluído permanentemente: ${prod.name} (${prod.sku})`,
    });
  });
}

export function addProductLot(
  db: Database.Database,
  actor: UserPublic,
  input: {
    product_id: number;
    lot_code: string;
    expiry_date?: string | null;
    qty_milli: number;
    unit_cost_cents: number;
    supplier_id?: number | null;
    reason?: string;
  },
): ProductLot {
  return runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    const product = db
      .prepare('SELECT * FROM products WHERE id = ? AND company_id = ?')
      .get(input.product_id, cid) as
      | { id: number; name: string; allows_fraction: number; has_expiry: number; supplier_id: number | null }
      | undefined;
    if (!product) {
      throw new BusinessError('Produto não encontrado nesta empresa.', 404);
    }
    if (input.qty_milli <= 0) {
      throw new BusinessError('A quantidade de entrada deve ser maior que zero.');
    }
    if (product.allows_fraction === 0 && input.qty_milli % 1000 !== 0) {
      throw new BusinessError('Este produto não permite quantidades fracionadas.');
    }
    if (input.unit_cost_cents < 0) {
      throw new BusinessError('O custo unitário não pode ser negativo.');
    }

    const lotCode = input.lot_code.trim().toUpperCase();
    if (!lotCode) {
      throw new BusinessError('Código do lote é obrigatório.');
    }

    const expiry = product.has_expiry === 1 ? (input.expiry_date?.trim() || null) : null;
    if (product.has_expiry === 1 && !expiry) {
      throw new BusinessError('Informe a data de validade para este produto perecível.');
    }

    const existingLot = db
      .prepare('SELECT * FROM product_lots WHERE company_id = ? AND product_id = ? AND lot_code = ?')
      .get(cid, input.product_id, lotCode) as ProductLot | undefined;

    let lotId: number;
    if (existingLot) {
      db.prepare(
        `UPDATE product_lots
         SET qty_milli = qty_milli + ?, initial_qty_milli = initial_qty_milli + ?, unit_cost_cents = ?
         WHERE id = ? AND company_id = ?`,
      ).run(input.qty_milli, input.qty_milli, input.unit_cost_cents, existingLot.id, cid);
      lotId = existingLot.id;
    } else {
      const res = db
        .prepare(
          `INSERT INTO product_lots (
            company_id, product_id, lot_code, expiry_date, qty_milli, initial_qty_milli,
            unit_cost_cents, supplier_id, is_demo
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        )
        .run(
          cid,
          input.product_id,
          lotCode,
          expiry,
          input.qty_milli,
          input.qty_milli,
          input.unit_cost_cents,
          input.supplier_id ?? product.supplier_id,
        );
      lotId = Number(res.lastInsertRowid);
    }

    const totalCost = Math.round((input.qty_milli * input.unit_cost_cents) / 1000);
    db.prepare(
      `INSERT INTO stock_movements (
        company_id, product_id, lot_id, movement_type, qty_milli, unit_cost_cents, total_cost_cents,
        reason, reference_type, reference_id, user_id, is_demo
      ) VALUES (?, ?, ?, 'entrada', ?, ?, ?, ?, 'product_lots', ?, ?, 0)`,
    ).run(
      cid,
      input.product_id,
      lotId,
      input.qty_milli,
      input.unit_cost_cents,
      totalCost,
      input.reason?.trim() || `Entrada de lote ${lotCode}`,
      lotId,
      actor.id,
    );

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: 'STOCK_ENTRY',
      entity: 'product_lots',
      entityId: lotId,
      details: `Entrada no produto ${product.name} - Lote ${lotCode}`,
    });

    return db.prepare('SELECT * FROM product_lots WHERE id = ? AND company_id = ?').get(lotId, cid) as ProductLot;
  });
}

export function registerStockLoss(
  db: Database.Database,
  actor: UserPublic,
  input: {
    product_id: number;
    lot_id: number;
    movement_type: 'perda' | 'avaria' | 'vencido';
    qty_milli: number;
    reason: string;
  },
): void {
  runInImmediateTransaction(db, () => {
    const cid = actor.company_id;
    if (input.qty_milli <= 0) {
      throw new BusinessError('A quantidade da baixa deve ser maior que zero.');
    }
    const lot = db
      .prepare('SELECT * FROM product_lots WHERE id = ? AND product_id = ? AND company_id = ?')
      .get(input.lot_id, input.product_id, cid) as ProductLot | undefined;
    if (!lot) {
      throw new BusinessError('Lote não encontrado para este produto.', 404);
    }
    if (lot.qty_milli < input.qty_milli) {
      throw new BusinessError('Saldo do lote insuficiente para registrar esta baixa.', 409);
    }
    const product = db
      .prepare('SELECT name, allows_fraction FROM products WHERE id = ? AND company_id = ?')
      .get(input.product_id, cid) as { name: string; allows_fraction: number };
    if (product.allows_fraction === 0 && input.qty_milli % 1000 !== 0) {
      throw new BusinessError('Produto unitário não aceita quantidade fracionada.');
    }

    db.prepare('UPDATE product_lots SET qty_milli = qty_milli - ? WHERE id = ? AND company_id = ?').run(
      input.qty_milli,
      lot.id,
      cid,
    );

    const totalCost = Math.round((input.qty_milli * lot.unit_cost_cents) / 1000);
    db.prepare(
      `INSERT INTO stock_movements (
        company_id, product_id, lot_id, movement_type, qty_milli, unit_cost_cents, total_cost_cents,
        reason, reference_type, reference_id, user_id, is_demo
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'product_lots', ?, ?, 0)`,
    ).run(
      cid,
      input.product_id,
      lot.id,
      input.movement_type,
      input.qty_milli,
      lot.unit_cost_cents,
      totalCost,
      input.reason.trim() || `Registro de ${input.movement_type}`,
      lot.id,
      actor.id,
    );

    logAudit(db, {
      companyId: cid,
      userId: actor.id,
      username: actor.username,
      roleName: actor.role_name,
      action: `STOCK_${input.movement_type.toUpperCase()}`,
      entity: 'stock_movements',
      entityId: lot.id,
      details: `Baixa (${input.movement_type}) no produto ${product.name} - Lote ${lot.lot_code}: ${input.reason}`,
    });
  });
}

export interface LotAllocation {
  lot_id: number;
  lot_code: string;
  qty_milli: number;
  unit_cost_cents: number;
}

export function allocateLotsForSale(
  db: Database.Database,
  companyId: number,
  productId: number,
  productName: string,
  requestedMilli: number,
  todayIso: string,
): LotAllocation[] {
  const validLots = db
    .prepare(
      `SELECT id, lot_code, expiry_date, qty_milli, unit_cost_cents
       FROM product_lots
       WHERE company_id = ?
         AND product_id = ?
         AND qty_milli > 0
         AND (expiry_date IS NULL OR expiry_date >= ?)
       ORDER BY
         CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END ASC,
         expiry_date ASC,
         received_at ASC,
         id ASC`,
    )
    .all(companyId, productId, todayIso) as {
    id: number;
    lot_code: string;
    expiry_date: string | null;
    qty_milli: number;
    unit_cost_cents: number;
  }[];

  const totalValid = validLots.reduce((acc, l) => acc + l.qty_milli, 0);

  if (totalValid < requestedMilli) {
    const expiredCheck = db
      .prepare(
        `SELECT COALESCE(SUM(qty_milli), 0) AS expired_milli
         FROM product_lots
         WHERE company_id = ? AND product_id = ? AND qty_milli > 0 AND expiry_date IS NOT NULL AND expiry_date < ?`,
      )
      .get(companyId, productId, todayIso) as { expired_milli: number };

    if (expiredCheck.expired_milli > 0 && totalValid === 0) {
      throw new BusinessError(
        `Venda bloqueada: o estoque restante de "${productName}" está vencido e não pode ser comercializado.`,
        409,
      );
    }
    if (expiredCheck.expired_milli > 0) {
      throw new BusinessError(
        `Estoque válido insuficiente para "${productName}" (lotes vencidos foram bloqueados automaticamente).`,
        409,
      );
    }
    throw new BusinessError(
      `Estoque insuficiente para "${productName}". Operação impedida para evitar saldo negativo.`,
      409,
    );
  }

  let remaining = requestedMilli;
  const allocations: LotAllocation[] = [];

  for (const lot of validLots) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, lot.qty_milli);
    allocations.push({
      lot_id: lot.id,
      lot_code: lot.lot_code,
      qty_milli: take,
      unit_cost_cents: lot.unit_cost_cents,
    });
    remaining -= take;
  }

  return allocations;
}

export function listStockMovements(
  db: Database.Database,
  companyId: number,
  limit = 150,
): StockMovement[] {
  return db
    .prepare(
      `SELECT m.*, p.name AS product_name, p.unit_type, l.lot_code, u.username
       FROM stock_movements m
       JOIN products p ON p.id = m.product_id
       LEFT JOIN product_lots l ON l.id = m.lot_id
       JOIN users u ON u.id = m.user_id
       WHERE m.company_id = ?
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT ?`,
    )
    .all(companyId, limit) as StockMovement[];
}
