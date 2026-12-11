import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Boxes,
  Calculator,
  Calendar,
  DollarSign,
  Info,
  Landmark,
  PackageX,
  RefreshCw,
  ShoppingBag,
  TrendingUp,
} from 'lucide-react';
import { apiRequest } from '../api.ts';
import { BreakdownCharts, ChartPanel } from '../components/ChartPanel.tsx';
import { formatCurrency, formatDateBR, formatQty, todayIsoDate } from '../../shared/formatters.ts';
import type { DashboardPayload } from '../../shared/types.ts';

type PeriodOption = 'daily' | 'weekly' | 'monthly' | 'quarter' | 'annual' | 'custom';

function fmtNullableCurrency(val: number | null): string {
  return val === null ? 'Não disponível' : formatCurrency(val);
}

export function DashboardView({
  onNavigate,
}: {
  onNavigate: (tab: 'sales' | 'inventory' | 'finance') => void;
}) {
  const [period, setPeriod] = useState<PeriodOption>('monthly');
  const [startDate, setStartDate] = useState(todayIsoDate());
  const [endDate, setEndDate] = useState(todayIsoDate());
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showFormulas, setShowFormulas] = useState(false);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ period });
      if (period === 'custom') {
        params.set('startDate', startDate);
        params.set('endDate', endDate);
      }
      const res = await apiRequest<DashboardPayload>(`/api/dashboard?${params.toString()}`);
      setData(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [period, startDate, endDate]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-28 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
        <div className="h-72 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-white border border-red-200 rounded-xl p-6 text-center space-y-3">
        <p className="text-sm text-red-700">{error}</p>
        <button
          type="button"
          onClick={loadDashboard}
          className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700"
        >
          Tentar novamente
        </button>
      </div>
    );
  }

  if (!data) return null;
  const s = data.summary;
  const isIntegrated = data.modality === 'integrated';
  const totalExpensesAndLosses =
    s.despesas_operacionais_cents + s.taxas_pagamento_cents + s.perdas_estoque_cents;

  return (
    <div className="space-y-6">
      {/* Period Filters & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 bg-white border border-slate-200 rounded-xl p-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {(
            [
              ['daily', 'Diário'],
              ['weekly', 'Semanal'],
              ['monthly', 'Mensal'],
              ['quarter', 'Trimestral'],
              ['annual', 'Anual'],
              ['custom', 'Personalizado'],
            ] as [PeriodOption, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setPeriod(key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                period === key
                  ? 'bg-white text-blue-800 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {period === 'custom' && (
            <div className="flex items-center gap-2 text-xs">
              <Calendar className="w-4 h-4 text-slate-400" />
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
              />
              <span className="text-slate-400">até</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
              />
            </div>
          )}
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            Período: {formatDateBR(s.period_start)} a {formatDateBR(s.period_end)}
          </span>
          <button
            type="button"
            onClick={() => setShowFormulas((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Calculator className="w-3.5 h-3.5 text-blue-700" />
            {showFormulas ? 'Ocultar Fórmulas' : 'Fórmulas'}
          </button>
          <button
            type="button"
            onClick={loadDashboard}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Atualizar
          </button>
        </div>
      </div>

      {showFormulas && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 text-xs text-slate-700 space-y-2">
          <div className="flex items-center gap-2 font-semibold text-blue-900">
            <Info className="w-4 h-4 text-blue-700" />
            Fórmulas Gerenciais Padronizadas
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-1">
            <p>
              <strong>Faturamento após Descontos e Estornos:</strong> Faturamento Bruto menos
              Descontos Comerciais menos Estornos contabilizados na data de cancelamento.
            </p>
            <p>
              <strong>Lucro Bruto:</strong> Faturamento após descontos/estornos menos CMV (exibe
              &ldquo;Não disponível&rdquo; quando o CMV não é informado na modalidade financeira).
            </p>
            <p>
              <strong>Resultado Líquido Estimado:</strong> Lucro Bruto + Outras Receitas - Despesas
              Operacionais - Impostos Estimados - Taxas Financeiras - Perdas de Estoque.
            </p>
            <p>
              <strong>Margem Líquida Estimada:</strong> (Resultado Líquido / Faturamento após
              descontos e estornos) × 100.
            </p>
            <p>
              <strong>Fluxo de Caixa:</strong> Entradas efetivamente recebidas menos Saídas
              efetivamente pagas (sem movimentações internas de gaveta).
            </p>
            <p>
              <strong>Receitas Recebidas:</strong> Entradas liquidadas (Dinheiro, Pix, liquidações
              D+N e receitas externas/manuais), deduzidos os estornos.
            </p>
          </div>
        </div>
      )}

      {/* Primary Financial & Sales KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Faturamento Líquido</span>
            <DollarSign className="w-4 h-4 text-blue-700" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {formatCurrency(s.faturamento_liquido_cents)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 font-mono tabular-nums">
            Bruto: {formatCurrency(s.faturamento_bruto_cents)} · Desc.: {formatCurrency(s.descontos_comerciais_cents)}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Lucro Bruto</span>
            <TrendingUp className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-emerald-700 font-mono tabular-nums">
            {fmtNullableCurrency(s.lucro_bruto_cents)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 font-mono tabular-nums">
            CMV: {fmtNullableCurrency(s.cmv_cents)}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Resultado Líquido Estimado</span>
            {s.resultado_liquido_estimado_cents === null || s.resultado_liquido_estimado_cents >= 0 ? (
              <ArrowUpRight className="w-4 h-4 text-emerald-600" />
            ) : (
              <ArrowDownRight className="w-4 h-4 text-red-600" />
            )}
          </div>
          <p
            className={`mt-2 text-2xl font-bold font-mono tabular-nums ${
              s.resultado_liquido_estimado_cents === null
                ? 'text-slate-600'
                : s.resultado_liquido_estimado_cents >= 0
                  ? 'text-emerald-700'
                  : 'text-red-600'
            }`}
          >
            {fmtNullableCurrency(s.resultado_liquido_estimado_cents)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 font-mono tabular-nums">
            Margem:{' '}
            {s.margem_liquida_percent === null
              ? 'Não disponível'
              : `${s.margem_liquida_percent.toFixed(2).replace('.', ',')}%`}{' '}
            · Impostos: {formatCurrency(s.impostos_estimados_cents)}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Despesas, Taxas e Perdas</span>
            <ArrowDownRight className="w-4 h-4 text-red-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {formatCurrency(totalExpensesAndLosses)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 font-mono tabular-nums">
            Operac.: {formatCurrency(s.despesas_operacionais_cents)} · Taxas:{' '}
            {formatCurrency(s.taxas_pagamento_cents)}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Vendas e Ticket Médio</span>
            <ShoppingBag className="w-4 h-4 text-blue-700" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {s.total_sales_count} vendas
          </p>
          <p className="mt-1.5 text-xs text-slate-500 font-mono tabular-nums">
            Ticket médio: {formatCurrency(s.ticket_medio_cents)} · Canceladas: {s.cancelled_sales_count}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Fluxo de Caixa e Saldo</span>
            <Landmark className="w-4 h-4 text-blue-700" />
          </div>
          <p
            className={`mt-2 text-2xl font-bold font-mono tabular-nums ${
              s.fluxo_caixa_saldo_cents >= 0 ? 'text-blue-800' : 'text-red-600'
            }`}
          >
            {formatCurrency(s.fluxo_caixa_saldo_cents)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 font-mono tabular-nums">
            Recebidas: {formatCurrency(s.receitas_recebidas_cents)} · Saldo acum.:{' '}
            {formatCurrency(s.saldo_financeiro_cents)}
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('finance')}
          className="text-left bg-white border border-slate-200 hover:border-blue-300 rounded-xl p-5 transition-colors"
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Contas a Receber (D+N)</span>
            <ArrowUpRight className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-emerald-700 font-mono tabular-nums">
            {formatCurrency(s.recebiveis_pendentes_cents)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">Recebíveis pendentes de liquidação</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('finance')}
          className="text-left bg-white border border-slate-200 hover:border-amber-300 rounded-xl p-5 transition-colors"
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Contas a Pagar Pendentes</span>
            <ArrowDownRight className="w-4 h-4 text-amber-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-amber-700 font-mono tabular-nums">
            {formatCurrency(s.pagaveis_pendentes_cents)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">Obrigações em aberto com fornecedores</p>
        </button>
      </div>

      {/* Stock KPI Strip — Rendered strictly in Integrated Modality */}
      {isIntegrated ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Valor do Estoque (Custo)</span>
              <Boxes className="w-4 h-4 text-blue-700" />
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {formatCurrency(data.inventory_value_cents)}
            </p>
            <p className="mt-1.5 text-xs text-slate-500 font-mono tabular-nums">
              {data.total_products_count} produtos ativos · {data.unavailable_products_count} indisponíveis
            </p>
          </div>

          <button
            type="button"
            onClick={() => onNavigate('inventory')}
            className="text-left bg-white border border-slate-200 hover:border-amber-300 rounded-xl p-5 transition-colors"
          >
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Estoque Baixo e Vencimento</span>
              <AlertTriangle className="w-4 h-4 text-amber-600" />
            </div>
            <p className="mt-2 text-2xl font-bold text-amber-700 font-mono tabular-nums">
              {data.low_stock_products.length + data.near_expiry_lots.length}
            </p>
            <p className="mt-1.5 text-xs text-slate-600">
              {data.low_stock_products.length} estoque baixo · {data.near_expiry_lots.length} perto de vencer
            </p>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('inventory')}
            className="text-left bg-white border border-slate-200 hover:border-red-300 rounded-xl p-5 transition-colors"
          >
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Lotes Vencidos</span>
              <PackageX className="w-4 h-4 text-red-600" />
            </div>
            <p
              className={`mt-2 text-2xl font-bold font-mono tabular-nums ${
                data.expired_lots.length > 0 ? 'text-red-600' : 'text-emerald-700'
              }`}
            >
              {data.expired_lots.length}
            </p>
            <p className="mt-1.5 text-xs text-slate-600">
              {data.expired_lots.length > 0
                ? 'Bloqueados para venda no PDV'
                : 'Nenhum lote vencido em estoque'}
            </p>
          </button>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Perdas de Mercadorias</span>
              <AlertTriangle className="w-4 h-4 text-red-600" />
            </div>
            <p className="mt-2 text-2xl font-bold text-red-600 font-mono tabular-nums">
              {formatCurrency(data.stock_losses_value_cents)}
            </p>
            <p className="mt-1.5 text-xs text-slate-500 font-mono tabular-nums">
              Volume baixado no período: {(data.stock_losses_qty_milli / 1000).toFixed(2).replace('.', ',')}
            </p>
          </div>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="text-xs text-slate-600">
            <strong className="text-slate-900">Modalidade Exclusivamente Financeira ativa:</strong>{' '}
            o controle de produtos e lotes fica sob responsabilidade do seu sistema externo. Use o
            módulo Financeiro para registrar vendas externas, importar CSV ou conectar a API REST.
          </div>
          <button
            type="button"
            onClick={() => onNavigate('finance')}
            className="px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
          >
            Ir para Financeiro e Importação
          </button>
        </div>
      )}

      {/* Evolution Line Chart */}
      <ChartPanel data={data.series} />

      {/* Breakdown Charts */}
      <BreakdownCharts
        modality={data.modality}
        paymentMethods={data.sales_by_payment_method}
        stockBreakdown={data.stock_status_breakdown}
      />

      {/* Integrated Bottom Tables */}
      {isIntegrated && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-slate-900">Produtos Mais Vendidos</h3>
              <button
                type="button"
                onClick={() => onNavigate('sales')}
                className="text-xs font-medium text-blue-700 hover:underline"
              >
                Abrir PDV
              </button>
            </div>
            {data.top_products.length === 0 ? (
              <p className="text-sm text-slate-500 py-8 text-center">
                Nenhuma venda concluída no período selecionado.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs text-slate-500">
                      <th className="text-left py-2 font-medium">Produto</th>
                      <th className="text-right py-2 font-medium">Qtd. Vendida</th>
                      <th className="text-right py-2 font-medium">Receita</th>
                      <th className="text-right py-2 font-medium">Lucro Bruto</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.top_products.map((p) => (
                      <tr key={p.product_id} className="hover:bg-slate-50">
                        <td className="py-2.5 pr-2 font-medium text-slate-900">{p.product_name}</td>
                        <td className="py-2.5 text-right font-mono tabular-nums text-slate-700">
                          {formatQty(p.total_qty_milli, p.unit_type)}
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums text-slate-900">
                          {formatCurrency(p.total_revenue_cents)}
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums text-emerald-700">
                          {formatCurrency(p.total_profit_cents)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-slate-900">
                Alertas de Validade e Estoque Mínimo
              </h3>
              <button
                type="button"
                onClick={() => onNavigate('inventory')}
                className="text-xs font-medium text-blue-700 hover:underline"
              >
                Gerenciar Estoque
              </button>
            </div>

            <div className="space-y-3">
              {data.expired_lots.map((lot) => (
                <div
                  key={`exp-${lot.id}`}
                  className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg border border-red-200 bg-red-50/70 text-xs"
                >
                  <div>
                    <p className="font-semibold text-red-800">
                      Vencido · {lot.product_name}
                    </p>
                    <p className="text-red-700 font-mono tabular-nums">
                      Lote {lot.lot_code} · Validade {formatDateBR(lot.expiry_date)}
                    </p>
                  </div>
                  <span className="font-mono tabular-nums font-semibold text-red-800 shrink-0">
                    {formatQty(lot.qty_milli, lot.unit_type)}
                  </span>
                </div>
              ))}

              {data.near_expiry_lots.map((lot) => (
                <div
                  key={`near-${lot.id}`}
                  className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg border border-amber-200 bg-amber-50/70 text-xs"
                >
                  <div>
                    <p className="font-semibold text-amber-900">
                      Vence em {lot.days_remaining} dia(s) · {lot.product_name}
                    </p>
                    <p className="text-amber-800 font-mono tabular-nums">
                      Lote {lot.lot_code} · Validade {formatDateBR(lot.expiry_date)}
                    </p>
                  </div>
                  <span className="font-mono tabular-nums font-semibold text-amber-900 shrink-0">
                    {formatQty(lot.qty_milli, lot.unit_type)}
                  </span>
                </div>
              ))}

              {data.low_stock_products.map((prod) => (
                <div
                  key={`low-${prod.id}`}
                  className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg border border-amber-200 bg-white text-xs"
                >
                  <div>
                    <p className="font-semibold text-slate-900">
                      Estoque Baixo · {prod.name}
                    </p>
                    <p className="text-slate-500 font-mono tabular-nums">
                      Mínimo: {formatQty(prod.min_stock_milli, prod.unit_type)}
                    </p>
                  </div>
                  <span className="font-mono tabular-nums font-semibold text-amber-700 shrink-0">
                    Atual: {formatQty(prod.available_qty_milli, prod.unit_type)}
                  </span>
                </div>
              ))}

              {data.expired_lots.length === 0 &&
                data.near_expiry_lots.length === 0 &&
                data.low_stock_products.length === 0 && (
                  <p className="text-sm text-emerald-700 py-6 text-center">
                    Todos os lotes e níveis de estoque estão dentro dos parâmetros saudáveis.
                  </p>
                )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
