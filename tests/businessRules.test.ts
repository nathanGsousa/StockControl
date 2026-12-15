import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import * as XLSX from 'xlsx';
import { createApp } from '../src/server/app.ts';
import { closeDb, getDb } from '../src/server/db/connection.ts';
import { createConsistentBackup } from '../src/server/services/backupService.ts';
import { isValidCnpj } from '../src/shared/cnpj.ts';
import { addDaysIsoDate, todayIsoDate } from '../src/shared/formatters.ts';

let server: Server;
let baseUrl = '';
let tempDir = '';
let dbPath = '';
let adminToken = '';
let adminCompanyId = 0;
let cashierToken = '';
let financeOnlyToken = '';
let financeOnlyCompanyId = 0;

async function reqJson<T>(
  route: string,
  options: RequestInit & { token?: string; companyId?: number } = {},
): Promise<{ status: number; data: T }> {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (options.token) {
    headers.set('Authorization', `Bearer ${options.token}`);
  }
  if (options.companyId) {
    headers.set('x-company-id', String(options.companyId));
  }
  const res = await fetch(`${baseUrl}${route}`, { ...options, headers });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

test.before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockcontrol-test-'));
  dbPath = path.join(tempDir, 'test.db');
  const app = createApp({ dbPath });
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

test.after(async () => {
  closeDb();
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('1. Bootstrap inicial protegido multiempresa com CNPJ válido e bloqueio de segunda tentativa', async () => {
  assert.equal(isValidCnpj('11.222.333/0001-81'), true);
  assert.equal(isValidCnpj('12.345.678/0001-95'), true);
  assert.equal(isValidCnpj('11.111.111/1111-11'), false);

  const status1 = await reqJson<{ needsBootstrap: boolean }>('/api/auth/status');
  assert.equal(status1.status, 200);
  assert.equal(status1.data.needsBootstrap, true);

  const boot = await reqJson<{
    token: string;
    user: { role_slug: string; company_id: number; company_cnpj: string; company_modality: string };
  }>('/api/auth/bootstrap-admin', {
    method: 'POST',
    body: JSON.stringify({
      username: 'admin',
      full_name: 'Administrador Teste',
      password: 'Admin@StrongPassword123',
      company_cnpj: '11.222.333/0001-81',
      company_legal_name: 'Mercearia Modelo Ltda',
      company_trade_name: 'Mercearia Modelo',
      company_modality: 'integrated',
      company_tax_regime: 'simples_nacional',
      enable_demo_data: true,
      create_demo_cashier: true,
      demo_cashier_password: 'Caixa@Password123',
    }),
  });
  assert.equal(boot.status, 201);
  assert.equal(boot.data.user.role_slug, 'admin');
  assert.equal(boot.data.user.company_cnpj, '11.222.333/0001-81');
  assert.equal(boot.data.user.company_modality, 'integrated');
  adminToken = boot.data.token;
  adminCompanyId = boot.data.user.company_id;

  // Second bootstrap attempt MUST fail with 403
  const boot2 = await reqJson<{ error: string }>('/api/auth/bootstrap-admin', {
    method: 'POST',
    body: JSON.stringify({
      username: 'attacker',
      full_name: 'Attacker',
      password: 'Password123',
      company_cnpj: '12345678000195',
      company_legal_name: 'Fake',
      company_trade_name: 'Fake',
    }),
  });
  assert.equal(boot2.status, 403);
});

test('2. Autenticação do operador, rate limit em falhas e revogação de sessão', async () => {
  const loginRes = await reqJson<{ token: string; user: { role_slug: string; company_id: number } }>(
    '/api/auth/login',
    {
      method: 'POST',
      body: JSON.stringify({ username: 'caixa', password: 'Caixa@Password123' }),
    },
  );
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.data.user.role_slug, 'cashier');
  assert.equal(loginRes.data.user.company_id, adminCompanyId);
  cashierToken = loginRes.data.token;

  // Revoke session via logout -> token must become invalid immediately
  const tempLogin = await reqJson<{ token: string }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'caixa', password: 'Caixa@Password123' }),
  });
  assert.equal(tempLogin.status, 200);

  const logoutRes = await reqJson('/api/auth/logout', {
    method: 'POST',
    token: tempLogin.data.token,
  });
  assert.equal(logoutRes.status, 200);

  const meAfterLogout = await reqJson('/api/auth/me', { token: tempLogin.data.token });
  assert.equal(meAfterLogout.status, 401);

  // Rate-limiting test on a dedicated nonexistent username
  for (let i = 0; i < 5; i++) {
    await reqJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'brute_target', password: 'wrong' }),
    });
  }
  const locked = await reqJson('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'brute_target', password: 'wrong' }),
  });
  assert.equal(locked.status, 429);
});

test('3. Restrições RBAC aplicadas rigorosamente no servidor para Operador de Caixa', async () => {
  const createProdForbidden = await reqJson('/api/products', {
    method: 'POST',
    token: cashierToken,
    body: JSON.stringify({ name: 'Teste', sku: 'X-1' }),
  });
  assert.equal(createProdForbidden.status, 403);

  const usersForbidden = await reqJson('/api/users', { token: cashierToken });
  assert.equal(usersForbidden.status, 403);

  const taxConfigForbidden = await reqJson('/api/taxes/rules', {
    method: 'POST',
    token: cashierToken,
    body: JSON.stringify({ name: 'Hack', icms_bps: 0 }),
  });
  assert.equal(taxConfigForbidden.status, 403);

  const integrationsForbidden = await reqJson('/api/integrations', { token: cashierToken });
  assert.equal(integrationsForbidden.status, 403);

  const exportForbidden = await reqJson('/api/reports/export', { token: cashierToken });
  assert.equal(exportForbidden.status, 403);

  const purgeForbidden = await reqJson('/api/demo/purge', {
    method: 'POST',
    token: cashierToken,
    body: JSON.stringify({ confirm_password: 'Caixa@Password123' }),
  });
  assert.equal(purgeForbidden.status, 403);
});

