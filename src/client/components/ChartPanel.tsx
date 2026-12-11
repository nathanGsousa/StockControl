import { useState } from 'react';
import { formatCurrency } from '../../shared/formatters.ts';
import type { CompanyModality, DashboardSeriesPoint } from '../../shared/types.ts';

interface SeriesToggle {
  key: keyof Pick<
    DashboardSeriesPoint,
    | 'faturamento_liquido_cents'
    | 'receitas_recebidas_cents'
    | 'despesas_totais_cents'
    | 'fluxo_caixa_cents'
    | 'resultado_liquido_cents'
  >;
  label: string;
  color: string;
}

const SERIES_OPTIONS: SeriesToggle[] = [
  { key: 'faturamento_liquido_cents', label: 'Faturamento', color: '#1E3A8A' },
  { key: 'receitas_recebidas_cents', label: 'Receitas Recebidas', color: '#2563EB' },
  { key: 'despesas_totais_cents', label: 'Despesas e Perdas', color: '#DC2626' },
  { key: 'fluxo_caixa_cents', label: 'Fluxo de Caixa', color: '#D97706' },
  { key: 'resultado_liquido_cents', label: 'Resultado Líquido', color: '#16A34A' },
];

export function ChartPanel({ data }: { data: DashboardSeriesPoint[] }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [enabled, setEnabled] = useState<Record<string, boolean>>({
    faturamento_liquido_cents: true,
    receitas_recebidas_cents: true,
    despesas_totais_cents: true,
    fluxo_caixa_cents: false,
    resultado_liquido_cents: true,
  });

  const toggleSeries = (key: string) => {
    setEnabled((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      if (!Object.values(next).some(Boolean)) return prev;
      return next;
    });
  };

  const width = 760;
  const height = 270;
  const padLeft = 76;
  const padRight = 20;
  const padTop = 20;
  const padBottom = 36;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const activeSeries = SERIES_OPTIONS.filter((s) => enabled[s.key]);
  const allValues: number[] = [0];
  for (const pt of data) {
    for (const s of activeSeries) {
      allValues.push(pt[s.key]);
    }
  }
  const minVal = Math.min(...allValues);
  const maxVal = Math.max(...allValues, 100);
  const span = Math.max(100, maxVal - minVal);

  const yFor = (val: number) => padTop + plotH - ((val - minVal) / span) * plotH;
  const xFor = (idx: number) =>
    data.length <= 1 ? padLeft + plotW / 2 : padLeft + (idx / (data.length - 1)) * plotW;

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => {
    const val = Math.round(minVal + span * t);
    return { val, y: yFor(val) };
  });

  const hoveredPoint = hoveredIdx !== null ? data[hoveredIdx] : null;

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 mb-4">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            Evolução de Vendas, Receitas, Despesas, Fluxo de Caixa e Resultado
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Passe o cursor sobre o gráfico para inspecionar os valores por data no período
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {SERIES_OPTIONS.map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => toggleSeries(s.key)}
              className={`inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
                enabled[s.key]
                  ? 'bg-slate-50 border-slate-300 text-slate-900'
                  : 'bg-white border-slate-200 text-slate-400'
              }`}
            >
              <span
                className="w-2.5 h-2.5 rounded-sm shrink-0"
                style={{ backgroundColor: enabled[s.key] ? s.color : '#CBD5E1' }}
              />
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {data.length === 0 ? (
        <div className="py-12 text-center text-sm text-slate-500">
          Sem movimentações registradas no período selecionado.
        </div>
      ) : (
        <div className="relative w-full overflow-x-auto">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full min-w-[540px] h-auto select-none"
            onMouseLeave={() => setHoveredIdx(null)}
          >
            {yTicks.map((tick, i) => (
              <g key={i}>
                <line
                  x1={padLeft}
                  y1={tick.y}
                  x2={width - padRight}
                  y2={tick.y}
                  stroke="#E2E8F0"
                  strokeDasharray="3 3"
                />
                <text
                  x={padLeft - 8}
                  y={tick.y + 4}
                  textAnchor="end"
                  className="fill-slate-500 text-[10px] font-mono tabular-nums"
                >
                  {formatCurrency(tick.val)}
                </text>
              </g>
            ))}

            {minVal < 0 && (
              <line
                x1={padLeft}
                y1={yFor(0)}
                x2={width - padRight}
                y2={yFor(0)}
                stroke="#94A3B8"
                strokeWidth="1"
              />
            )}

            {activeSeries.map((s) => {
              const pts = data.map((d, idx) => `${xFor(idx)},${yFor(d[s.key])}`).join(' ');
              return (
                <g key={s.key}>
                  <polyline
                    fill="none"
                    stroke={s.color}
                    strokeWidth="2.25"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={pts}
                  />
                  {data.map((d, idx) => (
                    <circle
                      key={idx}
                      cx={xFor(idx)}
                      cy={yFor(d[s.key])}
                      r={hoveredIdx === idx ? 4.5 : 2.75}
                      fill="#FFFFFF"
                      stroke={s.color}
                      strokeWidth="2"
                    />
                  ))}
                </g>
              );
            })}

            {data.map((d, idx) => {
              const x = xFor(idx);
              const showLabel =
                data.length <= 12 || idx % Math.ceil(data.length / 10) === 0 || idx === data.length - 1;
              const colWidth = data.length <= 1 ? plotW : plotW / (data.length - 1);
              return (
                <g key={d.iso_date}>
                  {showLabel && (
                    <text
                      x={x}
                      y={height - 10}
                      textAnchor="middle"
                      className="fill-slate-500 text-[10px] font-mono tabular-nums"
                    >
                      {d.date_label}
                    </text>
                  )}
                  <rect
                    x={x - colWidth / 2}
                    y={padTop}
                    width={Math.max(16, colWidth)}
                    height={plotH}
                    fill="transparent"
                    onMouseEnter={() => setHoveredIdx(idx)}
                  />
                </g>
              );
            })}

            {hoveredIdx !== null && (
              <line
                x1={xFor(hoveredIdx)}
                y1={padTop}
                x2={xFor(hoveredIdx)}
                y2={padTop + plotH}
                stroke="#2563EB"
                strokeOpacity="0.25"
                strokeWidth="1.5"
              />
            )}
          </svg>

          {hoveredPoint && (
            <div className="mt-2 flex flex-wrap items-center gap-4 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs">
              <span className="font-mono font-semibold text-slate-900">
                Data: {hoveredPoint.date_label}
              </span>
              {activeSeries.map((s) => (
                <span key={s.key} className="inline-flex items-center gap-1.5 text-slate-700">
                  <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: s.color }} />
                  <span>{s.label}:</span>
                  <strong className="font-mono tabular-nums text-slate-900">
                    {formatCurrency(hoveredPoint[s.key])}
                  </strong>
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function BreakdownCharts({
  modality,
  paymentMethods,
  stockBreakdown,
}: {
  modality: CompanyModality;
  paymentMethods: {
    payment_method_name: string;
    code: string;
    count: number;
    total_cents: number;
  }[];
  stockBreakdown: {
    ok_count: number;
    low_count: number;
    unavailable_count: number;
    expired_lots_count: number;
  };
}) {
  const totalPmCents = paymentMethods.reduce((sum, p) => sum + p.total_cents, 0);
  const totalStockProducts =
    stockBreakdown.ok_count + stockBreakdown.low_count + stockBreakdown.unavailable_count;

  return (
    <div className={`grid grid-cols-1 ${modality === 'integrated' ? 'lg:grid-cols-2' : ''} gap-6`}>
      {/* Vendas por Forma de Pagamento */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            Vendas por Forma de Pagamento
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Distribuição do faturamento líquido realizado por meio de pagamento
          </p>
        </div>

        {paymentMethods.length === 0 || totalPmCents === 0 ? (
          <p className="text-sm text-slate-500 py-6 text-center">
            Sem vendas concluídas no período para distribuição por pagamento.
          </p>
        ) : (
          <div className="space-y-3">
            {paymentMethods.map((pm) => {
              const pct = totalPmCents > 0 ? Math.round((pm.total_cents / totalPmCents) * 100) : 0;
              return (
                <div key={pm.code} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-800">
                      {pm.payment_method_name}{' '}
                      <span className="text-slate-400 font-mono">({pm.count}x)</span>
                    </span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900">
                      {formatCurrency(pm.total_cents)} · {pct}%
                    </span>
                  </div>
                  <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${Math.max(4, pct)}%`,
                        backgroundColor:
                          pm.code === 'PIX'
                            ? '#16A34A'
                            : pm.code === 'CASH'
                              ? '#1E3A8A'
                              : pm.code === 'DEBIT'
                                ? '#2563EB'
                                : '#D97706',
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Situação do Estoque (apenas Gestão Integrada) */}
      {modality === 'integrated' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Situação dos Produtos em Estoque
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Classificação atual do catálogo ativo entre saldo adequado, baixo e indisponível
            </p>
          </div>

          {totalStockProducts === 0 ? (
            <p className="text-sm text-slate-500 py-6 text-center">
              Nenhum produto ativo cadastrado no estoque desta empresa.
            </p>
          ) : (
            <div className="space-y-4">
              <div className="w-full h-4 bg-slate-100 rounded-full overflow-hidden flex">
                {stockBreakdown.ok_count > 0 && (
                  <div
                    style={{
                      width: `${(stockBreakdown.ok_count / totalStockProducts) * 100}%`,
                      backgroundColor: '#16A34A',
                    }}
                    title={`Estoque adequado: ${stockBreakdown.ok_count}`}
                  />
                )}
                {stockBreakdown.low_count > 0 && (
                  <div
                    style={{
                      width: `${(stockBreakdown.low_count / totalStockProducts) * 100}%`,
                      backgroundColor: '#D97706',
                    }}
                    title={`Estoque baixo: ${stockBreakdown.low_count}`}
                  />
                )}
                {stockBreakdown.unavailable_count > 0 && (
                  <div
                    style={{
                      width: `${(stockBreakdown.unavailable_count / totalStockProducts) * 100}%`,
                      backgroundColor: '#DC2626',
                    }}
                    title={`Indisponível / Vencido: ${stockBreakdown.unavailable_count}`}
                  />
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="border border-slate-200 rounded-lg p-3">
                  <p className="text-slate-500">Estoque Normal</p>
                  <p className="text-lg font-bold font-mono tabular-nums text-emerald-700 mt-0.5">
                    {stockBreakdown.ok_count}
                  </p>
                </div>
                <div className="border border-slate-200 rounded-lg p-3">
                  <p className="text-slate-500">Estoque Baixo</p>
                  <p className="text-lg font-bold font-mono tabular-nums text-amber-700 mt-0.5">
                    {stockBreakdown.low_count}
                  </p>
                </div>
                <div className="border border-slate-200 rounded-lg p-3">
                  <p className="text-slate-500">Indisponíveis</p>
                  <p className="text-lg font-bold font-mono tabular-nums text-red-600 mt-0.5">
                    {stockBreakdown.unavailable_count}
                  </p>
                </div>
                <div className="border border-slate-200 rounded-lg p-3">
                  <p className="text-slate-500">Lotes Vencidos</p>
                  <p className="text-lg font-bold font-mono tabular-nums text-red-600 mt-0.5">
                    {stockBreakdown.expired_lots_count}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
