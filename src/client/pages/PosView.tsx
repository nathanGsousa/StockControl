import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Banknote,
  Barcode,
  CheckCircle2,
  CreditCard,
  History,
  Minus,
  Plus,
  Printer,
  RotateCcw,
  Search,
  ShoppingCart,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import { apiRequest } from '../api.ts';
import {
  formatCurrency,
  formatDateBR,
  formatDateTimeBR,
  formatPercentFromBps,
  formatQty,
  parseMoneyInputToCents,
  parseQtyInputToMilli,
} from '../../shared/formatters.ts';
import { hasPermission, PERMISSIONS } from '../../shared/permissions.ts';
import type {
  CashSession,
  PaymentMethod,
  Product,
  ReturnCondition,
  Sale,
  CompanySettings,
  UserPublic,
} from '../../shared/types.ts';

interface CartItem {
  product: Product;
  qtyMilli: number;
  qtyDraft: string;
}

export function PosView({
  user,
  settings,
  onToast,
}: {
  user: UserPublic;
  settings: CompanySettings;
  onToast: (type: 'success' | 'warning' | 'error', msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<'pdv' | 'cash' | 'history'>('pdv');
  const [products, setProducts] = useState<Product[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);
  const [activeSession, setActiveSession] = useState<CashSession | null>(null);
  const [sessions, setSessions] = useState<CashSession[]>([]);
  const [sales, setSales] = useState<Sale[]>([]);
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [selectedPmId, setSelectedPmId] = useState<number>(0);
  const [discountInput, setDiscountInput] = useState('');
  const [cashReceivedInput, setCashReceivedInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Cash register modals/forms
  const [openingInput, setOpeningInput] = useState('200,00');
  const [closingInput, setClosingInput] = useState('');
  const [closingNotes, setClosingNotes] = useState('');
  const [moveType, setMoveType] = useState<'suprimento' | 'sangria'>('suprimento');
  const [moveAmountInput, setMoveAmountInput] = useState('');
  const [moveNotes, setMoveNotes] = useState('');

  // Receipt & Cancel modals
  const [receiptSale, setReceiptSale] = useState<Sale | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Sale | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [returnConditions, setReturnConditions] = useState<Record<number, ReturnCondition>>({});

  const canCancelSales = hasPermission(user.permissions, PERMISSIONS.SALES_CANCEL);
  const hasUnlimitedDiscount = hasPermission(user.permissions, PERMISSIONS.SALES_DISCOUNT_UNLIMITED);

  const loadAll = useCallback(async () => {
    try {
      const [prodRes, pmRes, activeRes, sessionsRes, salesRes] = await Promise.all([
        apiRequest<{ products: Product[] }>('/api/products?includeLots=true'),
        apiRequest<{ paymentMethods: PaymentMethod[] }>('/api/payment-methods'),
        apiRequest<{ session: CashSession | null }>('/api/cash-sessions/active'),
        apiRequest<{ sessions: CashSession[] }>('/api/cash-sessions'),
        apiRequest<{ sales: Sale[] }>('/api/sales'),
      ]);
      setProducts(prodRes.products);
      const activePms = pmRes.paymentMethods.filter((p) => p.active);
      setPaymentMethods(activePms);
      setSelectedPmId((prev) => prev || activePms[0]?.id || 0);
      setActiveSession(activeRes.session);
      setSessions(sessionsRes.sessions);
      setSales(salesRes.sales);
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  }, [onToast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.barcode && p.barcode.toLowerCase().includes(q)),
    );
  }, [products, search]);

  const addToCart = (product: Product) => {
    if (product.available_qty_milli <= 0) {
      onToast(
        'error',
        product.expired_qty_milli > 0
          ? `"${product.name}" possui apenas lotes vencidos e está bloqueado para venda.`
          : `"${product.name}" não possui estoque disponível.`,
      );
      return;
    }

    setCart((prev) => {
      const existing = prev.find((i) => i.product.id === product.id);
      const step = product.allows_fraction ? 500 : 1000;
      if (existing) {
        const nextQty = existing.qtyMilli + step;
        if (nextQty > product.available_qty_milli) {
          onToast('warning', `Estoque disponível máximo atingido para "${product.name}".`);
          return prev;
        }
        return prev.map((i) =>
          i.product.id === product.id
            ? { ...i, qtyMilli: nextQty, qtyDraft: String(nextQty / 1000).replace('.', ',') }
            : i,
        );
      }
      const initialQty = Math.min(1000, product.available_qty_milli);
      return [
        ...prev,
        {
          product,
          qtyMilli: initialQty,
          qtyDraft: String(initialQty / 1000).replace('.', ','),
        },
      ];
    });
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && search.trim()) {
      e.preventDefault();
      const exact = products.find(
        (p) => p.barcode === search.trim() || p.sku.toLowerCase() === search.trim().toLowerCase(),
      );
      if (exact) {
        addToCart(exact);
        setSearch('');
      } else if (filteredProducts.length === 1) {
        addToCart(filteredProducts[0]);
        setSearch('');
      }
    }
  };

  const updateCartQty = (productId: number, rawValue: string) => {
    setCart((prev) =>
      prev.map((item) => {
        if (item.product.id !== productId) return item;
        const parsed = parseQtyInputToMilli(rawValue, item.product.allows_fraction);
        if (parsed <= 0) return { ...item, qtyDraft: rawValue };
        const clamped = Math.min(parsed, item.product.available_qty_milli);
        return { ...item, qtyMilli: clamped, qtyDraft: rawValue };
      }),
    );
  };

  const stepCartQty = (productId: number, deltaSign: 1 | -1) => {
    setCart((prev) =>
      prev
        .map((item) => {
          if (item.product.id !== productId) return item;
          const step = item.product.allows_fraction ? 250 : 1000;
          const next = item.qtyMilli + deltaSign * step;
          if (next <= 0) return null;
          if (next > item.product.available_qty_milli) {
            onToast('warning', `Quantidade limitada ao estoque disponível.`);
            return item;
          }
          return {
            ...item,
            qtyMilli: next,
            qtyDraft: String(next / 1000).replace('.', ','),
          };
        })
        .filter(Boolean) as CartItem[],
    );
  };

  const grossCents = cart.reduce(
    (sum, it) => sum + Math.round((it.qtyMilli * it.product.sale_price_cents) / 1000),
    0,
  );
  const discountCents = Math.max(0, parseMoneyInputToCents(discountInput));
  const netCents = Math.max(0, grossCents - discountCents);
  const selectedPm = paymentMethods.find((p) => p.id === selectedPmId);
  const cashReceivedCents = selectedPm?.is_physical_cash
    ? parseMoneyInputToCents(cashReceivedInput || formatCurrency(netCents))
    : null;
  const changeCents =
    selectedPm?.is_physical_cash && cashReceivedCents !== null
      ? Math.max(0, cashReceivedCents - netCents)
      : 0;

  const handleCheckout = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeSession) {
      onToast('warning', 'Abra o seu caixa antes de finalizar a venda.');
      setSubTab('cash');
      return;
    }
    if (cart.length === 0) {
      onToast('warning', 'Adicione itens ao carrinho para finalizar.');
      return;
    }

    setSubmitting(true);
    try {
      const idempotencyKey =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `sale-${Date.now()}-${Math.random().toString(36).slice(2)}`;

      const res = await apiRequest<{ sale: Sale }>('/api/sales', {
        method: 'POST',
        body: JSON.stringify({
          idempotency_key: idempotencyKey,
          payment_method_id: selectedPmId,
          items: cart.map((c) => ({
            product_id: c.product.id,
            qty_milli: c.qtyMilli,
          })),
          global_discount_cents: discountCents,
          cash_received_cents: cashReceivedCents,
        }),
      });

      setCart([]);
      setDiscountInput('');
      setCashReceivedInput('');
      setReceiptSale(res.sale);
      onToast('success', `Venda #${res.sale.id} registrada com sucesso!`);
      await loadAll();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenCash = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const cents = parseMoneyInputToCents(openingInput);
      await apiRequest('/api/cash-sessions/open', {
        method: 'POST',
        body: JSON.stringify({ opening_balance_cents: cents }),
      });
      onToast('success', 'Sessão de caixa aberta com sucesso.');
      await loadAll();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleCashMove = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeSession) return;
    try {
      const cents = parseMoneyInputToCents(moveAmountInput);
      await apiRequest(`/api/cash-sessions/${activeSession.id}/movements`, {
        method: 'POST',
        body: JSON.stringify({
          movement_type: moveType,
          amount_cents: cents,
          notes: moveNotes,
        }),
      });
      setMoveAmountInput('');
      setMoveNotes('');
      onToast('success', `${moveType === 'suprimento' ? 'Suprimento' : 'Sangria'} registrado na gaveta.`);
      await loadAll();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleCloseCash = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeSession) return;
    try {
      const countedCents = parseMoneyInputToCents(closingInput);
      await apiRequest(`/api/cash-sessions/${activeSession.id}/close`, {
        method: 'POST',
        body: JSON.stringify({
          counted_cash_cents: countedCents,
          notes: closingNotes,
        }),
      });
      setClosingInput('');
      setClosingNotes('');
      onToast('success', 'Fechamento de caixa físico concluído.');
      await loadAll();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const openCancelModal = (sale: Sale) => {
    const initialConditions: Record<number, ReturnCondition> = {};
    for (const it of sale.items || []) {
      initialConditions[it.id] = 'integra';
    }
    setReturnConditions(initialConditions);
    setCancelReason('');
    setCancelTarget(sale);
  };

  const handleConfirmCancel = async (e: FormEvent) => {
    e.preventDefault();
    if (!cancelTarget) return;
    try {
      await apiRequest(`/api/sales/${cancelTarget.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({
          reason: cancelReason,
          item_conditions: (cancelTarget.items || []).map((it) => ({
            sale_item_id: it.id,
            return_condition: returnConditions[it.id] || 'integra',
          })),
        }),
      });
      setCancelTarget(null);
      onToast('success', `Venda #${cancelTarget.id} cancelada com estorno registrado.`);
      await loadAll();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  return (
    <div className="space-y-5">
      {/* Sub-navigation & Active Cash Status Bar */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 bg-white border border-slate-200 rounded-xl p-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setSubTab('pdv')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
              subTab === 'pdv' ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ShoppingCart className="w-3.5 h-3.5" />
            Ponto de Venda (PDV)
          </button>
          <button
            type="button"
            onClick={() => setSubTab('cash')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
              subTab === 'cash' ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Wallet className="w-3.5 h-3.5" />
            Caixa Físico e Turnos
          </button>
          <button
            type="button"
            onClick={() => setSubTab('history')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
              subTab === 'history' ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            Histórico de Vendas
          </button>
        </div>

        <div className="flex items-center gap-3 text-xs">
          {activeSession ? (
            <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
              <CheckCircle2 className="w-4 h-4" />
              Caixa #{activeSession.id} aberto · Em gaveta:{' '}
              <strong className="font-mono tabular-nums">
                {formatCurrency(activeSession.expected_cash_cents)}
              </strong>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setSubTab('cash')}
              className="inline-flex items-center gap-1.5 text-amber-700 font-medium hover:underline"
            >
              <AlertCircle className="w-4 h-4" />
              Caixa fechado · Clique para abrir turno
            </button>
          )}
        </div>
      </div>

      {/* PDV TAB */}
      {subTab === 'pdv' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Catalog Search */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder="Pesquisar produto por nome, SKU ou bipar código de barras (Enter)..."
                className="w-full pl-9 pr-10 py-2.5 rounded-lg border border-slate-300 text-sm focus:border-blue-600 focus:outline-none"
              />
              <Barcode className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[540px] overflow-y-auto pr-1">
              {filteredProducts.map((p) => {
                const blocked = p.available_qty_milli <= 0;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => addToCart(p)}
                    className={`text-left p-3.5 rounded-xl border transition-colors ${
                      blocked
                        ? 'border-red-200 bg-red-50/40 hover:bg-red-50'
                        : 'border-slate-200 bg-white hover:border-blue-400 hover:bg-blue-50/30'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-semibold text-sm text-slate-900 leading-snug">{p.name}</p>
                      <span className="font-mono tabular-nums font-bold text-sm text-blue-700 shrink-0">
                        {formatCurrency(p.sale_price_cents)}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="font-mono">{p.barcode || p.sku}</span>
                      <span>·</span>
                      <span
                        className={`font-mono tabular-nums font-medium ${
                          blocked
                            ? 'text-red-600'
                            : p.available_qty_milli <= p.min_stock_milli
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                        }`}
                      >
                        {blocked
                          ? p.expired_qty_milli > 0
                            ? 'Vencido (bloqueado)'
                            : 'Sem estoque'
                          : `Disp: ${formatQty(p.available_qty_milli, p.unit_type)}`}
                      </span>
                      {p.nearest_expiry && (
                        <>
                          <span>·</span>
                          <span className="font-mono tabular-nums">
                            Val: {formatDateBR(p.nearest_expiry)}
                          </span>
                        </>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right: Cart & Checkout */}
          <form
            onSubmit={handleCheckout}
            className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h3 className="text-base font-semibold text-slate-900">Carrinho de Compra</h3>
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCart([])}
                  className="text-xs text-red-600 hover:underline"
                >
                  Limpar
                </button>
              )}
            </div>

            {cart.length === 0 ? (
              <p className="text-sm text-slate-500 py-8 text-center">
                Selecione mercadorias ao lado ou leia o código de barras para iniciar a venda.
              </p>
            ) : (
              <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
                {cart.map((item) => {
                  const lineTotal = Math.round(
                    (item.qtyMilli * item.product.sale_price_cents) / 1000,
                  );
                  return (
                    <div
                      key={item.product.id}
                      className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-100"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-slate-900 truncate">
                          {item.product.name}
                        </p>
                        <p className="text-xs text-slate-500 font-mono tabular-nums">
                          {formatCurrency(item.product.sale_price_cents)} / {item.product.unit_type}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => stepCartQty(item.product.id, -1)}
                          className="w-7 h-7 rounded-md border border-slate-200 flex items-center justify-center hover:bg-slate-50"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <input
                          type="text"
                          value={item.qtyDraft}
                          onChange={(e) => updateCartQty(item.product.id, e.target.value)}
                          className="w-16 text-center rounded-md border border-slate-300 py-1 text-xs font-mono tabular-nums"
                          aria-label={`Quantidade de ${item.product.name}`}
                        />
                        <button
                          type="button"
                          onClick={() => stepCartQty(item.product.id, 1)}
                          className="w-7 h-7 rounded-md border border-slate-200 flex items-center justify-center hover:bg-slate-50"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="w-20 text-right font-mono tabular-nums text-sm font-semibold text-slate-900 shrink-0">
                        {formatCurrency(lineTotal)}
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          setCart((prev) => prev.filter((c) => c.product.id !== item.product.id))
                        }
                        className="text-slate-400 hover:text-red-600 p-1"
                        aria-label="Remover item"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="pt-2 border-t border-slate-200 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Desconto (R$){' '}
                    {!hasUnlimitedDiscount && (
                      <span className="text-slate-400">
                        (máx. {formatPercentFromBps(settings.operator_max_discount_bps)})
                      </span>
                    )}
                  </label>
                  <input
                    type="text"
                    value={discountInput}
                    onChange={(e) => setDiscountInput(e.target.value)}
                    placeholder="0,00"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Forma de Pagamento
                  </label>
                  <select
                    value={selectedPmId}
                    onChange={(e) => setSelectedPmId(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                  >
                    {paymentMethods.map((pm) => (
                      <option key={pm.id} value={pm.id}>
                        {pm.name}
                        {pm.settlement_days > 0 ? ` (D+${pm.settlement_days})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {selectedPm?.is_physical_cash && (
                <div className="grid grid-cols-2 gap-3 bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Valor Recebido (R$)
                    </label>
                    <input
                      type="text"
                      value={cashReceivedInput}
                      onChange={(e) => setCashReceivedInput(e.target.value)}
                      placeholder={formatCurrency(netCents).replace('R$', '').trim()}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono tabular-nums"
                    />
                  </div>
                  <div className="flex flex-col justify-center items-end">
                    <span className="text-xs text-slate-500">Troco calculado</span>
                    <span className="text-lg font-bold font-mono tabular-nums text-emerald-700">
                      {formatCurrency(changeCents)}
                    </span>
                  </div>
                </div>
              )}

              <div className="space-y-1 text-sm pt-1">
                <div className="flex justify-between text-slate-600">
                  <span>Subtotal bruto</span>
                  <span className="font-mono tabular-nums">{formatCurrency(grossCents)}</span>
                </div>
                {discountCents > 0 && (
                  <div className="flex justify-between text-amber-700">
                    <span>Desconto comercial</span>
                    <span className="font-mono tabular-nums">-{formatCurrency(discountCents)}</span>
                  </div>
                )}
                <div className="flex justify-between text-lg font-bold text-slate-900 pt-1 border-t border-slate-200">
                  <span>Total a Pagar</span>
                  <span className="font-mono tabular-nums text-blue-700">
                    {formatCurrency(netCents)}
                  </span>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || cart.length === 0}
                className="w-full py-3 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-sm font-semibold transition-colors"
              >
                {submitting ? 'Processando venda...' : 'Confirmar Venda e Emitir Comprovante'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* CASH REGISTER TAB */}
      {subTab === 'cash' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
            {!activeSession ? (
              <form onSubmit={handleOpenCash} className="space-y-4">
                <h3 className="text-base font-semibold text-slate-900">Abertura de Caixa</h3>
                <p className="text-xs text-slate-600">
                  Informe o fundo de troco inicial em dinheiro na gaveta para iniciar as vendas.
                </p>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Saldo Inicial em Espécie (R$)
                  </label>
                  <input
                    type="text"
                    required
                    value={openingInput}
                    onChange={(e) => setOpeningInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full py-2.5 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold"
                >
                  Abrir Caixa Agora
                </button>
              </form>
            ) : (
              <div className="space-y-5">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    Caixa #{activeSession.id} — Conferência em Espécie
                  </h3>
                  <p className="text-xs text-slate-500">
                    Aberto em {formatDateTimeBR(activeSession.opened_at)} por {activeSession.full_name}
                  </p>
                </div>

                {/* Physical Drawer Only */}
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-600">Abertura em espécie</span>
                    <span className="font-mono tabular-nums font-medium">
                      {formatCurrency(activeSession.opening_balance_cents)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">+ Vendas em Dinheiro</span>
                    <span className="font-mono tabular-nums text-emerald-700 font-medium">
                      {formatCurrency(activeSession.cash_sales_cents)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">+ Suprimentos (reforço interno)</span>
                    <span className="font-mono tabular-nums">
                      {formatCurrency(activeSession.suprimentos_cents)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">- Sangrias (retirada interna)</span>
                    <span className="font-mono tabular-nums text-amber-700">
                      -{formatCurrency(activeSession.sangrias_cents)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">- Estornos em Dinheiro</span>
                    <span className="font-mono tabular-nums text-red-600">
                      -{formatCurrency(activeSession.cash_refunds_cents)}
                    </span>
                  </div>
                  <div className="flex justify-between pt-2 border-t border-slate-300 text-sm font-bold text-slate-900">
                    <span>Esperado na Gaveta (Espécie)</span>
                    <span className="font-mono tabular-nums text-blue-700">
                      {formatCurrency(activeSession.expected_cash_cents)}
                    </span>
                  </div>
                </div>

                {/* Pix & Cards presented separately */}
                <div className="border border-slate-200 rounded-lg p-3.5 space-y-1.5 text-xs">
                  <p className="font-semibold text-slate-800 flex items-center gap-1.5">
                    <CreditCard className="w-3.5 h-3.5 text-blue-700" />
                    Recebimentos Eletrônicos do Turno (Separados da Gaveta)
                  </p>
                  <div className="flex justify-between text-slate-600">
                    <span>Pix</span>
                    <span className="font-mono tabular-nums">
                      {formatCurrency(activeSession.pix_sales_cents)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>Cartão de Débito</span>
                    <span className="font-mono tabular-nums">
                      {formatCurrency(activeSession.debit_sales_cents)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>Cartão de Crédito</span>
                    <span className="font-mono tabular-nums">
                      {formatCurrency(activeSession.credit_sales_cents)}
                    </span>
                  </div>
                </div>

                {/* Suprimento / Sangria */}
                <form onSubmit={handleCashMove} className="pt-3 border-t border-slate-200 space-y-2.5">
                  <p className="text-xs font-semibold text-slate-900">
                    Movimentação Interna da Gaveta (não afeta despesas)
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={moveType}
                      onChange={(e) => setMoveType(e.target.value as 'suprimento' | 'sangria')}
                      className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                    >
                      <option value="suprimento">Suprimento (+)</option>
                      <option value="sangria">Sangria (-)</option>
                    </select>
                    <input
                      type="text"
                      required
                      value={moveAmountInput}
                      onChange={(e) => setMoveAmountInput(e.target.value)}
                      placeholder="Valor R$"
                      className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                    />
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={moveNotes}
                      onChange={(e) => setMoveNotes(e.target.value)}
                      placeholder="Observação (ex.: troco ou depósito cofre)"
                      className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                    />
                    <button
                      type="submit"
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-medium whitespace-nowrap"
                    >
                      Registrar
                    </button>
                  </div>
                </form>

                {/* Close Cash */}
                <form onSubmit={handleCloseCash} className="pt-3 border-t border-slate-200 space-y-3">
                  <p className="text-xs font-semibold text-slate-900">Fechamento do Caixa Físico</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      required
                      value={closingInput}
                      onChange={(e) => setClosingInput(e.target.value)}
                      placeholder="Dinheiro contado (R$)"
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                    />
                    <input
                      type="text"
                      value={closingNotes}
                      onChange={(e) => setClosingNotes(e.target.value)}
                      placeholder="Observações do fechamento"
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <button
                    type="submit"
                    className="w-full py-2.5 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold"
                  >
                    Conferir e Fechar Caixa
                  </button>
                </form>
              </div>
            )}
          </div>

          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5">
            <h3 className="text-base font-semibold text-slate-900 mb-4">
              Histórico de Sessões de Caixa
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="text-left py-2 font-medium">Caixa</th>
                    <th className="text-left py-2 font-medium">Operador</th>
                    <th className="text-left py-2 font-medium">Abertura</th>
                    <th className="text-right py-2 font-medium">Espécie Esp.</th>
                    <th className="text-right py-2 font-medium">Contado</th>
                    <th className="text-right py-2 font-medium">Pix / Cartões</th>
                    <th className="text-right py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sessions.map((cs) => (
                    <tr key={cs.id} className="hover:bg-slate-50">
                      <td className="py-2.5 font-mono">#{cs.id}</td>
                      <td className="py-2.5 text-slate-800">{cs.full_name}</td>
                      <td className="py-2.5 font-mono tabular-nums text-slate-600">
                        {formatDateTimeBR(cs.opened_at)}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums">
                        {formatCurrency(cs.expected_cash_cents)}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums">
                        {cs.counted_cash_cents !== null
                          ? formatCurrency(cs.counted_cash_cents)
                          : '—'}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-slate-600">
                        {formatCurrency(
                          cs.pix_sales_cents + cs.debit_sales_cents + cs.credit_sales_cents,
                        )}
                      </td>
                      <td className="py-2.5 text-right">
                        <span
                          className={`font-medium ${
                            cs.status === 'aberto' ? 'text-emerald-700' : 'text-slate-600'
                          }`}
                        >
                          {cs.status === 'aberto' ? 'Aberto' : 'Fechado'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* HISTORY TAB */}
      {subTab === 'history' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="text-base font-semibold text-slate-900 mb-4">Histórico de Vendas</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500">
                  <th className="text-left py-2 font-medium">Venda</th>
                  <th className="text-left py-2 font-medium">Data/Hora</th>
                  <th className="text-left py-2 font-medium">Operador</th>
                  <th className="text-left py-2 font-medium">Pagamento</th>
                  <th className="text-right py-2 font-medium">Bruto</th>
                  <th className="text-right py-2 font-medium">Líquido</th>
                  <th className="text-left py-2 pl-3 font-medium">Status</th>
                  <th className="text-right py-2 font-medium">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sales.map((sale) => (
                  <tr key={sale.id} className="hover:bg-slate-50">
                    <td className="py-2.5 font-mono font-medium">#{sale.id}</td>
                    <td className="py-2.5 font-mono tabular-nums text-xs text-slate-600">
                      {formatDateTimeBR(sale.created_at)}
                    </td>
                    <td className="py-2.5 text-slate-700">{sale.operator_name}</td>
                    <td className="py-2.5 text-slate-700">{sale.payment_method_name}</td>
                    <td className="py-2.5 text-right font-mono tabular-nums text-slate-600">
                      {formatCurrency(sale.gross_cents)}
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                      {formatCurrency(sale.net_cents)}
                    </td>
                    <td className="py-2.5 pl-3 text-xs">
                      {sale.status === 'concluida' ? (
                        <span className="text-emerald-700 font-medium">Concluída</span>
                      ) : (
                        <span className="text-red-600 font-medium">
                          Cancelada ({formatDateBR(sale.cancelled_at)})
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 text-right space-x-2 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setReceiptSale(sale)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        Comprovante
                      </button>
                      {canCancelSales && sale.status === 'concluida' && (
                        <button
                          type="button"
                          onClick={() => openCancelModal(sale)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-red-600 hover:underline"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Estornar
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* NON-FISCAL RECEIPT MODAL */}
      {receiptSale && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-5 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h4 className="font-semibold text-slate-900">Comprovante Não Fiscal</h4>
              <button
                type="button"
                onClick={() => setReceiptSale(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div id="printable-receipt" className="font-mono text-xs text-slate-900 space-y-3">
              <div className="text-center border-b border-dashed border-slate-300 pb-2">
                <p className="font-bold text-sm">{settings.company.trade_name}</p>
                <p>CNPJ: {settings.company.cnpj_formatted}</p>
                <p>{settings.company.address}</p>
                <p className="mt-1 font-semibold">DOCUMENTO NÃO FISCAL · VENDA #{receiptSale.id}</p>
                <p>{formatDateTimeBR(receiptSale.created_at)}</p>
              </div>

              <div className="space-y-1.5 border-b border-dashed border-slate-300 pb-2">
                {(receiptSale.items || []).map((it) => (
                  <div key={it.id} className="flex justify-between gap-2">
                    <span className="truncate">
                      {it.product_name} ({formatQty(it.qty_milli, it.unit_type)} ×{' '}
                      {formatCurrency(it.unit_price_cents)})
                    </span>
                    <span className="shrink-0 tabular-nums">{formatCurrency(it.net_cents)}</span>
                  </div>
                ))}
              </div>

              <div className="space-y-1">
                <div className="flex justify-between">
                  <span>Subtotal Bruto</span>
                  <span>{formatCurrency(receiptSale.gross_cents)}</span>
                </div>
                {receiptSale.discount_cents > 0 && (
                  <div className="flex justify-between">
                    <span>Desconto</span>
                    <span>-{formatCurrency(receiptSale.discount_cents)}</span>
                  </div>
                )}
                <div className="flex justify-between font-bold text-sm pt-1 border-t border-slate-200">
                  <span>TOTAL PAGO ({receiptSale.payment_method_name})</span>
                  <span>{formatCurrency(receiptSale.net_cents)}</span>
                </div>
                {receiptSale.cash_received_cents !== null && (
                  <>
                    <div className="flex justify-between">
                      <span>Valor Recebido</span>
                      <span>{formatCurrency(receiptSale.cash_received_cents)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Troco</span>
                      <span>{formatCurrency(receiptSale.change_cents)}</span>
                    </div>
                  </>
                )}
              </div>

              <p className="text-center text-[11px] text-slate-500 pt-2 border-t border-dashed border-slate-300">
                Operador: {receiptSale.operator_name} · StockControl
              </p>
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="flex-1 inline-flex items-center justify-center gap-2 py-2 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium"
              >
                <Printer className="w-4 h-4" />
                Imprimir
              </button>
              <button
                type="button"
                onClick={() => setReceiptSale(null)}
                className="py-2 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CANCEL SALE & RETURN CONDITION MODAL */}
      {cancelTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmCancel}
            className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h4 className="font-semibold text-slate-900">
                Cancelar Venda #{cancelTarget.id} e Avaliar Devolução
              </h4>
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-slate-600">
              O estorno financeiro será contabilizado na data efetiva do cancelamento. Avalie cada
              item devolvido antes de decidir se retorna ao estoque disponível:
            </p>

            <div className="space-y-2.5">
              {(cancelTarget.items || []).map((it) => (
                <div
                  key={it.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border border-slate-200 rounded-lg p-3"
                >
                  <div>
                    <p className="text-sm font-medium text-slate-900">{it.product_name}</p>
                    <p className="text-xs text-slate-500 font-mono tabular-nums">
                      Lote {it.lot_code} · {formatQty(it.qty_milli, it.unit_type)}
                    </p>
                  </div>
                  <select
                    value={returnConditions[it.id] || 'integra'}
                    onChange={(e) =>
                      setReturnConditions((prev) => ({
                        ...prev,
                        [it.id]: e.target.value as ReturnCondition,
                      }))
                    }
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                  >
                    <option value="integra">Íntegra (retornar ao estoque)</option>
                    <option value="avariada">Avariada (descartar / registrar perda)</option>
                    <option value="vencida">Vencida (bloquear / registrar perda)</option>
                  </select>
                </div>
              ))}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Motivo do Cancelamento
              </label>
              <input
                type="text"
                required
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Ex.: Desistência do cliente no balcão"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                className="py-2 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700"
              >
                Voltar
              </button>
              <button
                type="submit"
                className="py-2 px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-semibold"
              >
                Confirmar Estorno Único
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