test('4. FEFO automático, bloqueio de lotes vencidos e FIFO para produtos sem validade', async () => {
  const today = todayIsoDate();
  const prodsRes = await reqJson<{
    products: { id: number; sku: string; name: string; lots: { id: number; lot_code: string; qty_milli: number }[] }[];
  }>('/api/products?includeLots=true', { token: adminToken });

  const yogurt = prodsRes.data.products.find((p) => p.sku === 'LAT-002')!;
  const detergent = prodsRes.data.products.find((p) => p.sku === 'LIM-001')!;
  assert.ok(yogurt);
  assert.ok(detergent);

  // Open cashier cash session
  const openCash = await reqJson<{ session: { id: number } }>('/api/cash-sessions/open', {
    method: 'POST',
    token: cashierToken,
    body: JSON.stringify({ opening_balance_cents: 10000 }),
  });
  assert.equal(openCash.status, 201);

  const pmRes = await reqJson<{ paymentMethods: { id: number; code: string }[] }>(
    '/api/payment-methods',
    { token: cashierToken },
  );
  const cashPm = pmRes.data.paymentMethods.find((p) => p.code === 'CASH')!;

  // Sell 14 units of yogurt:
  // Demo yogurt has: L-IOG-VENC (expired, 4 un) + L-IOG-OK1 (near expiry, 12 un) + L-IOG-OK2 (later expiry, 15 un)
  // FEFO must skip L-IOG-VENC completely, consume 12 un from L-IOG-OK1 and 2 un from L-IOG-OK2!
  const saleRes = await reqJson<{
    sale: { id: number; items: { lot_code: string; qty_milli: number }[] };
  }>('/api/sales', {
    method: 'POST',
    token: cashierToken,
    body: JSON.stringify({
      idempotency_key: 'test-fefo-sale-001',
      payment_method_id: cashPm.id,
      items: [
        { product_id: yogurt.id, qty_milli: 14000 },
        { product_id: detergent.id, qty_milli: 2000 }, // Non-perishable FIFO -> L-DET-01 first
      ],
      cash_received_cents: 10000,
    }),
  });
  assert.equal(saleRes.status, 201);

  const yogurtLines = saleRes.data.sale.items.filter((i) => i.lot_code?.startsWith('L-IOG'));
  assert.equal(yogurtLines.length, 2);
  assert.equal(yogurtLines[0].lot_code, 'L-IOG-OK1');
  assert.equal(yogurtLines[0].qty_milli, 12000);
  assert.equal(yogurtLines[1].lot_code, 'L-IOG-OK2');
  assert.equal(yogurtLines[1].qty_milli, 2000);

  const detLine = saleRes.data.sale.items.find((i) => i.lot_code?.startsWith('L-DET'));
  assert.equal(detLine?.lot_code, 'L-DET-01');

  // Create a product with ONLY an expired lot and verify sale is blocked
  const catRes = await reqJson<{ categories: { id: number }[] }>('/api/categories', {
    token: adminToken,
  });
  const taxRes = await reqJson<{ rules: { id: number }[] }>('/api/taxes', { token: adminToken });
  const expProd = await reqJson<{ product: { id: number; description: string | null } }>('/api/products', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({
      sku: 'EXP-TEST',
      name: 'Produto Somente Vencido',
      description: 'Produto de teste com lote vencido',
      category_id: catRes.data.categories[0].id,
      tax_rule_id: taxRes.data.rules[0].id,
      unit_type: 'UN',
      allows_fraction: false,
      has_expiry: true,
      cost_price_cents: 500,
      sale_price_cents: 1000,
      min_stock_milli: 1000,
    }),
  });
  assert.equal(expProd.status, 201);
  assert.equal(expProd.data.product.description, 'Produto de teste com lote vencido');

  const addExpLot = await reqJson('/api/lots', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({
      product_id: expProd.data.product.id,
      lot_code: 'L-EXP-ONLY',
      expiry_date: addDaysIsoDate(today, -1),
      qty_milli: 5000,
      unit_cost_cents: 500,
    }),
  });
  assert.equal(addExpLot.status, 201);

  const blockedSale = await reqJson<{ error: string }>('/api/sales', {
    method: 'POST',
    token: cashierToken,
    body: JSON.stringify({
      idempotency_key: 'test-expired-block-001',
      payment_method_id: cashPm.id,
      items: [{ product_id: expProd.data.product.id, qty_milli: 1000 }],
      cash_received_cents: 1000,
    }),
  });
  assert.equal(blockedSale.status, 409);
  assert.match(blockedSale.data.error, /vencido/i);
});

