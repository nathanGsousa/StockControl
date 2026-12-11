import { useCallback, useEffect, useState } from 'react';
import { Calendar, Download, FileSpreadsheet, FileText } from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile } from '../api.ts';
import { generateFinancialPdf } from '../pdfExport.ts';
import {
  addDaysIsoDate,
  formatCurrency,
  formatDateBR,
  formatPercentFromBps,
  todayIsoDate,
} from '../../shared/formatters.ts';
import type { CompanySettings, FinancialSummary } from '../../shared/types.ts';

interface ReportData {
  summary: FinancialSummary;
  taxReport: {
    settings: CompanySettings;
    by_rule: {
      tax_rule_name: string;
      tax_rate_bps: number;
      sales_count: number;
      base_revenue_cents: number;
      estimated_tax_cents: number;
    }[];
    disclaimer: string;
  };
  margins: {
    id: number;
    sku: string;
    name: string;
    cost_price_cents: number;
    sale_price_cents: number;
    tax_est_cents: number;
    net_margin_cents: number;
    margin_percent: number;
  }[];
}

function fmtNullable(val: number | null, negate = false): string {
  if (val === null) return 'Não disponível';
  return formatCurrency(negate ? -val : val);
}

export function ReportsView({
  onToast,
}: {
  onToast: (type: 'success' | 'warning' | 'error', msg: string) => void;
}) {
  const [startDate, setStartDate] = useState(addDaysIsoDate(todayIsoDate(), -29));
  const [endDate, setEndDate] = useState(todayIsoDate());
  const [report, setReport] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(true);

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<ReportData>(
        `/api/reports/export?period=custom&startDate=${startDate}&endDate=${endDate}&format=json`,
      );
      setReport(res);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, onToast]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const applyPreset = (daysBack: number) => {
    const today = todayIsoDate();
    setStartDate(addDaysIsoDate(today, -daysBack));
    setEndDate(today);
  };

  const handleExportCsv = async () => {
    try {
      await downloadAuthenticatedFile(
        `/api/reports/export?period=custom&startDate=${startDate}&endDate=${endDate}&format=csv`,
        `stockcontrol-relatorio-${startDate}-${endDate}.csv`,
      );
      onToast('success', 'Relatório CSV exportado.');
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleExportPdf = () => {
    if (!report) return;
    try {
      generateFinancialPdf({
        settings: report.taxReport.settings,
        summary: report.summary,
        taxReport: report.taxReport,
        margins: report.margins,
      });
      onToast('success', 'Relatório PDF gerado para download.');
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 bg-white border border-slate-200 rounded-xl p-4">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg mr-1">
            <button
              type="button"
              onClick={() => applyPreset(0)}
              className="px-2.5 py-1 rounded-md hover:bg-white text-slate-700 font-medium whitespace-nowrap"
            >
              Hoje
            </button>
            <button
              type="button"
              onClick={() => applyPreset(6)}
              className="px-2.5 py-1 rounded-md hover:bg-white text-slate-700 font-medium whitespace-nowrap"
            >
              7 dias
            </button>
            <button
              type="button"
              onClick={() => applyPreset(29)}
              className="px-2.5 py-1 rounded-md hover:bg-white text-slate-700 font-medium whitespace-nowrap"
            >
              30 dias
            </button>
            <button
              type="button"
              onClick={() => applyPreset(89)}
              className="px-2.5 py-1 rounded-md hover:bg-white text-slate-700 font-medium whitespace-nowrap"
            >
              Trimestre
            </button>
            <button
              type="button"
              onClick={() => applyPreset(364)}
              className="px-2.5 py-1 rounded-md hover:bg-white text-slate-700 font-medium whitespace-nowrap"
            >
              Anual
            </button>
          </div>
          <Calendar className="w-4 h-4 text-slate-500" />
          <input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
          />
          <span>até</span>
          <input
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={loading || !report}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
            Exportar CSV
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            disabled={loading || !report}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" />
            Exportar PDF
          </button>
        </div>
      </div>

      {report && (
        <div className="space-y-6">
          {/* DRE Gerencial */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                  <FileText className="w-4 h-4 text-blue-700" />
                  Demonstrativo Gerencial de Resultados —{' '}
                  {report.taxReport.settings.company.trade_name}
                </h3>
                <p className="text-xs text-slate-500 font-mono tabular-nums">
                  CNPJ {report.taxReport.settings.company.cnpj_formatted} ·{' '}
                  {formatDateBR(report.summary.period_start)} a{' '}
                  {formatDateBR(report.summary.period_end)}
                </p>
              </div>
              <span className="text-xs font-medium text-slate-600">
                {report.summary.modality === 'finance_only'
                  ? 'Modalidade Exclusivamente Financeira'
                  : 'Modalidade Integrada'}
              </span>
            </div>

            <div className="divide-y divide-slate-100 text-sm">
              {[
                ['Faturamento Bruto (Vendas Concluídas)', formatCurrency(report.summary.faturamento_bruto_cents), 'text-slate-900'],
                ['(-) Descontos Comerciais Concedidos', formatCurrency(-report.summary.descontos_comerciais_cents), 'text-amber-700'],
                ['(-) Estornos Registrados no Período', formatCurrency(-report.summary.estornos_periodo_cents), 'text-red-600'],
                ['(=) Faturamento após Descontos e Estornos', formatCurrency(report.summary.faturamento_liquido_cents), 'text-blue-800 font-semibold'],
                ['(-) Custo das Mercadorias Vendidas (CMV)', fmtNullable(report.summary.cmv_cents, true), 'text-slate-700'],
                ['(=) Lucro Bruto', fmtNullable(report.summary.lucro_bruto_cents), 'text-emerald-700 font-semibold'],
                ['(+) Outras Receitas Operacionais', formatCurrency(report.summary.outras_receitas_cents), 'text-emerald-700'],
                ['(-) Despesas Operacionais Pagas', formatCurrency(-report.summary.despesas_operacionais_cents), 'text-red-600'],
                ['(-) Taxas de Cartão / Meio de Pagamento', formatCurrency(-report.summary.taxas_pagamento_cents), 'text-red-600'],
                ['(-) Perdas, Avarias e Vencimentos de Estoque', formatCurrency(-report.summary.perdas_estoque_cents), 'text-red-600'],
                ['(-) Impostos Estimados (Gerencial)', formatCurrency(-report.summary.impostos_estimados_cents), 'text-red-600'],
                [
                  '(=) Resultado Líquido Estimado',
                  fmtNullable(report.summary.resultado_liquido_estimado_cents),
                  report.summary.resultado_liquido_estimado_cents === null
                    ? 'text-slate-600 font-semibold'
                    : report.summary.resultado_liquido_estimado_cents >= 0
                      ? 'text-emerald-700 font-bold text-base'
                      : 'text-red-600 font-bold text-base',
                ],
                [
                  'Margem Líquida Estimada',
                  report.summary.margem_liquida_percent === null
                    ? 'Não disponível'
                    : `${report.summary.margem_liquida_percent.toFixed(2).replace('.', ',')}%`,
                  'text-slate-900 font-semibold',
                ],
              ].map(([label, formatted, cls], idx) => (
                <div key={idx} className="flex items-center justify-between py-2.5">
                  <span className="text-slate-700">{label}</span>
                  <span className={`font-mono tabular-nums ${cls}`}>{formatted}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Tax Breakdown */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
            <h3 className="text-base font-semibold text-slate-900">
              Relatório de Estimativas Tributárias
            </h3>
            <p className="text-xs text-slate-500">{report.taxReport.disclaimer}</p>
            <table className="w-full text-xs mt-2">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="text-left py-2">Regra / Origem</th>
                  <th className="text-right py-2">Alíquota</th>
                  <th className="text-right py-2">Registros</th>
                  <th className="text-right py-2">Base</th>
                  <th className="text-right py-2">Imposto Estimado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {report.taxReport.by_rule.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 text-center text-slate-500">
                      Sem estimativas tributárias registradas no período.
                    </td>
                  </tr>
                ) : (
                  report.taxReport.by_rule.map((r) => (
                    <tr key={`${r.tax_rule_name}-${r.tax_rate_bps}`}>
                      <td className="py-2 text-slate-800 font-medium">{r.tax_rule_name}</td>
                      <td className="py-2 text-right font-mono tabular-nums">
                        {formatPercentFromBps(r.tax_rate_bps)}
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums">{r.sales_count}</td>
                      <td className="py-2 text-right font-mono tabular-nums">
                        {formatCurrency(r.base_revenue_cents)}
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums font-semibold text-blue-700">
                        {formatCurrency(r.estimated_tax_cents)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
