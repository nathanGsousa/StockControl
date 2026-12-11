import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Boxes,
  FileSpreadsheet,
  History,
  Layers,
  PackagePlus,
  Pencil,
  Plus,
  Power,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest } from '../api.ts';
import { SpreadsheetImportModal } from '../components/SpreadsheetImportModal.tsx';
import {
  formatCurrency,
  formatDateBR,
  formatDateTimeBR,
  formatQty,
  parseMoneyInputToCents,
  parseQtyInputToMilli,
} from '../../shared/formatters.ts';
import { hasPermission, PERMISSIONS } from '../../shared/permissions.ts';
import type {
  Category,
  Product,
  ProductLot,
  StockMovement,
  Supplier,
  TaxRule,
  UnitType,
  UserPublic,
} from '../../shared/types.ts';

export function InventoryView({
  user,
  onToast,
}: {
  user: UserPublic;
  onToast: (type: 'success' | 'warning' | 'error', msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<'catalog' | 'movements'>('catalog');
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [taxRules, setTaxRules] = useState<TaxRule[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);

  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState<number>(0);
  const [statusFilter, setStatusFilter] = useState<'active' | 'low' | 'expiry' | 'all'>('active');
  const [sortBy, setSortBy] = useState<'name' | 'stock' | 'price'>('name');
  const [sortAsc, setSortAsc] = useState(true);

  // Modals
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [lotTargetProduct, setLotTargetProduct] = useState<Product | null>(null);
  const [lossTarget, setLossTarget] = useState<{ product: Product; lot: ProductLot } | null>(null);

  // Product Form State
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [categoryId, setCategoryId] = useState<number>(0);
  const [supplierId, setSupplierId] = useState<number>(0);
  const [taxRuleId, setTaxRuleId] = useState<number>(0);
  const [unitType, setUnitType] = useState<UnitType>('UN');
  const [allowsFraction, setAllowsFraction] = useState(false);
  const [hasExpiry, setHasExpiry] = useState(true);
  const [costPriceInput, setCostPriceInput] = useState('');
  const [salePriceInput, setSalePriceInput] = useState('');
  const [minStockInput, setMinStockInput] = useState('10');

  // Lot Form State
  const [lotCode, setLotCode] = useState('');
  const [lotExpiry, setLotExpiry] = useState('');
  const [lotQtyInput, setLotQtyInput] = useState('');
  const [lotCostInput, setLotCostInput] = useState('');

  // Loss Form State
  const [lossType, setLossType] = useState<'perda' | 'avaria' | 'vencido'>('avaria');
  const [lossQtyInput, setLossQtyInput] = useState('');
  const [lossReason, setLossReason] = useState('');

  // Quick category
  const [newCategoryName, setNewCategoryName] = useState('');

  const canEditProducts = hasPermission(user.permissions, PERMISSIONS.PRODUCTS_WRITE);
  const canDeleteProducts = hasPermission(user.permissions, PERMISSIONS.PRODUCTS_DELETE);
  const canEntryLots = hasPermission(user.permissions, PERMISSIONS.LOTS_ENTRY);
  const canRegisterLoss = hasPermission(user.permissions, PERMISSIONS.LOTS_ADJUST_LOSS);

  const loadData = useCallback(async () => {
    try {
      const [prodRes, catRes, supRes, taxRes, movRes] = await Promise.all([
        apiRequest<{ products: Product[] }>('/api/products?includeInactive=true&includeLots=true'),
        apiRequest<{ categories: Category[] }>('/api/categories'),
        apiRequest<{ suppliers: Supplier[] }>('/api/suppliers'),
        apiRequest<{ rules: TaxRule[] }>('/api/taxes'),
        apiRequest<{ movements: StockMovement[] }>('/api/stock-movements'),
      ]);
      setProducts(prodRes.products);
      setCategories(catRes.categories);
      setSuppliers(supRes.suppliers.filter((s) => s.active));
      setTaxRules(taxRes.rules.filter((r) => r.active));
      setMovements(movRes.movements);
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  }, [onToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products
      .filter((p) => {
        if (statusFilter === 'active' && !p.active) return false;
        if (statusFilter === 'low' && (!p.active || p.available_qty_milli > p.min_stock_milli)) {
          return false;
        }
        if (
          statusFilter === 'expiry' &&
          !(p.lots || []).some((l) => l.is_expired || l.is_near_expiry)
        ) {
          return false;
        }
        if (catFilter && p.category_id !== catFilter) return false;
        if (
          q &&
          !p.name.toLowerCase().includes(q) &&
          !p.sku.toLowerCase().includes(q) &&
          !(p.barcode && p.barcode.toLowerCase().includes(q))
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const dir = sortAsc ? 1 : -1;
        if (sortBy === 'stock') return (a.available_qty_milli - b.available_qty_milli) * dir;
        if (sortBy === 'price') return (a.sale_price_cents - b.sale_price_cents) * dir;
        return a.name.localeCompare(b.name, 'pt-BR') * dir;
      });
  }, [products, search, catFilter, statusFilter, sortBy, sortAsc]);

  const openNewProductModal = () => {
    setEditingProduct(null);
    setSku(`PRD-${String(products.length + 1).padStart(3, '0')}`);
    setBarcode('');
    setName('');
    setDescription('');
    setCategoryId(categories[0]?.id || 0);
    setSupplierId(suppliers[0]?.id || 0);
    setTaxRuleId(taxRules[0]?.id || 0);
    setUnitType('UN');
    setAllowsFraction(false);
    setHasExpiry(true);
    setCostPriceInput('');
    setSalePriceInput('');
    setMinStockInput('10');
    setProductModalOpen(true);
  };

  const openEditProductModal = (p: Product) => {
    setEditingProduct(p);
    setSku(p.sku);
    setBarcode(p.barcode || '');
    setName(p.name);
    setDescription(p.description || '');
    setCategoryId(p.category_id);
    setSupplierId(p.supplier_id || 0);
    setTaxRuleId(p.tax_rule_id);
    setUnitType(p.unit_type);
    setAllowsFraction(p.allows_fraction);
    setHasExpiry(p.has_expiry);
    setCostPriceInput((p.cost_price_cents / 100).toFixed(2).replace('.', ','));
    setSalePriceInput((p.sale_price_cents / 100).toFixed(2).replace('.', ','));
    setMinStockInput(String(p.min_stock_milli / 1000).replace('.', ','));
    setProductModalOpen(true);
  };

  const handleSaveProduct = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const payload = {
        sku,
        barcode: barcode || null,
        name,
        description: description.trim() || null,
        category_id: categoryId,
        supplier_id: supplierId || null,
        tax_rule_id: taxRuleId,
        unit_type: unitType,
        allows_fraction: unitType === 'UN' ? false : allowsFraction,
        has_expiry: hasExpiry,
        cost_price_cents: parseMoneyInputToCents(costPriceInput),
        sale_price_cents: parseMoneyInputToCents(salePriceInput),
        min_stock_milli: parseQtyInputToMilli(minStockInput, allowsFraction) || 0,
      };
      if (editingProduct) {
        await apiRequest(`/api/products/${editingProduct.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onToast('success', 'Produto atualizado com sucesso.');
      } else {
        await apiRequest('/api/products', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onToast('success', 'Produto cadastrado com sucesso.');
      }
      setProductModalOpen(false);
      await loadData();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleToggleActive = async (p: Product) => {
    try {
      await apiRequest(`/api/products/${p.id}`, {
        method: 'PUT',
        body: JSON.stringify({ active: !p.active }),
      });
      onToast('success', `Produto ${p.active ? 'inativado' : 'reativado'} com sucesso.`);
      await loadData();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleDeleteProduct = async (p: Product) => {
    try {
      await apiRequest(`/api/products/${p.id}`, { method: 'DELETE' });
      onToast('success', `Produto "${p.name}" excluído permanentemente.`);
      await loadData();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const openLotModal = (p: Product) => {
    setLotTargetProduct(p);
    setLotCode(`L-${p.sku}-${new Date().getMonth() + 1}${new Date().getDate()}`);
    setLotExpiry('');
    setLotQtyInput('');
    setLotCostInput((p.cost_price_cents / 100).toFixed(2).replace('.', ','));
  };

  const handleAddLot = async (e: FormEvent) => {
    e.preventDefault();
    if (!lotTargetProduct) return;
    try {
      const qtyMilli = parseQtyInputToMilli(lotQtyInput, lotTargetProduct.allows_fraction);
      await apiRequest('/api/lots', {
        method: 'POST',
        body: JSON.stringify({
          product_id: lotTargetProduct.id,
          lot_code: lotCode,
          expiry_date: lotTargetProduct.has_expiry ? lotExpiry : null,
          qty_milli: qtyMilli,
          unit_cost_cents: parseMoneyInputToCents(lotCostInput),
          supplier_id: lotTargetProduct.supplier_id,
        }),
      });
      onToast('success', 'Entrada de lote registrada.');
      setLotQtyInput('');
      await loadData();
      // Refresh modal target
      const refreshed = await apiRequest<{ products: Product[] }>(
        '/api/products?includeInactive=true&includeLots=true',
      );
      setLotTargetProduct(refreshed.products.find((x) => x.id === lotTargetProduct.id) || null);
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleRegisterLoss = async (e: FormEvent) => {
    e.preventDefault();
    if (!lossTarget) return;
    try {
      const qtyMilli = parseQtyInputToMilli(lossQtyInput, lossTarget.product.allows_fraction);
      await apiRequest('/api/stock-losses', {
        method: 'POST',
        body: JSON.stringify({
          product_id: lossTarget.product.id,
          lot_id: lossTarget.lot.id,
          movement_type: lossType,
          qty_milli: qtyMilli,
          reason: lossReason,
        }),
      });
      onToast('success', 'Baixa de estoque registrada no histórico.');
      setLossTarget(null);
      setLotTargetProduct(null);
      await loadData();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleCreateCategory = async () => {
    if (!newCategoryName.trim()) return;
    try {
      const res = await apiRequest<{ category: Category }>('/api/categories', {
        method: 'POST',
        body: JSON.stringify({ name: newCategoryName }),
      });
      setNewCategoryName('');
      onToast('success', 'Categoria adicionada.');
      await loadData();
      setCategoryId(res.category.id);
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const toggleSort = (col: 'name' | 'stock' | 'price') => {
    if (sortBy === col) setSortAsc((v) => !v);
    else {
      setSortBy(col);
      setSortAsc(true);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-white border border-slate-200 rounded-xl p-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setSubTab('catalog')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
              subTab === 'catalog'
                ? 'bg-white text-blue-700 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Boxes className="w-3.5 h-3.5" />
            Produtos e Lotes (FEFO)
          </button>
          <button
            type="button"
            onClick={() => setSubTab('movements')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
              subTab === 'movements'
                ? 'bg-white text-blue-700 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            Movimentações e Perdas
          </button>
        </div>

        {canEditProducts && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setImportModalOpen(true)}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-800 text-xs font-semibold whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="w-4 h-4" />
              Importar CSV / XLSX
            </button>
            <button
              type="button"
              onClick={openNewProductModal}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              Novo Produto
            </button>
          </div>
        )}
      </div>

      {subTab === 'catalog' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          {/* Filters */}
          <div className="flex flex-col lg:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filtrar por nome, SKU ou código de barras..."
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>

            <select
              value={catFilter}
              onChange={(e) => setCatFilter(Number(e.target.value))}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value={0}>Todas as Categorias</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  ['active', 'Ativos'],
                  ['low', 'Estoque Baixo'],
                  ['expiry', 'Alertas Validade'],
                  ['all', 'Todos'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setStatusFilter(k)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                    statusFilter === k ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500">
                  <th className="text-left py-2.5 font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('name')}
                      className="inline-flex items-center gap-1 hover:text-slate-900"
                    >
                      Produto <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="text-left py-2.5 font-medium">Categoria</th>
                  <th className="text-right py-2.5 font-medium">Custo</th>
                  <th className="text-right py-2.5 font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('price')}
                      className="inline-flex items-center gap-1 hover:text-slate-900"
                    >
                      Venda <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="text-right py-2.5 font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('stock')}
                      className="inline-flex items-center gap-1 hover:text-slate-900"
                    >
                      Disponível <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="text-left py-2.5 pl-3 font-medium">Próx. Validade</th>
                  <th className="text-right py-2.5 font-medium">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredProducts.map((p) => {
                  const isLow = p.available_qty_milli <= p.min_stock_milli;
                  const hasExpired = p.expired_qty_milli > 0;
                  const hasNear = (p.lots || []).some((l) => l.is_near_expiry);
                  return (
                    <tr key={p.id} className={`hover:bg-slate-50 ${!p.active ? 'opacity-55' : ''}`}>
                      <td className="py-2.5 pr-3">
                        <p className="font-medium text-slate-900">{p.name}</p>
                        <p className="text-xs text-slate-500 font-mono">
                          {p.sku} {p.barcode ? `· ${p.barcode}` : ''} · {p.unit_type}
                          {!p.has_expiry ? ' · Sem validade (FIFO)' : ' · FEFO'}
                        </p>
                      </td>
                      <td className="py-2.5 text-xs text-slate-600">{p.category_name}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-slate-600">
                        {formatCurrency(p.cost_price_cents)}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {formatCurrency(p.sale_price_cents)}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums">
                        <span
                          className={`font-semibold ${
                            isLow ? 'text-amber-700' : 'text-emerald-700'
                          }`}
                        >
                          {formatQty(p.available_qty_milli, p.unit_type)}
                        </span>
                        {isLow && (
                          <span className="block text-[11px] text-amber-700">
                            Mín: {formatQty(p.min_stock_milli, p.unit_type)}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 pl-3 text-xs font-mono tabular-nums">
                        {p.has_expiry ? (
                          <div className="space-y-0.5">
                            <span
                              className={
                                hasNear ? 'text-amber-700 font-semibold' : 'text-slate-700'
                              }
                            >
                              {formatDateBR(p.nearest_expiry)}
                            </span>
                            {hasExpired && (
                              <span className="block text-red-600 font-semibold">
                                {formatQty(p.expired_qty_milli, p.unit_type)} vencido(s)
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">Não perecível</span>
                        )}
                      </td>
                      <td className="py-2.5 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => openLotModal(p)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
                        >
                          <Layers className="w-3.5 h-3.5" />
                          Lotes ({(p.lots || []).length})
                        </button>
                        {canEditProducts && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEditProductModal(p)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:underline"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              Editar
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleActive(p)}
                              className={`inline-flex items-center gap-1 text-xs font-medium hover:underline ${
                                p.active ? 'text-amber-700' : 'text-emerald-700'
                              }`}
                            >
                              <Power className="w-3.5 h-3.5" />
                              {p.active ? 'Inativar' : 'Ativar'}
                            </button>
                            {canDeleteProducts && !p.has_history && (
                              <button
                                type="button"
                                onClick={() => handleDeleteProduct(p)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-red-600 hover:underline"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                Excluir
                              </button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'movements' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="text-base font-semibold text-slate-900 mb-4">
            Histórico de Movimentações de Estoque
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="text-left py-2 font-medium">Data/Hora</th>
                  <th className="text-left py-2 font-medium">Tipo</th>
                  <th className="text-left py-2 font-medium">Produto / Lote</th>
                  <th className="text-right py-2 font-medium">Quantidade</th>
                  <th className="text-right py-2 font-medium">Custo Total</th>
                  <th className="text-left py-2 pl-3 font-medium">Motivo</th>
                  <th className="text-left py-2 font-medium">Usuário</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {movements.map((m) => {
                  const isLoss = ['perda', 'avaria', 'vencido', 'estorno_avariado', 'estorno_vencido'].includes(
                    m.movement_type,
                  );
                  return (
                    <tr key={m.id} className="hover:bg-slate-50">
                      <td className="py-2.5 font-mono tabular-nums text-slate-600">
                        {formatDateTimeBR(m.created_at)}
                      </td>
                      <td className="py-2.5">
                        <span
                          className={`font-medium ${
                            isLoss
                              ? 'text-red-600'
                              : m.movement_type === 'entrada' || m.movement_type === 'estorno_integro'
                                ? 'text-emerald-700'
                                : 'text-slate-700'
                          }`}
                        >
                          {m.movement_type}
                        </span>
                      </td>
                      <td className="py-2.5 text-slate-900">
                        {m.product_name}{' '}
                        {m.lot_code && <span className="font-mono text-slate-500">({m.lot_code})</span>}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums">
                        {formatQty(m.qty_milli, m.unit_type)}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums">
                        {formatCurrency(m.total_cost_cents)}
                      </td>
                      <td className="py-2.5 pl-3 text-slate-600">{m.reason}</td>
                      <td className="py-2.5 text-slate-600">{m.username}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* PRODUCT CREATE / EDIT MODAL */}
      {productModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveProduct}
            className="bg-white border border-slate-200 rounded-xl max-w-xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h4 className="font-semibold text-slate-900">
                {editingProduct ? 'Editar Produto' : 'Cadastrar Novo Produto'}
              </h4>
              <button
                type="button"
                onClick={() => setProductModalOpen(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">SKU</label>
                <input
                  type="text"
                  required
                  disabled={Boolean(editingProduct)}
                  value={sku}
                  onChange={(e) => setSku(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono disabled:bg-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Código de Barras
                </label>
                <input
                  type="text"
                  value={barcode}
                  onChange={(e) => setBarcode(e.target.value)}
                  placeholder="EAN-13 ou interno"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Nome do Produto</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Descrição (opcional)
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Detalhes da embalagem, marca ou observações"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Categoria</label>
                <select
                  value={categoryId}
                  onChange={(e) => setCategoryId(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <div className="flex gap-1 mt-1.5">
                  <input
                    type="text"
                    value={newCategoryName}
                    onChange={(e) => setNewCategoryName(e.target.value)}
                    placeholder="Nova categoria..."
                    className="flex-1 rounded border border-slate-300 px-2 py-1 text-xs"
                  />
                  <button
                    type="button"
                    onClick={handleCreateCategory}
                    className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-xs font-medium"
                  >
                    +
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Fornecedor Principal
                </label>
                <select
                  value={supplierId}
                  onChange={(e) => setSupplierId(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value={0}>Sem fornecedor vinculado</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Unidade</label>
                <select
                  value={unitType}
                  onChange={(e) => {
                    const u = e.target.value as UnitType;
                    setUnitType(u);
                    if (u === 'UN') setAllowsFraction(false);
                    else setAllowsFraction(true);
                  }}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="UN">Unidade (UN)</option>
                  <option value="KG">Quilograma (KG)</option>
                  <option value="G">Grama (G)</option>
                  <option value="L">Litro (L)</option>
                  <option value="ML">Mililitro (ML)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Preço de Custo (R$)
                </label>
                <input
                  type="text"
                  required
                  value={costPriceInput}
                  onChange={(e) => setCostPriceInput(e.target.value)}
                  placeholder="0,00"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Preço de Venda (R$)
                </label>
                <input
                  type="text"
                  required
                  value={salePriceInput}
                  onChange={(e) => setSalePriceInput(e.target.value)}
                  placeholder="0,00"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Regra Tributária
                </label>
                <select
                  value={taxRuleId}
                  onChange={(e) => setTaxRuleId(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  {taxRules.map((tr) => (
                    <option key={tr.id} value={tr.id}>
                      {tr.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Estoque Mínimo ({unitType})
                </label>
                <input
                  type="text"
                  required
                  value={minStockInput}
                  onChange={(e) => setMinStockInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-4 pt-1 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={hasExpiry}
                  onChange={(e) => setHasExpiry(e.target.checked)}
                />
                <span>Produto possui controle de validade (FEFO)</span>
              </label>
              {unitType !== 'UN' && (
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowsFraction}
                    onChange={(e) => setAllowsFraction(e.target.checked)}
                  />
                  <span>Permite venda fracionada (ex.: 0,250 {unitType.toLowerCase()})</span>
                </label>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setProductModalOpen(false)}
                className="py-2 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="py-2 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold"
              >
                Salvar Produto
              </button>
            </div>
          </form>
        </div>
      )}

      {/* LOT MANAGEMENT MODAL */}
      {lotTargetProduct && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h4 className="font-semibold text-slate-900">
                  Lotes — {lotTargetProduct.name}
                </h4>
                <p className="text-xs text-slate-500">
                  {lotTargetProduct.has_expiry
                    ? 'Saída automática FEFO (primeiro a vencer, primeiro a sair)'
                    : 'Produto sem prazo de validade (saída FIFO por ordem de entrada)'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLotTargetProduct(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Existing Lots */}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="text-left py-2 font-medium">Lote</th>
                    <th className="text-left py-2 font-medium">Validade</th>
                    <th className="text-right py-2 font-medium">Saldo</th>
                    <th className="text-right py-2 font-medium">Custo Unit.</th>
                    <th className="text-left py-2 pl-3 font-medium">Situação</th>
                    {canRegisterLoss && <th className="text-right py-2 font-medium">Baixa</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(lotTargetProduct.lots || []).length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-4 text-center text-slate-500">
                        Nenhum lote com saldo disponível.
                      </td>
                    </tr>
                  ) : (
                    (lotTargetProduct.lots || []).map((l) => (
                      <tr key={l.id}>
                        <td className="py-2 font-mono font-semibold">{l.lot_code}</td>
                        <td className="py-2 font-mono tabular-nums">
                          {l.expiry_date ? formatDateBR(l.expiry_date) : 'Sem validade'}
                        </td>
                        <td className="py-2 text-right font-mono tabular-nums">
                          {formatQty(l.qty_milli, lotTargetProduct.unit_type)}
                        </td>
                        <td className="py-2 text-right font-mono tabular-nums">
                          {formatCurrency(l.unit_cost_cents)}
                        </td>
                        <td className="py-2 pl-3">
                          {l.is_expired ? (
                            <span className="text-red-600 font-semibold">Vencido (Bloqueado)</span>
                          ) : l.is_near_expiry ? (
                            <span className="text-amber-700 font-semibold">Vence em breve</span>
                          ) : (
                            <span className="text-emerald-700">Válido</span>
                          )}
                        </td>
                        {canRegisterLoss && (
                          <td className="py-2 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                setLossTarget({ product: lotTargetProduct, lot: l });
                                setLossType(l.is_expired ? 'vencido' : 'avaria');
                                setLossQtyInput(
                                  String(l.qty_milli / 1000).replace('.', ','),
                                );
                                setLossReason('');
                              }}
                              className="inline-flex items-center gap-1 text-red-600 hover:underline"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Perda / Avaria
                            </button>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Add New Lot Form */}
            {canEntryLots && (
              <form
                onSubmit={handleAddLot}
                className="pt-4 border-t border-slate-200 space-y-3"
              >
                <p className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                  <PackagePlus className="w-4 h-4 text-blue-700" />
                  Registrar Entrada de Novo Lote
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 mb-1">
                      Código do Lote
                    </label>
                    <input
                      type="text"
                      required
                      value={lotCode}
                      onChange={(e) => setLotCode(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>
                  {lotTargetProduct.has_expiry && (
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        Data de Validade
                      </label>
                      <input
                        type="date"
                        required
                        value={lotExpiry}
                        onChange={(e) => setLotExpiry(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                      />
                    </div>
                  )}
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 mb-1">
                      Quantidade ({lotTargetProduct.unit_type})
                    </label>
                    <input
                      type="text"
                      required
                      value={lotQtyInput}
                      onChange={(e) => setLotQtyInput(e.target.value)}
                      placeholder={lotTargetProduct.allows_fraction ? '1,500' : '10'}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 mb-1">
                      Custo Unitário (R$)
                    </label>
                    <input
                      type="text"
                      required
                      value={lotCostInput}
                      onChange={(e) => setLotCostInput(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono tabular-nums"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold"
                  >
                    Confirmar Entrada no Estoque
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* LOSS / DAMAGE MODAL */}
      {lossTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleRegisterLoss}
            className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center gap-2 text-red-700 font-semibold">
              <AlertTriangle className="w-5 h-5" />
              Registrar Baixa — Lote {lossTarget.lot.lot_code}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Tipo</label>
                <select
                  value={lossType}
                  onChange={(e) => setLossType(e.target.value as 'perda' | 'avaria' | 'vencido')}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="avaria">Avaria</option>
                  <option value="vencido">Produto Vencido</option>
                  <option value="perda">Perda / Quebra</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Quantidade ({lossTarget.product.unit_type})
                </label>
                <input
                  type="text"
                  required
                  value={lossQtyInput}
                  onChange={(e) => setLossQtyInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Justificativa</label>
              <input
                type="text"
                required
                value={lossReason}
                onChange={(e) => setLossReason(e.target.value)}
                placeholder="Ex.: Embalagem violada ou prazo vencido"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setLossTarget(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-sm"
              >
                Voltar
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-semibold"
              >
                Registrar Baixa
              </button>
            </div>
          </form>
        </div>
      )}

      {importModalOpen && (
        <SpreadsheetImportModal
          entityType="produtos"
          onClose={() => setImportModalOpen(false)}
          onImported={loadData}
          onToast={onToast}
        />
      )}
    </div>
  );
}