test('5. Idempotência contra venda duplicada, limite de desconto do operador e prevenção de estoque negativo', async () => {
  const prodsRes = await reqJson<{ products: { id: number; sku: string; available_qty_milli: number }[] }>(
    '/api/products',
    { token: cashierToken },
  );
  const queijo = prodsRes.data.products.find((p) => p.sku === 'LAT-003')!;
  const pmRes = await reqJson<{ paymentMethods: { id: number; code: string }[] }>(
    '/api/payment-methods',
    { token: cashierToken },
  );
  const pixPm = pmRes.data.paymentMethods.find((p) => p.code === 'PIX')!;

  // Operator trying 20% discount (exceeds 5% limit) -> 403
  const illegalDisc = await reqJson('/api/sales', {
    method: 'POST',
    token: cashierToken,
    body: JSON.stringify({
      idempotency_key: 'test-disc-limit-001',
      payment_method_id: pixPm.id,
      items: [{ product_id: queijo.id, qty_milli: 1000 }],
      global_discount_cents: 1500,
    }),
  });
  assert.equal(illegalDisc.status, 403);

  // Attempting to sell more than available -> 409 (prevents negative stock)
  const overStock = await reqJson('/api/sales', {
    method: 'POST',
    token: cashierToken,
    body: JSON.stringify({
      idempotency_key: 'test-neg-stock-001',
      payment_method_id: pixPm.id,
      items: [{ product_id: queijo.id, qty_milli: queijo.available_qty_milli + 5000 }],
    }),
  });
  assert.equal(overStock.status, 409);

  // Idempotent fractional sale (0,350 kg)
  const firstCall = await reqJson<{ idempotent: boolean; sale: { id: number; net_cents: number } }>(
    '/api/sales',
    {
      method: 'POST',
      token: cashierToken,
      body: JSON.stringify({
        idempotency_key: 'test-idempotent-frac-001',
        payment_method_id: pixPm.id,
        items: [{ product_id: queijo.id, qty_milli: 350 }],
      }),
    },
  );
  assert.equal(firstCall.status, 201);
  assert.equal(firstCall.data.idempotent, false);

  const retryCall = await reqJson<{ idempotent: boolean; sale: { id: number; net_cents: number } }>(
    '/api/sales',
    {
      method: 'POST',
      token: cashierToken,
      body: JSON.stringify({
        idempotency_key: 'test-idempotent-frac-001',
        payment_method_id: pixPm.id,
        items: [{ product_id: queijo.id, qty_milli: 350 }],
      }),
    },
  );
  assert.equal(retryCall.status, 200);
  assert.equal(retryCall.data.idempotent, true);
  assert.equal(retryCall.data.sale.id, firstCall.data.sale.id);
});

test('6. Caixa físico (somente espécie), transferência interna sem gerar despesa e recebível de cartão D+30', async () => {
  const activeCashBefore = await reqJson<{
    session: { id: number; expected_cash_cents: number; pix_sales_cents: number; credit_sales_cents: number };
  }>('/api/cash-sessions/active', { token: cashierToken });

  const sumBefore = await reqJson<{
    summary: { despesas_operacionais_cents: number; receitas_recebidas_cents: number; recebiveis_pendentes_cents: number };
  }>('/api/finance/summary?period=monthly', { token: adminToken });

  const supMove = await reqJson<{ session: { expected_cash_cents: number } }>(
    `/api/cash-sessions/${activeCashBefore.data.session.id}/movements`,
    {
      method: 'POST',
      token: cashierToken,
      body: JSON.stringify({ movement_type: 'suprimento', amount_cents: 5000, notes: 'Troco' }),
    },
  );
  assert.equal(supMove.status, 201);
  assert.equal(
    supMove.data.session.expected_cash_cents,
    activeCashBefore.data.session.expected_cash_cents + 5000,
  );

  const prodsRes = await reqJson<{ products: { id: number; sku: string }[] }>('/api/products', {
    token: cashierToken,
  });
  const arroz = prodsRes.data.products.find((p) => p.sku === 'MER-001')!;
  const pmRes = await reqJson<{ paymentMethods: { id: number; code: string }[] }>(
    '/api/payment-methods',
    { token: cashierToken },
  );
  const creditPm = pmRes.data.paymentMethods.find((p) => p.code === 'CREDIT')!;

  const creditSale = await reqJson<{ sale: { id: number; net_cents: number; payment_fee_cents: number } }>(
    '/api/sales',
    {
      method: 'POST',
      token: cashierToken,
      body: JSON.stringify({
        idempotency_key: 'test-credit-d30-001',
        payment_method_id: creditPm.id,
        items: [{ product_id: arroz.id, qty_milli: 1000 }],
      }),
    },
  );
  assert.equal(creditSale.status, 201);
  assert.ok(creditSale.data.sale.payment_fee_cents > 0);

  const activeCashAfter = await reqJson<{
    session: { expected_cash_cents: number; credit_sales_cents: number };
  }>('/api/cash-sessions/active', { token: cashierToken });
  assert.equal(activeCashAfter.data.session.expected_cash_cents, supMove.data.session.expected_cash_cents);
  assert.equal(
    activeCashAfter.data.session.credit_sales_cents,
    activeCashBefore.data.session.credit_sales_cents + creditSale.data.sale.net_cents,
  );

  const sumAfter = await reqJson<{
    summary: { despesas_operacionais_cents: number; receitas_recebidas_cents: number; recebiveis_pendentes_cents: number };
  }>('/api/finance/summary?period=monthly', { token: adminToken });

  assert.equal(
    sumAfter.data.summary.despesas_operacionais_cents,
    sumBefore.data.summary.despesas_operacionais_cents,
  );
  assert.equal(
    sumAfter.data.summary.receitas_recebidas_cents,
    sumBefore.data.summary.receitas_recebidas_cents,
  );
  assert.ok(
    sumAfter.data.summary.recebiveis_pendentes_cents >
      sumBefore.data.summary.recebiveis_pendentes_cents,
  );

  // Admin deve conseguir identificar no financeiro qual operador/caixa realizou a venda
  const recsRes = await reqJson<{
    receivables: { sale_id: number | null; sale_operator_username?: string | null; sale_operator_role_slug?: string | null }[];
  }>('/api/finance/receivables', { token: adminToken });
  const creditRec = recsRes.data.receivables.find((r) => r.sale_id === creditSale.data.sale.id);
  assert.ok(creditRec);
  assert.equal(creditRec.sale_operator_username, 'caixa');
  assert.equal(creditRec.sale_operator_role_slug, 'cashier');

  const txListRes = await reqJson<{
    transactions: {
      origin: string;
      sale_id: number | null;
      sale_operator_username?: string | null;
      sale_operator_role_slug?: string | null;
    }[];
  }>('/api/finance/transactions?period=monthly', { token: adminToken });
  const cashierTx = txListRes.data.transactions.find(
    (t) => t.sale_id !== null && t.sale_operator_username === 'caixa',
  );
  assert.ok(cashierTx);
  assert.equal(cashierTx.sale_operator_role_slug, 'cashier');
});

