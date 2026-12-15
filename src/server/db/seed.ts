import type Database from 'better-sqlite3';
import {
  ADMIN_DEFAULT_PERMISSIONS,
  CASHIER_DEFAULT_PERMISSIONS,
  PERMISSION_DESCRIPTIONS,
} from '../../shared/permissions.ts';
import { addDaysIsoDate, todayIsoDate } from '../../shared/formatters.ts';
import { hashPassword, initializeCompanyDefaults } from '../services/authService.ts';
import { runInImmediateTransaction } from './connection.ts';

export function ensureCoreReferenceData(db: Database.Database): void {
  runInImmediateTransaction(db, () => {
    db.prepare(
      `INSERT OR IGNORE INTO roles (slug, name, description) VALUES (?, ?, ?)`,
    ).run('admin', 'Administrador', 'Superusuário com acesso completo à sua empresa');
    db.prepare(
      `INSERT OR IGNORE INTO roles (slug, name, description) VALUES (?, ?, ?)`,
    ).run('cashier', 'Operador de caixa', 'Acesso ao PDV, consultas e próprio caixa');

    const adminRole = db.prepare(`SELECT id FROM roles WHERE slug = 'admin'`).get() as { id: number };
    const cashierRole = db.prepare(`SELECT id FROM roles WHERE slug = 'cashier'`).get() as {
      id: number;
    };

    const insertPerm = db.prepare(
      `INSERT OR IGNORE INTO permissions (key, description) VALUES (?, ?)`,
    );
    for (const [key, desc] of Object.entries(PERMISSION_DESCRIPTIONS)) {
      insertPerm.run(key, desc);
    }

    const permRows = db.prepare('SELECT id, key FROM permissions').all() as {
      id: number;
      key: string;
    }[];
    const permByKey = new Map(permRows.map((p) => [p.key, p.id]));

    const insertRolePerm = db.prepare(
      `INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`,
    );
    for (const key of ADMIN_DEFAULT_PERMISSIONS) {
      const pid = permByKey.get(key);
      if (pid) insertRolePerm.run(adminRole.id, pid);
    }
    for (const key of CASHIER_DEFAULT_PERMISSIONS) {
      const pid = permByKey.get(key);
      if (pid) insertRolePerm.run(cashierRole.id, pid);
    }

    // Optional automatic provisioning via environment passcode
    const envPass =
      process.env.DEMO_SEED_PASSCODE?.trim() || process.env.ADMIN_INITIAL_PASSCODE?.trim();
    const adminCount = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM company_users cu JOIN roles r ON r.id = cu.role_id WHERE r.slug = 'admin'`,
      )
      .get() as { cnt: number };

    if (envPass && adminCount.cnt === 0) {
      const compRes = db
        .prepare(
          `INSERT INTO companies (
            cnpj, legal_name, trade_name, address, phone, email, tax_regime, modality, active, is_demo
          ) VALUES ('11222333000181', 'Mercearia Bom Preço Ltda', 'Mercearia Bom Preço', 'Rua das Palmeiras, 145 - Centro', '(11) 3456-7890', 'contato@merceariabompreco.com.br', 'simples_nacional', 'integrated', 1, 0)`,
        )
        .run();
      const companyId = Number(compRes.lastInsertRowid);
      initializeCompanyDefaults(db, companyId, 'simples_nacional', true);

      const { salt, hash } = hashPassword(envPass);
      const uRes = db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, password_salt, active, is_demo)
           VALUES ('admin', 'Administrador do Sistema', ?, ?, 1, 0)`,
        )
        .run(hash, salt);
      const adminId = Number(uRes.lastInsertRowid);

      db.prepare(
        `INSERT INTO company_users (company_id, user_id, role_id, active, is_default, is_demo)
         VALUES (?, ?, ?, 1, 1, 0)`,
      ).run(companyId, adminId, adminRole.id);

      const cHash = hashPassword(envPass);
      const cRes = db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, password_salt, active, is_demo)
           VALUES ('caixa', 'Operador de Caixa (Demo)', ?, ?, 1, 1)`,
        )
        .run(cHash.hash, cHash.salt);
      const cashierId = Number(cRes.lastInsertRowid);

      db.prepare(
        `INSERT INTO company_users (company_id, user_id, role_id, active, is_default, is_demo)
         VALUES (?, ?, ?, 1, 1, 1)`,
      ).run(companyId, cashierId, cashierRole.id);

      seedDemoCompaniesData(db, companyId, adminId, cashierId, envPass);
    }
  });
}

export function seedDemoCompaniesData(
  db: Database.Database,
  primaryCompanyId: number,
  adminUserId: number,
  cashierUserId: number | null,
  financeAdminPassword: string | null,
): void {
  const existingProducts = db
    .prepare(`SELECT COUNT(*) AS cnt FROM products WHERE company_id = ? AND is_demo = 1`)
    .get(primaryCompanyId) as { cnt: number };
  if (existingProducts.cnt > 0) return;

  const today = todayIsoDate();
  const operatorId = cashierUserId ?? adminUserId;

  // ============================================================================
  // EMPRESA DEMONSTRATIVA 1: Gestão Integrada (Mercearia completa)
  // ============================================================================
  const insertCat = db.prepare(
    `INSERT OR IGNORE INTO categories (company_id, name, description, active, is_demo) VALUES (?, ?, ?, 1, 1)`,
  );
  insertCat.run(primaryCompanyId, 'Mercearia Seca', 'Arroz, feijão, café, massas e grãos');
  insertCat.run(primaryCompanyId, 'Laticínios & Frios', 'Leites, queijos, iogurtes e manteigas');
  insertCat.run(primaryCompanyId, 'Bebidas', 'Sucos, refrigerantes e águas');
  insertCat.run(primaryCompanyId, 'Hortifrúti', 'Frutas, legumes e verduras a granel');
  insertCat.run(primaryCompanyId, 'Higiene & Limpeza', 'Produtos de limpeza e utilidades');

  const getCatId = (name: string) =>
    (
      db
        .prepare('SELECT id FROM categories WHERE company_id = ? AND name = ?')
        .get(primaryCompanyId, name) as { id: number }
    ).id;

  const insertSup = db.prepare(
    `INSERT INTO suppliers (company_id, name, document, phone, email, address, active, is_demo)
     VALUES (?, ?, ?, ?, ?, ?, 1, 1)`,
  );
  const sup1 = Number(
    insertSup.run(
      primaryCompanyId,
      'Atacado Central Alimentos',
      '23.456.789/0001-12',
      '(11) 3321-4400',
      'pedidos@atacadocentral.com.br',
      'Av. dos Estados, 800 - São Paulo/SP',
    ).lastInsertRowid,
  );
  const sup2 = Number(
    insertSup.run(
      primaryCompanyId,
      'Laticínios Serra Azul',
      '34.567.890/0001-23',
      '(11) 3880-1200',
      'comercial@serraazul.com.br',
      'Rod. Fernão Dias, Km 42 - Atibaia/SP',
    ).lastInsertRowid,
  );
  const sup3 = Number(
    insertSup.run(
      primaryCompanyId,
      'Distribuidora Vale Verde',
      '45.678.901/0001-34',
      '(11) 3490-7711',
      'contato@valeverde.com.br',
      'Rua das Hortas, 220 - Campinas/SP',
    ).lastInsertRowid,
  );
  const sup4 = Number(
    insertSup.run(
      primaryCompanyId,
      'Bebidas & Utilidades Sul',
      '56.789.012/0001-45',
      '(11) 3611-9050',
      'vendas@bebidassul.com.br',
      'Av. Industrial, 1150 - Guarulhos/SP',
    ).lastInsertRowid,
  );

  const taxRows = db
    .prepare('SELECT id, name, total_bps FROM tax_rules WHERE company_id = ? ORDER BY id ASC')
    .all(primaryCompanyId) as { id: number; name: string; total_bps: number }[];
  const taxSimples = taxRows[0].id;
  const taxCesta = taxRows[1].id;
  const taxBebidas = taxRows[2].id;
  const taxIsento = taxRows[3].id;

  const insertProd = db.prepare(
    `INSERT INTO products (
      company_id, sku, barcode, name, description, category_id, supplier_id, tax_rule_id,
      unit_type, allows_fraction, has_expiry, cost_price_cents, sale_price_cents,
      min_stock_milli, active, is_demo
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)`,
  );

  const productsSeed: {
    sku: string;
    barcode: string;
    name: string;
    desc: string;
    cat: string;
    sup: number;
    tax: number;
    unit: 'UN' | 'KG' | 'L';
    frac: number;
    hasExp: number;
    cost: number;
    price: number;
    minMilli: number;
    lots: { code: string; exp: string | null; qty: number; cost: number; daysAgo: number }[];
  }[] = [
    {
      sku: 'MER-001',
      barcode: '7891000100101',
      name: 'Arroz Tipo 1 (5 kg)',
      desc: 'Arroz branco agulhinha tipo 1 pacote 5 kg',
      cat: 'Mercearia Seca',
      sup: sup1,
      tax: taxCesta,
      unit: 'UN',
      frac: 0,
      hasExp: 1,
      cost: 1950,
      price: 2790,
      minMilli: 10000,
      lots: [
        { code: 'L-ARZ-01', exp: addDaysIsoDate(today, 45), qty: 18000, cost: 1950, daysAgo: 20 },
        { code: 'L-ARZ-02', exp: addDaysIsoDate(today, 180), qty: 24000, cost: 1980, daysAgo: 5 },
      ],
    },
    {
      sku: 'MER-002',
      barcode: '7891000100102',
      name: 'Feijão Carioca (1 kg)',
      desc: 'Feijão carioca selecionado pacote 1 kg',
      cat: 'Mercearia Seca',
      sup: sup1,
      tax: taxCesta,
      unit: 'UN',
      frac: 0,
      hasExp: 1,
      cost: 540,
      price: 890,
      minMilli: 15000,
      lots: [
        { code: 'L-FEJ-01', exp: addDaysIsoDate(today, 90), qty: 30000, cost: 540, daysAgo: 15 },
      ],
    },
    {
      sku: 'MER-003',
      barcode: '7891000100103',
      name: 'Café Torrado e Moído (500 g)',
      desc: 'Café tradicional torrado e moído a vácuo',
      cat: 'Mercearia Seca',
      sup: sup1,
      tax: taxCesta,
      unit: 'UN',
      frac: 0,
      hasExp: 1,
      cost: 1280,
      price: 1890,
      minMilli: 12000,
      lots: [
        // Low stock + near expiry
        { code: 'L-CAF-01', exp: addDaysIsoDate(today, 12), qty: 8000, cost: 1280, daysAgo: 25 },
      ],
    },
    {
      sku: 'LAT-001',
      barcode: '7892000200201',
      name: 'Leite Integral UHT (1 L)',
      desc: 'Leite UHT longa vida integral caixa 1 litro',
      cat: 'Laticínios & Frios',
      sup: sup2,
      tax: taxCesta,
      unit: 'UN',
      frac: 0,
      hasExp: 1,
      cost: 360,
      price: 549,
      minMilli: 24000,
      lots: [
        { code: 'L-LEI-01', exp: addDaysIsoDate(today, 9), qty: 14000, cost: 350, daysAgo: 18 },
        { code: 'L-LEI-02', exp: addDaysIsoDate(today, 75), qty: 36000, cost: 360, daysAgo: 3 },
      ],
    },
    {
      sku: 'LAT-002',
      barcode: '7892000200202',
      name: 'Iogurte Natural Integral (170 g)',
      desc: 'Iogurte natural integral refrigerado pote 170 g',
      cat: 'Laticínios & Frios',
      sup: sup2,
      tax: taxSimples,
      unit: 'UN',
      frac: 0,
      hasExp: 1,
      cost: 220,
      price: 390,
      minMilli: 10000,
      lots: [
        // Expired lot + valid near-expiry + valid regular lot
        { code: 'L-IOG-VENC', exp: addDaysIsoDate(today, -3), qty: 4000, cost: 210, daysAgo: 28 },
        { code: 'L-IOG-OK1', exp: addDaysIsoDate(today, 6), qty: 12000, cost: 220, daysAgo: 10 },
        { code: 'L-IOG-OK2', exp: addDaysIsoDate(today, 22), qty: 15000, cost: 220, daysAgo: 2 },
      ],
    },
    {
      sku: 'LAT-003',
      barcode: '2000000000101',
      name: 'Queijo Mussarela Fatiado (kg)',
      desc: 'Queijo mussarela fatiado no balcão (venda por peso)',
      cat: 'Laticínios & Frios',
      sup: sup2,
      tax: taxSimples,
      unit: 'KG',
      frac: 1,
      hasExp: 1,
      cost: 3190,
      price: 4690,
      minMilli: 5000,
      lots: [
        { code: 'L-QUE-01', exp: addDaysIsoDate(today, 11), qty: 6500, cost: 3190, daysAgo: 8 },
      ],
    },
    {
      sku: 'HOR-001',
      barcode: '2000000000201',
      name: 'Tomate Italiano Selecionado (kg)',
      desc: 'Tomate italiano fresco vendido por quilo',
      cat: 'Hortifrúti',
      sup: sup3,
      tax: taxIsento,
      unit: 'KG',
      frac: 1,
      hasExp: 1,
      cost: 480,
      price: 890,
      minMilli: 10000,
      lots: [
        { code: 'L-TOM-01', exp: addDaysIsoDate(today, 5), qty: 14500, cost: 480, daysAgo: 2 },
      ],
    },
    {
      sku: 'HOR-002',
      barcode: '2000000000202',
      name: 'Banana Prata Fresca (kg)',
      desc: 'Banana prata climatizada vendida a granel',
      cat: 'Hortifrúti',
      sup: sup3,
      tax: taxIsento,
      unit: 'KG',
      frac: 1,
      hasExp: 1,
      cost: 350,
      price: 690,
      minMilli: 8000,
      lots: [
        { code: 'L-BAN-01', exp: addDaysIsoDate(today, 4), qty: 6000, cost: 350, daysAgo: 2 },
      ],
    },
    {
      sku: 'BEB-001',
      barcode: '7893000300301',
      name: 'Refrigerante Cola Pet 2L',
      desc: 'Refrigerante sabor cola garrafa PET 2 litros',
      cat: 'Bebidas',
      sup: sup4,
      tax: taxBebidas,
      unit: 'UN',
      frac: 0,
      hasExp: 1,
      cost: 620,
      price: 990,
      minMilli: 18000,
      lots: [
        { code: 'L-REF-01', exp: addDaysIsoDate(today, 120), qty: 30000, cost: 620, daysAgo: 12 },
      ],
    },
    {
      sku: 'BEB-002',
      barcode: '7893000300302',
      name: 'Suco de Laranja Integral (1 L)',
      desc: 'Suco integral sem adição de açúcar garrafa 1 litro',
      cat: 'Bebidas',
      sup: sup4,
      tax: taxBebidas,
      unit: 'UN',
      frac: 0,
      hasExp: 1,
      cost: 690,
      price: 1150,
      minMilli: 12000,
      lots: [
        { code: 'L-SUC-01', exp: addDaysIsoDate(today, 35), qty: 5000, cost: 690, daysAgo: 7 },
      ],
    },
    {
      sku: 'LIM-001',
      barcode: '7894000400401',
      name: 'Detergente Líquido Neutro (500 ml)',
      desc: 'Detergente lava-louças neutro sem prazo de validade perecível',
      cat: 'Higiene & Limpeza',
      sup: sup4,
      tax: taxSimples,
      unit: 'UN',
      frac: 0,
      hasExp: 0,
      cost: 165,
      price: 299,
      minMilli: 20000,
      lots: [
        { code: 'L-DET-01', exp: null, qty: 18000, cost: 160, daysAgo: 30 },
        { code: 'L-DET-02', exp: null, qty: 24000, cost: 165, daysAgo: 5 },
      ],
    },
    {
      sku: 'LIM-002',
      barcode: '7894000400402',
      name: 'Papel Toalha Folha Dupla (2 rolos)',
      desc: 'Papel toalha multiuso pacote econômico',
      cat: 'Higiene & Limpeza',
      sup: sup4,
      tax: taxSimples,
      unit: 'UN',
      frac: 0,
      hasExp: 0,
      cost: 390,
      price: 650,
      minMilli: 10000,
      lots: [
        { code: 'L-PAP-01', exp: null, qty: 16000, cost: 390, daysAgo: 14 },
      ],
    },
  ];

  const createdProducts: {
    id: number;
    name: string;
    unit: string;
    price: number;
    cost: number;
    lotId: number;
    lotCode: string;
    taxName: string;
    taxBps: number;
  }[] = [];

  const insertLot = db.prepare(
    `INSERT INTO product_lots (
      company_id, product_id, lot_code, expiry_date, qty_milli, initial_qty_milli, unit_cost_cents, supplier_id, received_at, is_demo
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
  );
  const insertMove = db.prepare(
    `INSERT INTO stock_movements (
      company_id, product_id, lot_id, movement_type, qty_milli, unit_cost_cents, total_cost_cents,
      reason, reference_type, reference_id, user_id, is_demo, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
  );

  for (const p of productsSeed) {
    const prodId = Number(
      insertProd.run(
        primaryCompanyId,
        p.sku,
        p.barcode,
        p.name,
        p.desc,
        getCatId(p.cat),
        p.sup,
        p.tax,
        p.unit,
        p.frac,
        p.hasExp,
        p.cost,
        p.price,
        p.minMilli,
      ).lastInsertRowid,
    );
    const taxRow = db.prepare('SELECT name, total_bps FROM tax_rules WHERE id = ?').get(p.tax) as {
      name: string;
      total_bps: number;
    };

    let primaryLotId = 0;
    let primaryLotCode = '';
    for (const l of p.lots) {
      const receivedAt = `${addDaysIsoDate(today, -l.daysAgo)} 09:00:00`;
      const lotId = Number(
        insertLot.run(primaryCompanyId, prodId, l.code, l.exp, l.qty, l.qty, l.cost, p.sup, receivedAt).lastInsertRowid,
      );
      if (primaryLotId === 0 || (l.exp && l.exp >= today)) {
        primaryLotId = lotId;
        primaryLotCode = l.code;
      }
      const totalCost = Math.round((l.qty * l.cost) / 1000);
      insertMove.run(
        primaryCompanyId,
        prodId,
        lotId,
        'entrada',
        l.qty,
        l.cost,
        totalCost,
        'Entrada inicial de lote (Demonstração)',
        'product_lots',
        lotId,
        adminUserId,
        receivedAt,
      );
    }

    createdProducts.push({
      id: prodId,
      name: p.name,
      unit: p.unit,
      price: p.price,
      cost: p.cost,
      lotId: primaryLotId,
      lotCode: primaryLotCode,
      taxName: taxRow.name,
      taxBps: taxRow.total_bps,
    });
  }

  const closedSessionId = Number(
    db
      .prepare(
        `INSERT INTO cash_sessions (company_id, user_id, status, opening_balance_cents, expected_cash_cents, counted_cash_cents, difference_cents, notes, opened_at, closed_at, is_demo)
         VALUES (?, ?, 'fechado', 20000, 31760, 31760, 0, 'Fechamento anterior conferido', ?, ?, 1)`,
      )
      .run(
        primaryCompanyId,
        operatorId,
        `${addDaysIsoDate(today, -2)} 08:00:00`,
        `${addDaysIsoDate(today, -2)} 19:00:00`,
      ).lastInsertRowid,
  );

  const pmRows = db
    .prepare('SELECT id, code, name, fee_bps, settlement_days FROM payment_methods WHERE company_id = ?')
    .all(primaryCompanyId) as {
    id: number;
    code: string;
    name: string;
    fee_bps: number;
    settlement_days: number;
  }[];
  const pmByCode = new Map(pmRows.map((pm) => [pm.code, pm]));

  const demoSalesSpec = [
    { daysAgo: 8, pm: 'CASH', qtyList: [2000, 2000], prodIdx: [0, 1], discount: 0 },
    { daysAgo: 6, pm: 'PIX', qtyList: [1000, 3000], prodIdx: [2, 3], discount: 100 },
    { daysAgo: 4, pm: 'DEBIT', qtyList: [1500, 2000], prodIdx: [5, 8], discount: 0 },
    { daysAgo: 2, pm: 'CASH', qtyList: [3000, 2000], prodIdx: [10, 1], discount: 0 },
    { daysAgo: 1, pm: 'CREDIT', qtyList: [2000, 1500], prodIdx: [0, 6], discount: 200 },
    { daysAgo: 0, pm: 'PIX', qtyList: [1000, 2000], prodIdx: [2, 11], discount: 0 },
  ];

  const insertSale = db.prepare(
    `INSERT INTO sales (
      company_id, idempotency_key, source_type, cash_session_id, user_id, payment_method_id,
      gross_cents, discount_cents, net_cents, cmv_cents,
      tax_regime_snapshot, tax_estimated_cents, payment_fee_cents, net_settlement_cents,
      cash_received_cents, change_cents, status, is_demo, created_at
    ) VALUES (?, ?, 'pdv_interno', ?, ?, ?, ?, ?, ?, ?, 'simples_nacional', ?, ?, ?, ?, 0, 'concluida', 1, ?)`,
  );
  const insertSaleItem = db.prepare(
    `INSERT INTO sale_items (
      company_id, sale_id, product_id, product_name, unit_type, lot_id, lot_code,
      qty_milli, unit_price_cents, unit_cost_cents, gross_cents, discount_cents, net_cents,
      tax_rule_name, tax_rate_bps, tax_amount_cents
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertSalePayment = db.prepare(
    `INSERT INTO sale_payments (
      company_id, sale_id, payment_method_id, amount_cents, fee_cents, net_cents, settlement_days, cash_received_cents, change_cents, is_demo, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?)`,
  );
  const insertReceivable = db.prepare(
    `INSERT INTO accounts_receivable (
      company_id, sale_id, payment_method_id, description, gross_amount_cents, fee_cents, net_amount_cents,
      due_date, status, settled_at, is_demo, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
  );
  const insertFinTx = db.prepare(
    `INSERT INTO financial_transactions (
      company_id, category, transaction_type, origin, sale_id, receivable_id, payable_id, payment_method_id,
      description, amount_cents, fee_cents, net_amount_cents, cmv_cents, tax_estimated_cents,
      operation_date, due_date, settled_at, status, user_id, is_demo, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'liquidado', ?, 1, ?)`,
  );
  const insertTaxEst = db.prepare(
    `INSERT INTO tax_estimates (
      company_id, sale_id, financial_transaction_id, origin, tax_regime, tax_rule_name,
      tax_rate_bps, base_amount_cents, estimated_tax_cents, reference_date, notes, is_demo, created_at
    ) VALUES (?, ?, ?, ?, 'simples_nacional', ?, ?, ?, ?, ?, ?, 1, ?)`,
  );

  demoSalesSpec.forEach((spec, idx) => {
    const pm = pmByCode.get(spec.pm)!;
    const saleDate = addDaysIsoDate(today, -spec.daysAgo);
    const createdAt = `${saleDate} ${10 + idx}:15:00`;

    let gross = 0;
    let cmv = 0;
    const itemsCalc = spec.prodIdx.map((pIdx, i) => {
      const prod = createdProducts[pIdx];
      const qty = spec.qtyList[i];
      const itemGross = Math.round((qty * prod.price) / 1000);
      const itemCmv = Math.round((qty * prod.cost) / 1000);
      gross += itemGross;
      cmv += itemCmv;
      return { prod, qty, itemGross, itemCmv };
    });

    const net = Math.max(0, gross - spec.discount);
    let taxTotal = 0;
    const itemsWithTax = itemsCalc.map((it, i) => {
      const itemDisc = i === 0 ? spec.discount : 0;
      const itemNet = Math.max(0, it.itemGross - itemDisc);
      const itemTax = Math.round((itemNet * it.prod.taxBps) / 10000);
      taxTotal += itemTax;
      return { ...it, itemDisc, itemNet, itemTax };
    });

    const feeCents = Math.round((net * pm.fee_bps) / 10000);
    const netSettlement = net - feeCents;
    const cashRecv = pm.code === 'CASH' ? net : null;

    const saleId = Number(
      insertSale.run(
        primaryCompanyId,
        `demo-sale-${primaryCompanyId}-${idx + 1}`,
        closedSessionId,
        operatorId,
        pm.id,
        gross,
        spec.discount,
        net,
        cmv,
        taxTotal,
        feeCents,
        netSettlement,
        cashRecv,
        createdAt,
      ).lastInsertRowid,
    );

    insertSalePayment.run(
      primaryCompanyId,
      saleId,
      pm.id,
      net,
      feeCents,
      netSettlement,
      pm.settlement_days,
      cashRecv,
      createdAt,
    );

    for (const it of itemsWithTax) {
      insertSaleItem.run(
        primaryCompanyId,
        saleId,
        it.prod.id,
        it.prod.name,
        it.prod.unit,
        it.prod.lotId,
        it.prod.lotCode,
        it.qty,
        it.prod.price,
        it.prod.cost,
        it.itemGross,
        it.itemDisc,
        it.itemNet,
        it.prod.taxName,
        it.prod.taxBps,
        it.itemTax,
      );
      insertMove.run(
        primaryCompanyId,
        it.prod.id,
        it.prod.lotId,
        'saida_venda',
        it.qty,
        it.prod.cost,
        it.itemCmv,
        `Venda demonstrativa #${saleId}`,
        'sales',
        saleId,
        operatorId,
        createdAt,
      );
      insertTaxEst.run(
        primaryCompanyId,
        saleId,
        null,
        'pdv_interno',
        it.prod.taxName,
        it.prod.taxBps,
        it.itemNet,
        it.itemTax,
        saleDate,
        `Venda PDV #${saleId} - ${it.prod.name}`,
        createdAt,
      );
    }

    if (pm.settlement_days === 0) {
      insertFinTx.run(
        primaryCompanyId,
        'Vendas PDV',
        'receita',
        'pdv_interno',
        saleId,
        null,
        null,
        pm.id,
        `Venda PDV #${saleId} (${pm.name})`,
        net,
        feeCents,
        netSettlement,
        cmv,
        taxTotal,
        saleDate,
        saleDate,
        createdAt,
        operatorId,
        createdAt,
      );
    } else {
      const dueDate = addDaysIsoDate(saleDate, pm.settlement_days);
      const isSettled = dueDate <= today;
      const recId = Number(
        insertReceivable.run(
          primaryCompanyId,
          saleId,
          pm.id,
          `Recebível ${pm.name} - Venda #${saleId}`,
          net,
          feeCents,
          netSettlement,
          dueDate,
          isSettled ? 'recebido' : 'pendente',
          isSettled ? `${dueDate} 08:00:00` : null,
          createdAt,
        ).lastInsertRowid,
      );
      if (isSettled) {
        insertFinTx.run(
          primaryCompanyId,
          'Liquidação Cartão / Recebíveis',
          'receita',
          'liquidacao_recebivel',
          null,
          recId,
          null,
          pm.id,
          `Liquidação ${pm.name} Venda #${saleId}`,
          net,
          feeCents,
          netSettlement,
          null,
          null,
          dueDate,
          dueDate,
          `${dueDate} 08:00:00`,
          adminUserId,
          `${dueDate} 08:00:00`,
        );
      }
    }
  });

  // Demo Expenses & Accounts Payable for Company 1
  insertFinTx.run(
    primaryCompanyId,
    'Utilidades',
    'despesa',
    'manual',
    null,
    null,
    null,
    pmByCode.get('PIX')!.id,
    'Energia elétrica da mercearia',
    42500,
    0,
    42500,
    null,
    null,
    addDaysIsoDate(today, -5),
    addDaysIsoDate(today, -5),
    `${addDaysIsoDate(today, -5)} 14:00:00`,
    adminUserId,
    `${addDaysIsoDate(today, -5)} 14:00:00`,
  );
  insertFinTx.run(
    primaryCompanyId,
    'Operacional',
    'despesa',
    'manual',
    null,
    null,
    null,
    pmByCode.get('PIX')!.id,
    'Internet e sistema de balcão',
    12990,
    0,
    12990,
    null,
    null,
    addDaysIsoDate(today, -3),
    addDaysIsoDate(today, -3),
    `${addDaysIsoDate(today, -3)} 11:30:00`,
    adminUserId,
    `${addDaysIsoDate(today, -3)} 11:30:00`,
  );

  db.prepare(
    `INSERT INTO accounts_payable (company_id, description, supplier_id, category, amount_cents, due_date, status, is_demo)
     VALUES (?, ?, ?, 'Fornecedores', ?, ?, 'pendente', 1)`,
  ).run(primaryCompanyId, 'Boleto Atacado Central - Pedido #408', sup1, 145000, addDaysIsoDate(today, 5));
  db.prepare(
    `INSERT INTO accounts_payable (company_id, description, supplier_id, category, amount_cents, due_date, status, is_demo)
     VALUES (?, ?, NULL, 'Aluguel', ?, ?, 'pendente', 1)`,
  ).run(primaryCompanyId, 'Aluguel do ponto comercial', 220000, addDaysIsoDate(today, 10));

  // ============================================================================
  // EMPRESA DEMONSTRATIVA 2: Gestão Exclusivamente Financeira (CNPJ próprio)
  // ============================================================================
  const existingFinCompany = db
    .prepare(`SELECT id FROM companies WHERE cnpj = '45997418000153'`)
    .get() as { id: number } | undefined;

  if (!existingFinCompany && financeAdminPassword) {
    const finCompRes = db
      .prepare(
        `INSERT INTO companies (
          cnpj, legal_name, trade_name, address, phone, email, tax_regime, modality, active, is_demo
        ) VALUES (
          '45997418000153',
          'Horizonte Comércio e Distribuição Ltda',
          'Horizonte Gestão Financeira',
          'Av. Paulista, 910 - Bela Vista',
          '(11) 3099-4500',
          'financeiro@horizontedist.com.br',
          'simples_nacional',
          'finance_only',
          1,
          1
        )`,
      )
      .run();
    const finCompId = Number(finCompRes.lastInsertRowid);
    initializeCompanyDefaults(db, finCompId, 'simples_nacional', true);

    const adminRole = db.prepare(`SELECT id FROM roles WHERE slug = 'admin'`).get() as { id: number };
    const existingFinUser = db
      .prepare(`SELECT id FROM users WHERE LOWER(username) = 'admin_fin'`)
      .get() as { id: number } | undefined;

    let finAdminId: number;
    if (existingFinUser) {
      finAdminId = existingFinUser.id;
    } else {
      const fHash = hashPassword(financeAdminPassword);
      const fuRes = db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, password_salt, active, is_demo)
           VALUES ('admin_fin', 'Gestor Financeiro (Demo)', ?, ?, 1, 1)`,
        )
        .run(fHash.hash, fHash.salt);
      finAdminId = Number(fuRes.lastInsertRowid);
    }

    db.prepare(
      `INSERT OR IGNORE INTO company_users (company_id, user_id, role_id, active, is_default, is_demo)
       VALUES (?, ?, ?, 1, 1, 1)`,
    ).run(finCompId, finAdminId, adminRole.id);

    const finPms = db
      .prepare('SELECT id, code FROM payment_methods WHERE company_id = ?')
      .all(finCompId) as { id: number; code: string }[];
    const finPmMap = new Map(finPms.map((p) => [p.code, p.id]));

    // Historical import batch
    const importId = Number(
      db
        .prepare(
          `INSERT INTO import_history (
            company_id, user_id, filename, source_system, total_rows, imported_rows, duplicate_rows, error_rows, status, summary_json, is_demo
          ) VALUES (?, ?, 'movimentos_erp_externo.csv', 'ERP Externo (Demo)', 4, 4, 0, 0, 'concluido', '{"info":"Carga inicial demonstrativa"}', 1)`,
        )
        .run(finCompId, finAdminId).lastInsertRowid,
    );

    const extSales = [
      { daysAgo: 7, ref: 'EXT-ERP-1001', pm: 'PIX', gross: 185000, disc: 5000, cmv: 112000, tax: 7200 },
      { daysAgo: 4, ref: 'EXT-ERP-1002', pm: 'CREDIT', gross: 240000, disc: 0, cmv: 148000, tax: 9600 },
      { daysAgo: 2, ref: 'EXT-ERP-1003', pm: 'CASH', gross: 96000, disc: 2000, cmv: 58000, tax: 3760 },
    ];

    extSales.forEach((es, i) => {
      const opDate = addDaysIsoDate(today, -es.daysAgo);
      const net = es.gross - es.disc;
      const pmId = finPmMap.get(es.pm)!;
      const fee = es.pm === 'CREDIT' ? Math.round((net * 349) / 10000) : 0;
      const netSettle = net - fee;
      const createdAt = `${opDate} 16:00:00`;

      const saleId = Number(
        db
          .prepare(
            `INSERT INTO sales (
              company_id, idempotency_key, source_type, external_ref, cash_session_id, user_id, payment_method_id,
              gross_cents, discount_cents, net_cents, cmv_cents, tax_regime_snapshot, tax_estimated_cents,
              payment_fee_cents, net_settlement_cents, status, is_demo, created_at
            ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 'simples_nacional', ?, ?, ?, 'concluida', 1, ?)`,
          )
          .run(
            finCompId,
            `demo-ext-${i + 1}`,
            i < 2 ? 'importacao_csv' : 'sistema_externo',
            es.ref,
            finAdminId,
            pmId,
            es.gross,
            es.disc,
            net,
            es.cmv,
            es.tax,
            fee,
            netSettle,
            createdAt,
          ).lastInsertRowid,
      );

      if (es.pm === 'CREDIT') {
        const recId = Number(
          db
            .prepare(
              `INSERT INTO accounts_receivable (
                company_id, sale_id, payment_method_id, description, gross_amount_cents, fee_cents, net_amount_cents,
                due_date, status, is_demo, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pendente', 1, ?)`,
            )
            .run(
              finCompId,
              saleId,
              pmId,
              `Recebível Externo ${es.ref}`,
              net,
              fee,
              netSettle,
              addDaysIsoDate(opDate, 30),
              createdAt,
            ).lastInsertRowid,
        );
        void recId;
      } else {
        db.prepare(
          `INSERT INTO financial_transactions (
            company_id, category, transaction_type, origin, sale_id, payment_method_id,
            description, amount_cents, fee_cents, net_amount_cents, cmv_cents, tax_estimated_cents,
            operation_date, due_date, settled_at, status, external_ref, import_id, user_id, is_demo, created_at
          ) VALUES (?, 'Vendas Externas', 'receita', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'liquidado', ?, ?, ?, 1, ?)`,
        ).run(
          finCompId,
          i < 2 ? 'importacao_csv' : 'sistema_externo',
          saleId,
          pmId,
          `Venda Externa ${es.ref}`,
          net,
          fee,
          netSettle,
          es.cmv,
          es.tax,
          opDate,
          opDate,
          createdAt,
          es.ref,
          i < 2 ? importId : null,
          finAdminId,
          createdAt,
        );
      }

      db.prepare(
        `INSERT INTO tax_estimates (
          company_id, sale_id, origin, tax_regime, tax_rule_name, tax_rate_bps,
          base_amount_cents, estimated_tax_cents, reference_date, notes, is_demo, created_at
        ) VALUES (?, ?, ?, 'simples_nacional', 'Estimativa ERP Externo', 400, ?, ?, ?, ?, 1, ?)`,
      ).run(
        finCompId,
        saleId,
        i < 2 ? 'importacao_csv' : 'sistema_externo',
        net,
        es.tax,
        opDate,
        `Imposto informado/importado da venda externa ${es.ref}`,
        createdAt,
      );
    });

    db.prepare(
      `INSERT INTO financial_transactions (
        company_id, category, transaction_type, origin, payment_method_id,
        description, amount_cents, fee_cents, net_amount_cents, operation_date, due_date, settled_at,
        status, external_ref, import_id, user_id, is_demo, created_at
      ) VALUES (?, 'Aluguel', 'despesa', 'importacao_csv', ?, 'Aluguel galpão comercial (CSV)', 320000, 0, 320000, ?, ?, ?, 'liquidado', 'EXT-DESP-01', ?, ?, 1, ?)`,
    ).run(
      finCompId,
      finPmMap.get('PIX')!,
      addDaysIsoDate(today, -5),
      addDaysIsoDate(today, -5),
      `${addDaysIsoDate(today, -5)} 10:00:00`,
      importId,
      finAdminId,
      `${addDaysIsoDate(today, -5)} 10:00:00`,
    );

    db.prepare(
      `INSERT INTO accounts_payable (company_id, description, category, amount_cents, due_date, status, is_demo)
       VALUES (?, 'Fatura Software ERP Externo', 'Operacional', 49000, ?, 'pendente', 1)`,
    ).run(finCompId, addDaysIsoDate(today, 7));
  }
}

