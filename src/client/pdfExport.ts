import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { formatCurrency, formatDateBR, formatPercentFromBps } from '../shared/formatters.ts';
import type { CompanySettings, FinancialSummary, TaxRegime } from '../shared/types.ts';

interface ExportReportPayload {
  settings: CompanySettings;
  summary: FinancialSummary;
  taxReport: {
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
    sku: string;
    name: string;
    cost_price_cents: number;
    sale_price_cents: number;
    tax_est_cents: number;
    net_margin_cents: number;
    margin_percent: number;
  }[];
}

const REGIME_LABELS: Record<TaxRegime, string> = {
  simples_nacional: 'Simples Nacional',
  lucro_presumido: 'Lucro Presumido',
  personalizado: 'Personalizado',
};

function fmtNullableCurrency(val: number | null): string {
  return val === null ? 'Não disponível' : formatCurrency(val);
}

export function generateFinancialPdf(data: ExportReportPayload): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const { settings, summary, taxReport, margins } = data;
  const modalityLabel =
    settings.company.modality === 'finance_only'
      ? 'Gestão Exclusivamente Financeira'
      : 'Gestão Integrada (Estoque + Vendas + Finanças)';

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(30, 58, 138);
  doc.text('StockControl — Relatório Gerencial e Tributário', 14, 18);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `${settings.company.trade_name} · CNPJ: ${settings.company.cnpj_formatted} · Período: ${formatDateBR(summary.period_start)} a ${formatDateBR(summary.period_end)}`,
    14,
    25,
  );
  doc.text(
    `Modalidade: ${modalityLabel} · Regime: ${REGIME_LABELS[settings.tax_regime]} · Emitido em ${formatDateBR(new Date().toISOString())}`,
    14,
    30,
  );

  autoTable(doc, {
    startY: 36,
    head: [['Indicador Econômico e Financeiro', 'Valor']],
    body: [
      ['Vendas Concluídas no Período', String(summary.total_sales_count)],
      ['Ticket Médio', formatCurrency(summary.ticket_medio_cents)],
      ['Vendas Canceladas no Período', String(summary.cancelled_sales_count)],
      ['Faturamento Bruto (antes dos descontos)', formatCurrency(summary.faturamento_bruto_cents)],
      ['Descontos Comerciais Concedidos', formatCurrency(summary.descontos_comerciais_cents)],
      ['Estornos Registrados no Período', formatCurrency(summary.estornos_periodo_cents)],
      ['Faturamento após Descontos e Estornos', formatCurrency(summary.faturamento_liquido_cents)],
      ['Receitas Efetivamente Recebidas (Caixa + Liquidações)', formatCurrency(summary.receitas_recebidas_cents)],
      ['Outras Receitas Operacionais', formatCurrency(summary.outras_receitas_cents)],
      ['CMV (Custo das Mercadorias Vendidas)', fmtNullableCurrency(summary.cmv_cents)],
      ['Lucro Bruto', fmtNullableCurrency(summary.lucro_bruto_cents)],
      ['Despesas Operacionais Pagas', formatCurrency(summary.despesas_operacionais_cents)],
      ['Taxas de Cartão / Meio de Pagamento', formatCurrency(summary.taxas_pagamento_cents)],
      ['Perdas, Avarias e Vencimentos de Estoque', formatCurrency(summary.perdas_estoque_cents)],
      ['Impostos Estimados (Gerencial)', formatCurrency(summary.impostos_estimados_cents)],
      ['Resultado Líquido Estimado', fmtNullableCurrency(summary.resultado_liquido_estimado_cents)],
      [
        'Margem Líquida Estimada',
        summary.margem_liquida_percent === null
          ? 'Não disponível'
          : `${summary.margem_liquida_percent.toFixed(2).replace('.', ',')}%`,
      ],
      ['Fluxo de Caixa - Entradas Recebidas', formatCurrency(summary.fluxo_caixa_entradas_cents)],
      ['Fluxo de Caixa - Saídas Pagas', formatCurrency(summary.fluxo_caixa_saidas_cents)],
      ['Fluxo de Caixa - Saldo do Período', formatCurrency(summary.fluxo_caixa_saldo_cents)],
      ['Saldo Financeiro Acumulado', formatCurrency(summary.saldo_financeiro_cents)],
      ['Recebíveis Pendentes (Cartões D+N)', formatCurrency(summary.recebiveis_pendentes_cents)],
      ['Contas a Pagar Pendentes', formatCurrency(summary.pagaveis_pendentes_cents)],
    ],
    theme: 'grid',
    headStyles: { fillColor: [30, 58, 138], textColor: 255, fontSize: 9 },
    styles: { fontSize: 8.5, cellPadding: 2.3 },
    columnStyles: { 1: { halign: 'right', fontStyle: 'bold' } },
  });

  const afterSummaryY =
    (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 150;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text('Estimativa Tributária por Regra (Gerencial)', 14, afterSummaryY + 10);

  autoTable(doc, {
    startY: afterSummaryY + 14,
    head: [['Regra Tributária', 'Alíquota', 'Registros', 'Base de Cálculo', 'Imposto Estimado']],
    body:
      taxReport.by_rule.length > 0
        ? taxReport.by_rule.map((r) => [
            r.tax_rule_name,
            formatPercentFromBps(r.tax_rate_bps),
            String(r.sales_count),
            formatCurrency(r.base_revenue_cents),
            formatCurrency(r.estimated_tax_cents),
          ])
        : [['Sem registros tributários no período selecionado', '—', '0', 'R$ 0,00', 'R$ 0,00']],
    theme: 'grid',
    headStyles: { fillColor: [30, 41, 59], textColor: 255, fontSize: 8.5 },
    styles: { fontSize: 8, cellPadding: 2.2 },
    columnStyles: {
      1: { halign: 'right' },
      2: { halign: 'right' },
      3: { halign: 'right' },
      4: { halign: 'right' },
    },
  });

  const afterTaxY =
    (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 210;
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text(taxReport.disclaimer, 14, afterTaxY + 6, { maxWidth: 182 });

  if (margins.length > 0 && settings.company.modality === 'integrated') {
    doc.addPage();
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text('Margem de Lucro Estimada por Produto', 14, 18);

    autoTable(doc, {
      startY: 22,
      head: [['SKU', 'Produto', 'Custo', 'Venda', 'Imposto Est.', 'Lucro Líq.', 'Margem %']],
      body: margins.map((m) => [
        m.sku,
        m.name,
        formatCurrency(m.cost_price_cents),
        formatCurrency(m.sale_price_cents),
        formatCurrency(m.tax_est_cents),
        formatCurrency(m.net_margin_cents),
        `${m.margin_percent.toFixed(2).replace('.', ',')}%`,
      ]),
      theme: 'grid',
      headStyles: { fillColor: [30, 58, 138], textColor: 255, fontSize: 8.5 },
      styles: { fontSize: 8, cellPadding: 2 },
      columnStyles: {
        2: { halign: 'right' },
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'right' },
        6: { halign: 'right' },
      },
    });
  }

  doc.save(`stockcontrol-relatorio-${summary.period_start}-${summary.period_end}.pdf`);
}