test('7. Cancelamento único de venda com avaliação de condição de devolução (íntegra vs avariada)', async () => {
  const prodsBefore = await reqJson<{ products: { id: number; sku: string; available_qty_milli: number }[] }>(
    '/api/products',
    { token: adminToken },
  );
  const feijaoBefore = prodsBefore.data.products.find((p) => p.sku === 'MER-002')!;
  const cafeBefore = prodsBefore.data.products.find((p) => p.sku === 'MER-003')!;

  const pmRes = await reqJson<{ paymentMethods: { id: number; code: string }[] }>(
    '/api/payment-methods',
    { token: cashierToken },
  );
  const cashPm = pmRes.data.paymentMethods.find((p) => p.code === 'CASH')!;

  const saleRes = await reqJson<{
    sale: { id: number; items: { id: number; product_id: number }[] };
  }>('/api/sales', {
    method: 'POST',
    token: cashierToken,
    body: JSON.stringify({
      idempotency_key: 'test-cancel-flow-001',
      payment_method_id: cashPm.id,
      items: [
        { product_id: feijaoBefore.id, qty_milli: 2000 },
        { product_id: cafeBefore.id, qty_milli: 1000 },
      ],
      cash_received_cents: 5000,
    }),
  });
  assert.equal(saleRes.status, 201);

  const feijaoItem = saleRes.data.sale.items.find((i) => i.product_id === feijaoBefore.id)!;
  const cafeItem = saleRes.data.sale.items.find((i) => i.product_id === cafeBefore.id)!;

  const cancelRes = await reqJson<{ sale: { status: string } }>(
    `/api/sales/${saleRes.data.sale.id}/cancel`,
    {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        reason: 'Teste de devolução mista',
        item_conditions: [
          { sale_item_id: feijaoItem.id, return_condition: 'integra' },
          { sale_item_id: cafeItem.id, return_condition: 'avariada' },
        ],
      }),
    },
  );
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.data.sale.status, 'cancelada');

  const doubleCancel = await reqJson(`/api/sales/${saleRes.data.sale.id}/cancel`, {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({ reason: 'Duplicado', item_conditions: [] }),
  });
  assert.equal(doubleCancel.status, 409);

  const prodsAfter = await reqJson<{ products: { id: number; sku: string; available_qty_milli: number }[] }>(
    '/api/products',
    { token: adminToken },
  );
  const feijaoAfter = prodsAfter.data.products.find((p) => p.sku === 'MER-002')!;
  const cafeAfter = prodsAfter.data.products.find((p) => p.sku === 'MER-003')!;

  assert.equal(feijaoAfter.available_qty_milli, feijaoBefore.available_qty_milli);
  assert.equal(cafeAfter.available_qty_milli, cafeBefore.available_qty_milli - 1000);
});

test('8. Exclusão de produto sem histórico vs bloqueio de exclusão com histórico', async () => {
  const catRes = await reqJson<{ categories: { id: number }[] }>('/api/categories', { token: adminToken });
  const taxRes = await reqJson<{ rules: { id: number }[] }>('/api/taxes', { token: adminToken });

  const unusedRes = await reqJson<{ product: { id: number; has_history: boolean } }>('/api/products', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({
      sku: 'DEL-OK-01',
      name: 'Produto Sem Histórico',
      description: 'Pode ser excluído',
      category_id: catRes.data.categories[0].id,
      tax_rule_id: taxRes.data.rules[0].id,
      unit_type: 'UN',
      allows_fraction: false,
      has_expiry: false,
      cost_price_cents: 300,
      sale_price_cents: 700,
      min_stock_milli: 1000,
    }),
  });
  assert.equal(unusedRes.status, 201);
  assert.equal(unusedRes.data.product.has_history, false);

  const delOk = await reqJson<{ ok: boolean }>(`/api/products/${unusedRes.data.product.id}`, {
    method: 'DELETE',
    token: adminToken,
  });
  assert.equal(delOk.status, 200);

  // EXP-TEST has a lot -> DELETE MUST fail with 409
  const prodsRes = await reqJson<{ products: { id: number; sku: string; has_history: boolean }[] }>(
    '/api/products',
    { token: adminToken },
  );
  const expProd = prodsRes.data.products.find((p) => p.sku === 'EXP-TEST')!;
  assert.equal(expProd.has_history, true);

  const delBlocked = await reqJson<{ error: string }>(`/api/products/${expProd.id}`, {
    method: 'DELETE',
    token: adminToken,
  });
  assert.equal(delBlocked.status, 409);
});