export function purgeDemoData(
  db: Database.Database,
  actor: { id: number; username: string; role_name: string; company_id: number },
): void {
  runInImmediateTransaction(db, () => {
    const cid = actor.company_id;

    db.prepare(`DELETE FROM tax_estimates WHERE company_id = ? AND is_demo = 1`).run(cid);
    db.prepare(`DELETE FROM financial_transactions WHERE company_id = ? AND is_demo = 1`).run(cid);
    db.prepare(`DELETE FROM import_history WHERE company_id = ? AND is_demo = 1`).run(cid);
    db.prepare(`DELETE FROM accounts_receivable WHERE company_id = ? AND is_demo = 1`).run(cid);
    db.prepare(`DELETE FROM accounts_payable WHERE company_id = ? AND is_demo = 1`).run(cid);
    db.prepare(`DELETE FROM sale_payments WHERE company_id = ? AND is_demo = 1`).run(cid);
    db.prepare(
      `DELETE FROM sale_items WHERE company_id = ? AND sale_id IN (SELECT id FROM sales WHERE company_id = ? AND is_demo = 1)`,
    ).run(cid, cid);
    db.prepare(`DELETE FROM sales WHERE company_id = ? AND is_demo = 1`).run(cid);
    db.prepare(`DELETE FROM cash_movements WHERE company_id = ? AND is_demo = 1`).run(cid);
    db.prepare(`DELETE FROM cash_sessions WHERE company_id = ? AND is_demo = 1`).run(cid);
    db.prepare(`DELETE FROM stock_movements WHERE company_id = ? AND is_demo = 1`).run(cid);

    db.prepare(
      `DELETE FROM product_lots
       WHERE company_id = ? AND is_demo = 1
         AND id NOT IN (SELECT DISTINCT lot_id FROM sale_items WHERE lot_id IS NOT NULL)
         AND id NOT IN (SELECT DISTINCT lot_id FROM stock_movements WHERE lot_id IS NOT NULL)`,
    ).run(cid);
    db.prepare(`UPDATE product_lots SET qty_milli = 0, is_demo = 0 WHERE company_id = ? AND is_demo = 1`).run(
      cid,
    );

    db.prepare(
      `DELETE FROM products
       WHERE company_id = ? AND is_demo = 1
         AND id NOT IN (SELECT DISTINCT product_id FROM sale_items)
         AND id NOT IN (SELECT DISTINCT product_id FROM stock_movements)
         AND id NOT IN (SELECT DISTINCT product_id FROM product_lots)`,
    ).run(cid);
    db.prepare(`UPDATE products SET active = 0, is_demo = 0 WHERE company_id = ? AND is_demo = 1`).run(cid);

    db.prepare(
      `DELETE FROM suppliers
       WHERE company_id = ? AND is_demo = 1
         AND id NOT IN (SELECT DISTINCT supplier_id FROM products WHERE supplier_id IS NOT NULL)
         AND id NOT IN (SELECT DISTINCT supplier_id FROM product_lots WHERE supplier_id IS NOT NULL)
         AND id NOT IN (SELECT DISTINCT supplier_id FROM accounts_payable WHERE supplier_id IS NOT NULL)`,
    ).run(cid);
    db.prepare(`UPDATE suppliers SET active = 0, is_demo = 0 WHERE company_id = ? AND is_demo = 1`).run(cid);

    db.prepare(
      `DELETE FROM categories
       WHERE company_id = ? AND is_demo = 1
         AND id NOT IN (SELECT DISTINCT category_id FROM products)`,
    ).run(cid);
    db.prepare(`UPDATE categories SET active = 0, is_demo = 0 WHERE company_id = ? AND is_demo = 1`).run(cid);

    // Revoke and detach demo users linked to this company
    const demoUserIds = db
      .prepare(`SELECT user_id FROM company_users WHERE company_id = ? AND is_demo = 1`)
      .all(cid) as { user_id: number }[];
    for (const d of demoUserIds) {
      db.prepare(`DELETE FROM user_sessions WHERE user_id = ? AND company_id = ?`).run(d.user_id, cid);
    }
    db.prepare(
      `DELETE FROM company_users
       WHERE company_id = ? AND is_demo = 1
         AND user_id NOT IN (SELECT DISTINCT user_id FROM sales WHERE company_id = ?)
         AND user_id NOT IN (SELECT DISTINCT user_id FROM cash_sessions WHERE company_id = ?)
         AND user_id NOT IN (SELECT DISTINCT user_id FROM financial_transactions WHERE company_id = ?)
         AND user_id NOT IN (SELECT DISTINCT user_id FROM stock_movements WHERE company_id = ?)`,
    ).run(cid, cid, cid, cid, cid);
    db.prepare(`UPDATE company_users SET active = 0, is_demo = 0 WHERE company_id = ? AND is_demo = 1`).run(
      cid,
    );

    db.prepare(
      `UPDATE company_settings SET demo_mode = 0, updated_at = datetime('now') WHERE company_id = ?`,
    ).run(cid);

    db.prepare(
      `INSERT INTO audit_logs (company_id, user_id, username, role_name, action, entity, details)
       VALUES (?, ?, ?, ?, 'PURGE_DEMO', 'system', 'Dados fictícios de demonstração removidos com segurança')`,
    ).run(cid, actor.id, actor.username, actor.role_name);
  });
}