test('9. Empresa finance_only isolada: bloqueio de PDV interno e venda externa com/sem CMV sem inventar lucro', async () => {
  // Invalid CNPJ MUST fail
  const invalidReg = await reqJson<{ error: string }>('/api/auth/register-company', {
    method: 'POST',
    body: JSON.stringify({
      company_cnpj: '00.000.000/0000-00',
      company_legal_name: 'Invalida Ltda',
      company_trade_name: 'Invalida',
      company_modality: 'finance_only',
      admin_username: 'inv_user',
      admin_full_name: 'Invalido',
      admin_password: 'Password123',
    }),
  });
  assert.equal(invalidReg.status, 400);

  // Valid isolated finance_only company
  const regRes = await reqJson<{
    token: string;
    user: { company_id: number; company_cnpj: string; company_modality: string };
  }>('/api/auth/register-company', {
    method: 'POST',
    body: JSON.stringify({
      company_cnpj: '12.345.678/0001-95',
      company_legal_name: 'Distribuidora Alfa Finanças Ltda',
      company_trade_name: 'Alfa Finanças',
      company_modality: 'finance_only',
      company_tax_regime: 'lucro_presumido',
      admin_username: 'admin_alfa',
      admin_full_name: 'Gestor Alfa',
      admin_password: 'Alfa@Password123',
    }),
  });
  assert.equal(regRes.status, 201);
  assert.equal(regRes.data.user.company_cnpj, '12.345.678/0001-95');
  assert.equal(regRes.data.user.company_modality, 'finance_only');
  financeOnlyToken = regRes.data.token;
  financeOnlyCompanyId = regRes.data.user.company_id;

  const pmRes = await reqJson<{ paymentMethods: { id: number; code: string }[] }>(
    '/api/payment-methods',
    { token: financeOnlyToken },
  );
  const pixPm = pmRes.data.paymentMethods.find((p) => p.code === 'PIX')!;

  // Internal POS MUST be blocked (409) in finance_only
  const posBlocked = await reqJson<{ error: string }>('/api/sales', {
    method: 'POST',
    token: financeOnlyToken,
    body: JSON.stringify({
      idempotency_key: 'fin-only-pos-block',
      payment_method_id: pixPm.id,
      items: [{ product_id: 1, qty_milli: 1000 }],
    }),
  });
  assert.equal(posBlocked.status, 409);

  // External sale WITHOUT CMV -> summary must NOT invent fake profit
  const extNoCmv = await reqJson<{ saleId: number }>('/api/finance/external-sales', {
    method: 'POST',
    token: financeOnlyToken,
    body: JSON.stringify({
      external_ref: 'ERP-EXT-001',
      description: 'Venda PDV Externo sem CMV',
      payment_method_id: pixPm.id,
      gross_cents: 10000,
      discount_cents: 500,
      tax_estimated_cents: 600,
    }),
  });
  assert.equal(extNoCmv.status, 201);

  const sumNoCmv = await reqJson<{
    summary: {
      faturamento_bruto_cents: number;
      faturamento_liquido_cents: number;
      cmv_cents: number | null;
      lucro_bruto_cents: number | null;
      resultado_liquido_estimado_cents: number | null;
      margem_liquida_percent: number | null;
      impostos_estimados_cents: number;
    };
  }>('/api/finance/summary?period=monthly', { token: financeOnlyToken });
  assert.equal(sumNoCmv.data.summary.faturamento_bruto_cents, 10000);
  assert.equal(sumNoCmv.data.summary.faturamento_liquido_cents, 9500);
  assert.equal(sumNoCmv.data.summary.cmv_cents, null);
  assert.equal(sumNoCmv.data.summary.lucro_bruto_cents, null);
  assert.equal(sumNoCmv.data.summary.resultado_liquido_estimado_cents, null);
  assert.equal(sumNoCmv.data.summary.margem_liquida_percent, null);
  assert.equal(sumNoCmv.data.summary.impostos_estimados_cents, 600);

  // Zero stock_movements created for this company
  const stockMoves = getDb()
    .prepare('SELECT COUNT(*) AS c FROM stock_movements WHERE company_id = ?')
    .get(financeOnlyCompanyId) as { c: number };
  assert.equal(stockMoves.c, 0);

  // External sale WITH CMV -> calculates profit cleanly without touching stock
  const extWithCmv = await reqJson<{ saleId: number }>('/api/finance/external-sales', {
    method: 'POST',
    token: financeOnlyToken,
    body: JSON.stringify({
      external_ref: 'ERP-EXT-002',
      description: 'Venda PDV Externo com CMV',
      payment_method_id: pixPm.id,
      gross_cents: 20000,
      cmv_cents: 11000,
      tax_estimated_cents: 1200,
    }),
  });
  assert.equal(extWithCmv.status, 201);

  const sumWithCmv = await reqJson<{
    summary: {
      faturamento_liquido_cents: number;
      cmv_cents: number | null;
      lucro_bruto_cents: number | null;
      resultado_liquido_estimado_cents: number | null;
    };
  }>('/api/finance/summary?period=monthly', { token: financeOnlyToken });
  assert.equal(sumWithCmv.data.summary.faturamento_liquido_cents, 29500);
  assert.equal(sumWithCmv.data.summary.cmv_cents, 11000);
  assert.equal(sumWithCmv.data.summary.lucro_bruto_cents, 18500);
  assert.equal(sumWithCmv.data.summary.resultado_liquido_estimado_cents, 18500 - 1800);
});

test('10. Importação CSV com pré-visualização, validação e prevenção de duplicidades', async () => {
  const today = todayIsoDate();
  const csvText = [
    'referencia;data;tipo;categoria;forma_pagamento;descricao;valor;desconto;taxa;cmv;imposto',
    `CSV-IMP-01;${today};venda_externa;Vendas Externas;PIX;Venda importada 1;150,00;0,00;0,00;80,00;9,00`,
    `CSV-IMP-02;${today};despesa;Energia;CASH;Conta de luz;45,00;0,00;0,00;;`,
    `CSV-IMP-03;data-invalida;receita;Outras Receitas;PIX;Linha com erro;20,00;0,00;0,00;;`,
  ].join('\n');

  const preview = await reqJson<{
    counts: { total: number; valid: number; duplicate: number; error: number };
  }>('/api/finance/import/preview', {
    method: 'POST',
    token: financeOnlyToken,
    body: JSON.stringify({ csv_text: csvText }),
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.counts.total, 3);
  assert.equal(preview.data.counts.valid, 2);
  assert.equal(preview.data.counts.error, 1);

  const commit1 = await reqJson<{
    counts: { imported: number; duplicate: number; error: number };
  }>('/api/finance/import/commit', {
    method: 'POST',
    token: financeOnlyToken,
    body: JSON.stringify({
      filename: 'lote-teste.csv',
      source_system: 'Bling',
      csv_text: csvText,
    }),
  });
  assert.equal(commit1.status, 201);
  assert.equal(commit1.data.counts.imported, 2);
  assert.equal(commit1.data.counts.error, 1);

  // Re-importing the exact same CSV MUST mark both previously imported lines as duplicates!
  const commit2 = await reqJson<{
    counts: { imported: number; duplicate: number; error: number };
  }>('/api/finance/import/commit', {
    method: 'POST',
    token: financeOnlyToken,
    body: JSON.stringify({
      filename: 'lote-teste-duplicado.csv',
      source_system: 'Bling',
      csv_text: csvText,
    }),
  });
  assert.equal(commit2.status, 201);
  assert.equal(commit2.data.counts.imported, 0);
  assert.equal(commit2.data.counts.duplicate, 2);

  const hist = await reqJson<{ history: { filename: string; imported_rows: number }[] }>(
    '/api/finance/import/history',
    { token: financeOnlyToken },
  );
  assert.equal(hist.status, 200);
  assert.equal(hist.data.history.length, 2);
});

test('11. Integração externa via API Key e isolamento estrito entre empresas (CNPJ)', async () => {
  // Create API integration key inside financeOnlyCompany
  const createdKey = await reqJson<{
    integration: { id: number; company_id: number; status: string };
    plainApiKey: string;
  }>('/api/integrations', {
    method: 'POST',
    token: financeOnlyToken,
    body: JSON.stringify({
      name: 'PDV Loja 01',
      system_name: 'ERP Externo',
      endpoint_url: 'https://erp.exemplo.com/webhook',
    }),
  });
  assert.equal(createdKey.status, 201);
  assert.equal(createdKey.data.integration.company_id, financeOnlyCompanyId);
  assert.ok(createdKey.data.plainApiKey.startsWith('sc_int_'));

  // External system pushes sale via X-API-Key -> lands ONLY in financeOnlyCompany
  const apiSale = await reqJson<{ ok: boolean; companyId: number; saleId: number }>(
    '/api/integrations/external-sales',
    {
      method: 'POST',
      headers: { 'X-API-Key': createdKey.data.plainApiKey },
      body: JSON.stringify({
        external_ref: 'API-SYNC-9001',
        description: 'Pedido E-commerce #9001',
        payment_method_code: 'PIX',
        gross_cents: 12000,
        cmv_cents: 6500,
        tax_estimated_cents: 720,
      }),
    },
  );
  assert.equal(apiSale.status, 201);
  assert.equal(apiSale.data.companyId, financeOnlyCompanyId);

  // Strict multi-company isolation checks:
  // 1) Admin of Company A trying to switch to Company B -> 403
  const switchForbidden = await reqJson('/api/auth/switch-company', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({ company_id: financeOnlyCompanyId }),
  });
  assert.equal(switchForbidden.status, 403);

  // 2) Admin of Company A spoofing x-company-id header -> 403 cross-company block
  const spoofAttempt = await reqJson<{ error: string }>('/api/finance/transactions?period=monthly', {
    token: adminToken,
    companyId: financeOnlyCompanyId,
  });
  assert.equal(spoofAttempt.status, 403);

  // 2b) Admin of Company A normal query sees ONLY Company A transactions, never Company B's API-SYNC-9001
  const txCompanyA = await reqJson<{
    transactions: { external_ref: string | null; company_id: number }[];
  }>('/api/finance/transactions?period=monthly', {
    token: adminToken,
  });
  assert.equal(txCompanyA.status, 200);
  assert.equal(
    txCompanyA.data.transactions.some((t) => t.external_ref === 'API-SYNC-9001'),
    false,
  );
  assert.ok(txCompanyA.data.transactions.every((t) => t.company_id === adminCompanyId));

  // 3) Admin of Company B sees API-SYNC-9001 and zero Company A transactions
  const txCompanyB = await reqJson<{
    transactions: { external_ref: string | null; company_id: number }[];
  }>('/api/finance/transactions?period=monthly', { token: financeOnlyToken });
  assert.equal(txCompanyB.status, 200);
  assert.equal(
    txCompanyB.data.transactions.some((t) => t.external_ref === 'API-SYNC-9001'),
    true,
  );
  assert.ok(txCompanyB.data.transactions.every((t) => t.company_id === financeOnlyCompanyId));
});

test('12. Backup consistente, limpeza de dados fictícios por empresa e persistência após reinicialização', async () => {
  const db = getDb();
  const backup = await createConsistentBackup(db, 'manual', 'admin');
  assert.ok(fs.existsSync(backup.fullPath));
  assert.ok(backup.sizeBytes > 4096);

  const purgeRes = await reqJson('/api/demo/purge', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({ confirm_password: 'Admin@StrongPassword123' }),
  });
  assert.equal(purgeRes.status, 200);

  const prodsAfterPurge = await reqJson<{ products: { sku: string }[] }>('/api/products', {
    token: adminToken,
  });
  assert.equal(prodsAfterPurge.data.products.some((p) => p.sku === 'MER-001'), false);
  assert.equal(prodsAfterPurge.data.products.some((p) => p.sku === 'EXP-TEST'), true);

  // Close server & SQLite connection, reopen on the exact same DB file, and verify persistence
  closeDb();
  await new Promise<void>((resolve) => server.close(() => resolve()));

  const reopenedApp = createApp({ dbPath });
  await new Promise<void>((resolve) => {
    server = reopenedApp.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });

  // Login again after restart and verify Company A + Company B data survived
  const reloginA = await reqJson<{ token: string }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      username: 'admin',
      password: 'Admin@StrongPassword123',
      cnpj: '11.222.333/0001-81',
    }),
  });
  assert.equal(reloginA.status, 200);

  const prodsPersisted = await reqJson<{ products: { sku: string }[] }>('/api/products', {
    token: reloginA.data.token,
  });
  assert.equal(prodsPersisted.data.products.some((p) => p.sku === 'EXP-TEST'), true);

  const reloginB = await reqJson<{ token: string }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      username: 'admin_alfa',
      password: 'Alfa@Password123',
      cnpj: '12.345.678/0001-95',
    }),
  });
  assert.equal(reloginB.status, 200);

  const txPersistedB = await reqJson<{ transactions: { external_ref: string | null }[] }>(
    '/api/finance/transactions?period=monthly',
    { token: reloginB.data.token },
  );
  assert.equal(
    txPersistedB.data.transactions.some((t) => t.external_ref === 'API-SYNC-9001'),
    true,
  );

  adminToken = reloginA.data.token;
  financeOnlyToken = reloginB.data.token;
});

test('13. Importação via XLSX para Produtos/Lotes, Fornecedores, Financeiro e Modelos baixáveis', async () => {
  // 1. Download de modelos XLSX e CSV autenticados
  const tplXlsxRes = await fetch(`${baseUrl}/api/import/template?type=produtos&format=xlsx`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(tplXlsxRes.status, 200);
  const tplXlsxBuf = Buffer.from(await tplXlsxRes.arrayBuffer());
  assert.equal(tplXlsxBuf[0], 0x50); // ZIP / XLSX 'P'
  assert.equal(tplXlsxBuf[1], 0x4b); // ZIP / XLSX 'K'

  const tplCsvRes = await fetch(`${baseUrl}/api/import/template?type=fornecedores&format=csv`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(tplCsvRes.status, 200);
  const tplCsvText = await tplCsvRes.text();
  assert.ok(tplCsvText.includes('"nome";"documento";"telefone"'));

  // 2. Planilha XLSX de Produtos e Lotes (Company A - integrated)
  const expiryFuture = addDaysIsoDate(todayIsoDate(), 45);
  const prodWb = XLSX.utils.book_new();
  const prodWs = XLSX.utils.aoa_to_sheet([
    [
      'sku',
      'codigo_barras',
      'nome',
      'categoria',
      'fornecedor',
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
    ],
    [
      'XLSX-QUEIJO-01',
      '7899990001234',
      'Queijo Minas Artesanal KG',
      'Queijos Especiais',
      'Laticínio Serra Verde',
      'KG',
      'sim',
      'sim',
      32.5,
      49.9,
      2.0,
      'L-QUEIJO-01',
      expiryFuture,
      1.5,
      32.5,
    ],
  ]);
  XLSX.utils.book_append_sheet(prodWb, prodWs, 'Produtos');
  const prodBase64 = (XLSX.write(prodWb, { type: 'buffer', bookType: 'xlsx' }) as Buffer).toString('base64');

  const prodPreview = await reqJson<{
    counts: { total: number; valid: number; duplicate: number; error: number };
    rows: { sku: string; lot_qty_milli: number; status: string }[];
  }>('/api/products/import/preview', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({ filename: 'produtos.xlsx', file_base64: prodBase64 }),
  });
  assert.equal(prodPreview.status, 200);
  assert.equal(prodPreview.data.counts.valid, 1);
  assert.equal(prodPreview.data.rows[0].lot_qty_milli, 1500);

  const prodCommit = await reqJson<{
    counts: { imported: number; duplicate: number; error: number };
  }>('/api/products/import/commit', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({
      filename: 'produtos.xlsx',
      source_system: 'Planilha Excel',
      file_base64: prodBase64,
    }),
  });
  assert.equal(prodCommit.status, 201);
  assert.equal(prodCommit.data.counts.imported, 1);

  const prodsAfter = await reqJson<{
    products: { sku: string; available_qty_milli: number; category_name: string }[];
  }>('/api/products', { token: adminToken });
  const importedProd = prodsAfter.data.products.find((p) => p.sku === 'XLSX-QUEIJO-01');
  assert.ok(importedProd);
  assert.equal(importedProd.available_qty_milli, 1500);
  assert.equal(importedProd.category_name, 'Queijos Especiais');

  // Re-importar o mesmo lote do mesmo SKU deve marcar como duplicado
  const prodRecommit = await reqJson<{
    counts: { imported: number; duplicate: number };
  }>('/api/products/import/commit', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({ filename: 'produtos.xlsx', file_base64: prodBase64 }),
  });
  assert.equal(prodRecommit.status, 201);
  assert.equal(prodRecommit.data.counts.imported, 0);
  assert.equal(prodRecommit.data.counts.duplicate, 1);

  // Empresa finance_only NÃO pode importar produtos (409)
  const prodBlocked = await reqJson<{ error: string }>('/api/products/import/preview', {
    method: 'POST',
    token: financeOnlyToken,
    body: JSON.stringify({ filename: 'produtos.xlsx', file_base64: prodBase64 }),
  });
  assert.equal(prodBlocked.status, 409);

  // 3. Planilha XLSX de Fornecedores
  const supWb = XLSX.utils.book_new();
  const supWs = XLSX.utils.aoa_to_sheet([
    ['nome', 'documento', 'telefone', 'email', 'endereco'],
    ['Distribuidora XLSX Ltda', '60.701.190/0001-04', '(11) 3000-1000', 'compras@xlsx.com.br', 'Rua Teste, 100'],
  ]);
  XLSX.utils.book_append_sheet(supWb, supWs, 'Fornecedores');
  const supBase64 = (XLSX.write(supWb, { type: 'buffer', bookType: 'xlsx' }) as Buffer).toString('base64');

  const supCommit = await reqJson<{ counts: { imported: number; duplicate: number } }>(
    '/api/suppliers/import/commit',
    {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ filename: 'fornecedores.xlsx', file_base64: supBase64 }),
    },
  );
  assert.equal(supCommit.status, 201);
  assert.equal(supCommit.data.counts.imported, 1);

  const supDup = await reqJson<{ counts: { imported: number; duplicate: number } }>(
    '/api/suppliers/import/commit',
    {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ filename: 'fornecedores.xlsx', file_base64: supBase64 }),
    },
  );
  assert.equal(supDup.status, 201);
  assert.equal(supDup.data.counts.imported, 0);
  assert.equal(supDup.data.counts.duplicate, 1);

  // 4. Planilha XLSX Financeira (Company B - finance_only)
  const finWb = XLSX.utils.book_new();
  const finWs = XLSX.utils.aoa_to_sheet([
    ['referencia', 'data', 'tipo', 'descricao', 'categoria', 'forma_pagamento', 'valor', 'desconto', 'taxa', 'cmv', 'imposto'],
    ['XLSX-FIN-01', todayIsoDate(), 'venda_externa', 'Venda Excel B2B', 'Vendas Externas', 'PIX', 320.0, 20.0, 0, 150.0, 12.0],
    ['XLSX-FIN-02', todayIsoDate(), 'despesa', 'Taxa Plataforma Excel', 'Operacional', 'PIX', 35.5, 0, 0, '', ''],
  ]);
  XLSX.utils.book_append_sheet(finWb, finWs, 'Financeiro');
  const finBase64 = (XLSX.write(finWb, { type: 'buffer', bookType: 'xlsx' }) as Buffer).toString('base64');

  const finPreview = await reqJson<{ counts: { total: number; valid: number; duplicate: number; error: number } }>(
    '/api/finance/import/preview',
    {
      method: 'POST',
      token: financeOnlyToken,
      body: JSON.stringify({ filename: 'financeiro.xlsx', file_base64: finBase64 }),
    },
  );
  assert.equal(finPreview.status, 200);
  assert.equal(finPreview.data.counts.valid, 2);

  const finCommit = await reqJson<{ counts: { imported: number; duplicate: number } }>(
    '/api/finance/import/commit',
    {
      method: 'POST',
      token: financeOnlyToken,
      body: JSON.stringify({
        filename: 'financeiro.xlsx',
        source_system: 'Excel Financeiro',
        file_base64: finBase64,
      }),
    },
  );
  assert.equal(finCommit.status, 201);
  assert.equal(finCommit.data.counts.imported, 2);

  const finDup = await reqJson<{ counts: { imported: number; duplicate: number } }>(
    '/api/finance/import/commit',
    {
      method: 'POST',
      token: financeOnlyToken,
      body: JSON.stringify({ filename: 'financeiro.xlsx', file_base64: finBase64 }),
    },
  );
  assert.equal(finDup.status, 201);
  assert.equal(finDup.data.counts.imported, 0);
  assert.equal(finDup.data.counts.duplicate, 2);
});
