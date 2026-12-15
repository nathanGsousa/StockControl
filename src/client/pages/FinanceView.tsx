import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Landmark,
  Percent,
  Plus,
  Receipt,
  TrendingUp,
  Upload,
} from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile } from '../api.ts';
import {
  formatCurrency,
  formatDateBR,
  formatPercentFromBps,
  parseMoneyInputToCents,
  todayIsoDate,
} from '../../shared/formatters.ts';
import { hasPermission, PERMISSIONS } from '../../shared/permissions.ts';
import type {
  AccountPayable,
  AccountReceivable,
  CompanySettings,
  CsvImportPreviewRow,
  FinancialCategory,
  FinancialSummary,
  FinancialTransaction,
  ImportHistory,
  PaymentMethod,
  Supplier,
  TaxEstimate,
  TaxRule,
  TransactionOrigin,
  UserPublic,
} from '../../shared/types.ts';

type FinanceTab =
  | 'receitas'
  | 'despesas'
  | 'fluxo'
  | 'pagar'
  | 'receber'
  | 'impostos'
  | 'importar';

const ORIGIN_LABELS: Record<TransactionOrigin, string> = {
  pdv_interno: 'PDV Interno',
  sistema_externo: 'Sistema Externo',
  importacao_csv: 'Importação CSV',
  manual: 'Lançamento Manual',
  liquidacao_recebivel: 'Liquidação D+N',
  pagamento_conta: 'Pagamento Conta',
  estorno: 'Estorno',
};

function fmtNullable(val: number | null): string {
  return val === null ? 'Não disponível' : formatCurrency(val);
}

function renderTransactionResponsible(tx: FinancialTransaction) {
  const isSaleLinked = tx.sale_id !== null && Boolean(tx.sale_operator_name);
  const primaryName = isSaleLinked ? tx.sale_operator_name : tx.created_by_name;
  const primaryUsername = isSaleLinked ? tx.sale_operator_username : tx.created_by_username;
  const primaryRoleSlug = isSaleLinked ? tx.sale_operator_role_slug : tx.created_by_role_slug;
  const primaryRoleName = isSaleLinked ? tx.sale_operator_role_name : tx.created_by_role_name;

  const isCashier = primaryRoleSlug === 'cashier';
  const differentActor =
    isSaleLinked &&
    tx.created_by_name &&
    tx.sale_operator_username &&
    tx.created_by_username !== tx.sale_operator_username;

  return (
    <div className="leading-tight">
      <div className="text-slate-800 font-medium">
        {primaryName || '—'}
        {primaryUsername && (
          <span className="ml-1 font-mono text-[11px] font-normal text-slate-400">
            @{primaryUsername}
          </span>
        )}
      </div>
      {primaryRoleName && (
        <div
          className={`text-[11px] font-medium ${
            isCashier ? 'text-blue-700' : 'text-slate-500'
          }`}
        >
          {primaryRoleName}
        </div>
      )}
      {differentActor && (
        <div className="text-[10px] text-slate-400">
          Lançado por {tx.created_by_name}
        </div>
      )}
    </div>
  );
}

export function FinanceView({
  user,
  onToast,
}: {
  user: UserPublic;
  onToast: (type: 'success' | 'warning' | 'error', msg: string) => void;
}) {
  const canDetailed = hasPermission(user.permissions, PERMISSIONS.FINANCE_READ_DETAILED);
  const canWrite = hasPermission(user.permissions, PERMISSIONS.FINANCE_WRITE);
  const canImport = hasPermission(user.permissions, PERMISSIONS.FINANCE_IMPORT);
  const canConfigTax = hasPermission(user.permissions, PERMISSIONS.TAXES_CONFIGURE);

  const [tab, setTab] = useState<FinanceTab>(() => (canDetailed ? 'receitas' : 'impostos'));
  const [period, setPeriod] = useState<'monthly' | 'quarter' | 'annual'>('monthly');
  const [summary, setSummary] = useState<FinancialSummary | null>(null);
  const [transactions, setTransactions] = useState<FinancialTransaction[]>([]);
  const [categories, setCategories] = useState<FinancialCategory[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);
  const [payables, setPayables] = useState<AccountPayable[]>([]);
  const [receivables, setReceivables] = useState<AccountReceivable[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [margins, setMargins] = useState<
    {
      id: number;
      sku: string;
      name: string;
      cost_price_cents: number;
      sale_price_cents: number;
      tax_rule_name: string;
      tax_est_cents: number;
      gross_margin_cents: number;
      net_margin_cents: number;
      margin_percent: number;
    }[]
  >([]);
  const [taxReport, setTaxReport] = useState<{
    settings: CompanySettings;
    by_rule: {
      tax_rule_name: string;
      tax_rate_bps: number;
      sales_count: number;
      base_revenue_cents: number;
      estimated_tax_cents: number;
    }[];
    history: TaxEstimate[];
    rules: TaxRule[];
    disclaimer: string;
  } | null>(null);

  // Manual Revenue & Expense Forms
  const [revDesc, setRevDesc] = useState('');
  const [revCat, setRevCat] = useState('Outras Receitas');
  const [revVal, setRevVal] = useState('');
  const [revDate, setRevDate] = useState(todayIsoDate());

  const [expDesc, setExpDesc] = useState('');
  const [expCat, setExpCat] = useState('Operacional');
  const [expVal, setExpVal] = useState('');
  const [expDate, setExpDate] = useState(todayIsoDate());

  // External Sale Form
  const [extRef, setExtRef] = useState('');
  const [extDesc, setExtDesc] = useState('');
  const [extPmId, setExtPmId] = useState<number>(0);
  const [extGross, setExtGross] = useState('');
  const [extDiscount, setExtDiscount] = useState('');
  const [extCmv, setExtCmv] = useState('');
  const [extTax, setExtTax] = useState('');
  const [extDate, setExtDate] = useState(todayIsoDate());

  // Payables Form
  const [payDesc, setPayDesc] = useState('');
  const [paySupId, setPaySupId] = useState<number>(0);
  const [payCat, setPayCat] = useState('Fornecedores');
  const [payVal, setPayVal] = useState('');
  const [payDue, setPayDue] = useState(todayIsoDate());

  // Tax Rules & Manual Tax Estimate Form
  const [taxName, setTaxName] = useState('');
  const [taxIcms, setTaxIcms] = useState('1,25');
  const [taxPis, setTaxPis] = useState('0,65');
  const [taxCofins, setTaxCofins] = useState('1,10');
  const [taxExtra, setTaxExtra] = useState('0,00');

  const [estRuleName, setEstRuleName] = useState('Apuração Gerencial Externa');
  const [estBaseVal, setEstBaseVal] = useState('');
  const [estTaxVal, setEstTaxVal] = useState('');
  const [estDate, setEstDate] = useState(todayIsoDate());

  // CSV / XLSX Import State
  const [csvFilename, setCsvFilename] = useState('importacao_financeira.xlsx');
  const [csvSourceSystem, setCsvSourceSystem] = useState('Planilha Excel / ERP Externo');
  const [csvText, setCsvText] = useState('');
  const [csvFileBase64, setCsvFileBase64] = useState<string | null>(null);
  const [csvPreview, setCsvPreview] = useState<{
    rows: CsvImportPreviewRow[];
    counts: { total: number; valid: number; duplicate: number; error: number };
  } | null>(null);
  const [importHistory, setImportHistory] = useState<ImportHistory[]>([]);

  const loadFinance = useCallback(async () => {
    try {
      const [sumRes, taxRes, pmRes, catRes] = await Promise.all([
        apiRequest<{ summary: FinancialSummary }>(`/api/finance/summary?period=${period}`),
        apiRequest<NonNullable<typeof taxReport>>(`/api/taxes?period=${period}`),
        apiRequest<{ paymentMethods: PaymentMethod[] }>('/api/payment-methods'),
        apiRequest<{ categories: FinancialCategory[] }>('/api/finance/categories'),
      ]);
      setSummary(sumRes.summary);
      setTaxReport(taxRes);
      const activePms = pmRes.paymentMethods.filter((p) => p.active);
      setPaymentMethods(activePms);
      setExtPmId((prev) => prev || activePms[0]?.id || 0);
      setCategories(catRes.categories);

      if (canDetailed) {
        const requests: Promise<unknown>[] = [
          apiRequest<{ transactions: FinancialTransaction[] }>(
            `/api/finance/transactions?period=${period}`,
          ),
          apiRequest<{ payables: AccountPayable[] }>('/api/finance/payables'),
          apiRequest<{ receivables: AccountReceivable[] }>('/api/finance/receivables'),
          apiRequest<{ suppliers: Supplier[] }>('/api/suppliers'),
        ];
        if (user.company_modality === 'integrated') {
          requests.push(apiRequest<{ margins: typeof margins }>('/api/finance/margins'));
        }
        if (canImport) {
          requests.push(apiRequest<{ history: ImportHistory[] }>('/api/finance/import/history'));
        }

        const results = await Promise.all(requests);
        setTransactions((results[0] as { transactions: FinancialTransaction[] }).transactions);
        setPayables((results[1] as { payables: AccountPayable[] }).payables);
        setReceivables((results[2] as { receivables: AccountReceivable[] }).receivables);
        setSuppliers((results[3] as { suppliers: Supplier[] }).suppliers);

        let idx = 4;
        if (user.company_modality === 'integrated') {
          setMargins((results[idx++] as { margins: typeof margins }).margins);
        } else {
          setMargins([]);
        }
        if (canImport) {
          setImportHistory((results[idx] as { history: ImportHistory[] }).history);
        }
      }
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  }, [canDetailed, canImport, period, user.company_modality, onToast]);

  useEffect(() => {
    loadFinance();
  }, [loadFinance]);

  const revenues = transactions.filter((t) => t.transaction_type === 'receita');
  const expenses = transactions.filter((t) => t.transaction_type === 'despesa');
  const revenueCats = categories.filter((c) => c.transaction_type === 'receita');
  const expenseCats = categories.filter((c) => c.transaction_type === 'despesa');

  const handleAddRevenue = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/finance/revenues', {
        method: 'POST',
        body: JSON.stringify({
          description: revDesc,
          category: revCat,
          amount_cents: parseMoneyInputToCents(revVal),
          operation_date: revDate,
        }),
      });
      setRevDesc('');
      setRevVal('');
      onToast('success', 'Receita lançada com sucesso.');
      await loadFinance();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleAddExternalSale = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const cmvTrim = extCmv.trim();
      const taxTrim = extTax.trim();
      await apiRequest('/api/finance/external-sales', {
        method: 'POST',
        body: JSON.stringify({
          external_ref: extRef,
          description: extDesc || undefined,
          payment_method_id: extPmId,
          gross_cents: parseMoneyInputToCents(extGross),
          discount_cents: extDiscount.trim() ? parseMoneyInputToCents(extDiscount) : 0,
          cmv_cents: cmvTrim ? parseMoneyInputToCents(cmvTrim) : null,
          tax_estimated_cents: taxTrim ? parseMoneyInputToCents(taxTrim) : null,
          operation_date: extDate,
        }),
      });
      setExtRef('');
      setExtDesc('');
      setExtGross('');
      setExtDiscount('');
      setExtCmv('');
      setExtTax('');
      onToast('success', 'Venda externa registrada sem alterar estoque interno.');
      await loadFinance();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleAddExpense = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/finance/expenses', {
        method: 'POST',
        body: JSON.stringify({
          description: expDesc,
          category: expCat,
          amount_cents: parseMoneyInputToCents(expVal),
          operation_date: expDate,
        }),
      });
      setExpDesc('');
      setExpVal('');
      onToast('success', 'Despesa operacional registrada.');
      await loadFinance();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleAddPayable = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/finance/payables', {
        method: 'POST',
        body: JSON.stringify({
          description: payDesc,
          supplier_id: paySupId || null,
          category: payCat,
          amount_cents: parseMoneyInputToCents(payVal),
          due_date: payDue,
        }),
      });
      setPayDesc('');
      setPayVal('');
      onToast('success', 'Conta a pagar agendada.');
      await loadFinance();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handlePayPayable = async (id: number) => {
    try {
      await apiRequest(`/api/finance/payables/${id}/pay`, { method: 'POST' });
      onToast('success', 'Conta paga e lançada no fluxo de caixa.');
      await loadFinance();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleSettleReceivable = async (id: number) => {
    try {
      await apiRequest(`/api/finance/receivables/${id}/settle`, { method: 'POST' });
      onToast('success', 'Recebível liquidado no fluxo de caixa.');
      await loadFinance();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleSettleDueCards = async () => {
    try {
      const res = await apiRequest<{ settledCount: number }>('/api/finance/receivables/settle-due', {
        method: 'POST',
      });
      onToast('success', `${res.settledCount} recebível(is) vencido(s) liquidado(s).`);
      await loadFinance();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleAddTaxRule = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/taxes/rules', {
        method: 'POST',
        body: JSON.stringify({
          name: taxName,
          icms_bps: parseMoneyInputToCents(taxIcms),
          pis_bps: parseMoneyInputToCents(taxPis),
          cofins_bps: parseMoneyInputToCents(taxCofins),
          extra_bps: parseMoneyInputToCents(taxExtra),
        }),
      });
      setTaxName('');
      onToast('success', 'Regra tributária cadastrada.');
      await loadFinance();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleAddTaxEstimate = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const baseCents = parseMoneyInputToCents(estBaseVal);
      const taxCents = parseMoneyInputToCents(estTaxVal);
      const rateBps = baseCents > 0 ? Math.round((taxCents * 10000) / baseCents) : 0;
      await apiRequest('/api/taxes/estimates', {
        method: 'POST',
        body: JSON.stringify({
          tax_rule_name: estRuleName,
          base_amount_cents: baseCents,
          estimated_tax_cents: taxCents,
          tax_rate_bps: rateBps,
          reference_date: estDate,
        }),
      });
      setEstBaseVal('');
      setEstTaxVal('');
      onToast('success', 'Estimativa tributária gerencial registrada.');
      await loadFinance();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleCsvFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCsvFilename(file.name);
    setCsvPreview(null);
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
      const reader = new FileReader();
      reader.onload = () => {
        setCsvFileBase64(String(reader.result || ''));
        setCsvText('');
      };
      reader.readAsDataURL(file);
    } else {
      const text = await file.text();
      setCsvFileBase64(null);
      setCsvText(text);
    }
    e.target.value = '';
  };

  const handlePreviewCsv = async () => {
    try {
      const res = await apiRequest<{
        rows: CsvImportPreviewRow[];
        counts: { total: number; valid: number; duplicate: number; error: number };
      }>('/api/finance/import/preview', {
        method: 'POST',
        body: JSON.stringify({
          filename: csvFilename,
          csv_text: csvFileBase64 ? undefined : csvText,
          file_base64: csvFileBase64 || undefined,
        }),
      });
      setCsvPreview(res);
      onToast(
        'success',
        `Pré-visualização: ${res.counts.valid} válido(s), ${res.counts.duplicate} duplicado(s), ${res.counts.error} erro(s).`,
      );
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleCommitCsv = async () => {
    try {
      const res = await apiRequest<{
        counts: { total: number; imported: number; duplicate: number; error: number };
      }>('/api/finance/import/commit', {
        method: 'POST',
        body: JSON.stringify({
          filename: csvFilename,
          source_system: csvSourceSystem,
          csv_text: csvFileBase64 ? undefined : csvText,
          file_base64: csvFileBase64 || undefined,
        }),
      });
      setCsvPreview(null);
      onToast(
        res.counts.imported > 0 ? 'success' : 'warning',
        `Importação finalizada: ${res.counts.imported} importado(s), ${res.counts.duplicate} duplicado(s) ignorado(s).`,
      );
      await loadFinance();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleDownloadTemplate = async (format: 'csv' | 'xlsx') => {
    try {
      await downloadAuthenticatedFile(
        `/api/import/template?type=financeiro&format=${format}`,
        `modelo-financeiro-stockcontrol.${format}`,
      );
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const tabs: { id: FinanceTab; label: string; visible: boolean }[] = [
    { id: 'receitas', label: 'Receitas e Vendas Externas', visible: canDetailed },
    { id: 'despesas', label: 'Despesas', visible: canDetailed },
    { id: 'fluxo', label: 'Fluxo de Caixa', visible: canDetailed },
    { id: 'pagar', label: 'Contas a Pagar', visible: canDetailed },
    { id: 'receber', label: 'Contas a Receber', visible: canDetailed },
    { id: 'impostos', label: 'Impostos e Margens', visible: true },
    { id: 'importar', label: 'Importação CSV / XLSX', visible: canDetailed && canImport },
  ];

  return (
    <div className="space-y-5">
      {/* Sub-navigation + Period Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 bg-white border border-slate-200 rounded-xl p-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {tabs
            .filter((t) => t.visible)
            .map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
                  tab === t.id ? 'bg-white text-blue-800 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {t.label}
              </button>
            ))}
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          {(
            [
              ['monthly', '30 dias'],
              ['quarter', 'Trimestre'],
              ['annual', 'Anual'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => setPeriod(k)}
              className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                period === k ? 'bg-white text-blue-800 shadow-sm' : 'text-slate-600'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {/* Summary Strip */}
      {summary && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs text-slate-500">Faturamento Líquido</p>
            <p className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-1">
              {formatCurrency(summary.faturamento_liquido_cents)}
            </p>
            <p className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
              CMV: {fmtNullable(summary.cmv_cents)} · Lucro Bruto: {fmtNullable(summary.lucro_bruto_cents)}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs text-slate-500">Receitas Recebidas (Caixa)</p>
            <p className="text-xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
              {formatCurrency(summary.receitas_recebidas_cents)}
            </p>
            <p className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
              A receber (D+N): {formatCurrency(summary.recebiveis_pendentes_cents)}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs text-slate-500">Fluxo de Caixa do Período</p>
            <p
              className={`text-xl font-bold font-mono tabular-nums mt-1 ${
                summary.fluxo_caixa_saldo_cents >= 0 ? 'text-blue-800' : 'text-red-600'
              }`}
            >
              {formatCurrency(summary.fluxo_caixa_saldo_cents)}
            </p>
            <p className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
              Entradas {formatCurrency(summary.fluxo_caixa_entradas_cents)} · Saídas{' '}
              {formatCurrency(summary.fluxo_caixa_saidas_cents)}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs text-slate-500">Resultado Líquido Estimado</p>
            <p
              className={`text-xl font-bold font-mono tabular-nums mt-1 ${
                summary.resultado_liquido_estimado_cents === null
                  ? 'text-slate-600'
                  : summary.resultado_liquido_estimado_cents >= 0
                    ? 'text-emerald-700'
                    : 'text-red-600'
              }`}
            >
              {fmtNullable(summary.resultado_liquido_estimado_cents)}
            </p>
            <p className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
              Impostos est.: {formatCurrency(summary.impostos_estimados_cents)} · Taxas:{' '}
              {formatCurrency(summary.taxas_pagamento_cents)}
            </p>
          </div>
        </div>
      )}

      {!canDetailed && tab !== 'impostos' && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 text-sm text-slate-600">
          Seu perfil possui acesso apenas ao resumo financeiro e estimativas tributárias.
        </div>
      )}

      {/* TAB: RECEITAS & VENDAS EXTERNAS */}
      {tab === 'receitas' && canDetailed && (
        <div className="space-y-6">
          {canWrite && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Manual Revenue */}
              <form
                onSubmit={handleAddRevenue}
                className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900">Lançar Receita Manual</h3>
                  <Landmark className="w-4 h-4 text-emerald-600" />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <input
                    type="text"
                    required
                    value={revDesc}
                    onChange={(e) => setRevDesc(e.target.value)}
                    placeholder="Descrição da receita"
                    className="rounded-lg border border-slate-300 px-3 py-2"
                  />
                  <select
                    value={revCat}
                    onChange={(e) => setRevCat(e.target.value)}
                    className="rounded-lg border border-slate-300 px-3 py-2"
                  >
                    {revenueCats.map((c) => (
                      <option key={c.id} value={c.name}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    required
                    value={revVal}
                    onChange={(e) => setRevVal(e.target.value)}
                    placeholder="Valor R$ (ex.: 150,00)"
                    className="rounded-lg border border-slate-300 px-3 py-2 font-mono tabular-nums"
                  />
                  <input
                    type="date"
                    required
                    value={revDate}
                    onChange={(e) => setRevDate(e.target.value)}
                    className="rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Registrar Receita
                </button>
              </form>

              {/* External Sale Form (no stock mutation) */}
              <form
                onSubmit={handleAddExternalSale}
                className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
              >
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Registrar Venda Externa (Sem Alterar Estoque)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Ideal para vendas importadas manualmente de ERP, e-commerce ou PDV externo
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                  <input
                    type="text"
                    required
                    value={extRef}
                    onChange={(e) => setExtRef(e.target.value)}
                    placeholder="Ref. Externa (ex.: NF-402)"
                    className="rounded-lg border border-slate-300 px-2.5 py-2 font-mono"
                  />
                  <input
                    type="text"
                    value={extDesc}
                    onChange={(e) => setExtDesc(e.target.value)}
                    placeholder="Descrição / Cliente"
                    className="rounded-lg border border-slate-300 px-2.5 py-2"
                  />
                  <select
                    value={extPmId}
                    onChange={(e) => setExtPmId(Number(e.target.value))}
                    className="rounded-lg border border-slate-300 px-2.5 py-2"
                  >
                    {paymentMethods.map((pm) => (
                      <option key={pm.id} value={pm.id}>
                        {pm.name} (D+{pm.settlement_days})
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    required
                    value={extGross}
                    onChange={(e) => setExtGross(e.target.value)}
                    placeholder="Valor Bruto R$"
                    className="rounded-lg border border-slate-300 px-2.5 py-2 font-mono tabular-nums"
                  />
                  <input
                    type="text"
                    value={extDiscount}
                    onChange={(e) => setExtDiscount(e.target.value)}
                    placeholder="Desconto R$ (opc.)"
                    className="rounded-lg border border-slate-300 px-2.5 py-2 font-mono tabular-nums"
                  />
                  <input
                    type="date"
                    required
                    value={extDate}
                    onChange={(e) => setExtDate(e.target.value)}
                    className="rounded-lg border border-slate-300 px-2.5 py-2 font-mono"
                  />
                  <input
                    type="text"
                    value={extCmv}
                    onChange={(e) => setExtCmv(e.target.value)}
                    placeholder="CMV R$ (opcional)"
                    className="rounded-lg border border-slate-300 px-2.5 py-2 font-mono tabular-nums"
                  />
                  <input
                    type="text"
                    value={extTax}
                    onChange={(e) => setExtTax(e.target.value)}
                    placeholder="Imposto Est. R$ (opc.)"
                    className="rounded-lg border border-slate-300 px-2.5 py-2 font-mono tabular-nums"
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Lançar Venda Externa
                  </button>
                </div>
              </form>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h3 className="text-base font-semibold text-slate-900">
              Receitas e Entradas do Período ({revenues.length})
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="text-left py-2">Data</th>
                    <th className="text-left py-2">Origem</th>
                    <th className="text-left py-2">Descrição</th>
                    <th className="text-left py-2">Responsável / Caixa</th>
                    <th className="text-left py-2">Pagamento</th>
                    <th className="text-right py-2">Bruto</th>
                    <th className="text-right py-2">Taxa</th>
                    <th className="text-right py-2">Líquido</th>
                    <th className="text-right py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {revenues.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-6 text-center text-slate-500">
                        Nenhuma receita registrada no período selecionado.
                      </td>
                    </tr>
                  ) : (
                    revenues.map((r) => (
                      <tr key={r.id} className="hover:bg-slate-50">
                        <td className="py-2 font-mono tabular-nums text-slate-500">
                          {formatDateBR(r.operation_date)}
                        </td>
                        <td className="py-2 text-slate-600">{ORIGIN_LABELS[r.origin]}</td>
                        <td className="py-2 text-slate-900">
                          {r.description}
                          {r.external_ref && (
                            <span className="ml-1.5 font-mono text-[11px] text-slate-400">
                              [{r.external_ref}]
                            </span>
                          )}
                        </td>
                        <td className="py-2">{renderTransactionResponsible(r)}</td>
                        <td className="py-2 text-slate-600">{r.payment_method_name || '—'}</td>
                        <td className="py-2 text-right font-mono tabular-nums text-slate-600">
                          {formatCurrency(r.amount_cents)}
                        </td>
                        <td className="py-2 text-right font-mono tabular-nums text-slate-500">
                          {formatCurrency(r.fee_cents)}
                        </td>
                        <td
                          className={`py-2 text-right font-mono tabular-nums font-semibold ${
                            r.net_amount_cents < 0 ? 'text-red-600' : 'text-emerald-700'
                          }`}
                        >
                          {formatCurrency(r.net_amount_cents)}
                        </td>
                        <td className="py-2 text-right capitalize text-slate-600">{r.status}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB: DESPESAS */}
      {tab === 'despesas' && canDetailed && (
        <div className="space-y-6">
          {canWrite && (
            <form
              onSubmit={handleAddExpense}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  Lançar Despesa Operacional
                </h3>
                <Receipt className="w-4 h-4 text-red-600" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-5 gap-2.5 text-xs">
                <input
                  type="text"
                  required
                  value={expDesc}
                  onChange={(e) => setExpDesc(e.target.value)}
                  placeholder="Descrição da despesa"
                  className="sm:col-span-2 rounded-lg border border-slate-300 px-3 py-2"
                />
                <select
                  value={expCat}
                  onChange={(e) => setExpCat(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2"
                >
                  {expenseCats.map((c) => (
                    <option key={c.id} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  required
                  value={expVal}
                  onChange={(e) => setExpVal(e.target.value)}
                  placeholder="Valor R$"
                  className="rounded-lg border border-slate-300 px-3 py-2 font-mono tabular-nums"
                />
                <div className="flex gap-2">
                  <input
                    type="date"
                    required
                    value={expDate}
                    onChange={(e) => setExpDate(e.target.value)}
                    className="flex-1 rounded-lg border border-slate-300 px-2.5 py-2 font-mono"
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Lançar
                  </button>
                </div>
              </div>
            </form>
          )}

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h3 className="text-base font-semibold text-slate-900">
              Despesas Registradas ({expenses.length})
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="text-left py-2">Data</th>
                    <th className="text-left py-2">Origem</th>
                    <th className="text-left py-2">Categoria</th>
                    <th className="text-left py-2">Descrição</th>
                    <th className="text-left py-2">Responsável</th>
                    <th className="text-right py-2">Valor</th>
                    <th className="text-right py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {expenses.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-slate-500">
                        Nenhuma despesa registrada no período.
                      </td>
                    </tr>
                  ) : (
                    expenses.map((ex) => (
                      <tr key={ex.id} className="hover:bg-slate-50">
                        <td className="py-2 font-mono tabular-nums text-slate-500">
                          {formatDateBR(ex.operation_date)}
                        </td>
                        <td className="py-2 text-slate-600">{ORIGIN_LABELS[ex.origin]}</td>
                        <td className="py-2 text-slate-600">{ex.category}</td>
                        <td className="py-2 text-slate-900">{ex.description}</td>
                        <td className="py-2">{renderTransactionResponsible(ex)}</td>
                        <td className="py-2 text-right font-mono tabular-nums font-semibold text-red-600">
                          -{formatCurrency(ex.amount_cents)}
                        </td>
                        <td className="py-2 text-right capitalize text-slate-600">{ex.status}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB: FLUXO DE CAIXA UNIFICADO */}
      {tab === 'fluxo' && canDetailed && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Livro de Fluxo de Caixa ({transactions.length} movimentações)
              </h3>
              <p className="text-xs text-slate-500">
                Consolidação cronológica de entradas liquidadas, saídas pagas e estornos (exclui
                suprimentos/sangrias internas)
              </p>
            </div>
            {summary && (
              <div className="text-xs font-mono tabular-nums text-slate-700">
                Entradas:{' '}
                <strong className="text-emerald-700">
                  {formatCurrency(summary.fluxo_caixa_entradas_cents)}
                </strong>{' '}
                · Saídas:{' '}
                <strong className="text-red-600">
                  {formatCurrency(summary.fluxo_caixa_saidas_cents)}
                </strong>{' '}
                · Saldo:{' '}
                <strong className="text-blue-800">
                  {formatCurrency(summary.fluxo_caixa_saldo_cents)}
                </strong>
              </div>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="text-left py-2">Data</th>
                  <th className="text-left py-2">Tipo</th>
                  <th className="text-left py-2">Origem</th>
                  <th className="text-left py-2">Categoria</th>
                  <th className="text-left py-2">Descrição</th>
                  <th className="text-left py-2">Responsável / Caixa</th>
                  <th className="text-right py-2">Impacto no Caixa</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {transactions.map((tx) => {
                  const signedCents =
                    tx.transaction_type === 'despesa' ? -tx.amount_cents : tx.net_amount_cents;
                  return (
                    <tr key={tx.id} className="hover:bg-slate-50">
                      <td className="py-2 font-mono tabular-nums text-slate-500">
                        {formatDateBR(tx.operation_date)}
                      </td>
                      <td className="py-2 font-medium capitalize">
                        {tx.transaction_type === 'receita' ? 'Entrada' : 'Saída'}
                      </td>
                      <td className="py-2 text-slate-600">{ORIGIN_LABELS[tx.origin]}</td>
                      <td className="py-2 text-slate-600">{tx.category}</td>
                      <td className="py-2 text-slate-900">{tx.description}</td>
                      <td className="py-2">{renderTransactionResponsible(tx)}</td>
                      <td
                        className={`py-2 text-right font-mono tabular-nums font-semibold ${
                          signedCents >= 0 ? 'text-emerald-700' : 'text-red-600'
                        }`}
                      >
                        {formatCurrency(signedCents)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB: CONTAS A PAGAR */}
      {tab === 'pagar' && canDetailed && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <h3 className="text-base font-semibold text-slate-900">Contas a Pagar</h3>
          {canWrite && (
            <form
              onSubmit={handleAddPayable}
              className="grid grid-cols-1 sm:grid-cols-5 gap-2 pb-3 border-b border-slate-200 text-xs"
            >
              <input
                type="text"
                required
                value={payDesc}
                onChange={(e) => setPayDesc(e.target.value)}
                placeholder="Descrição da conta / boleto"
                className="sm:col-span-2 rounded-lg border border-slate-300 px-2.5 py-2"
              />
              <select
                value={paySupId}
                onChange={(e) => setPaySupId(Number(e.target.value))}
                className="rounded-lg border border-slate-300 px-2.5 py-2"
              >
                <option value={0}>Sem fornecedor</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <input
                type="text"
                required
                value={payVal}
                onChange={(e) => setPayVal(e.target.value)}
                placeholder="Valor R$"
                className="rounded-lg border border-slate-300 px-2.5 py-2 font-mono tabular-nums"
              />
              <div className="flex gap-2">
                <input
                  type="date"
                  required
                  value={payDue}
                  onChange={(e) => setPayDue(e.target.value)}
                  className="flex-1 rounded-lg border border-slate-300 px-2 py-2 font-mono"
                />
                <button
                  type="submit"
                  className="px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold whitespace-nowrap"
                >
                  Agendar
                </button>
              </div>
            </form>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="text-left py-2">Vencimento</th>
                  <th className="text-left py-2">Descrição</th>
                  <th className="text-left py-2">Fornecedor</th>
                  <th className="text-right py-2">Valor</th>
                  <th className="text-right py-2">Situação / Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {payables.map((ap) => (
                  <tr key={ap.id} className="hover:bg-slate-50">
                    <td className="py-2.5 font-mono tabular-nums">{formatDateBR(ap.due_date)}</td>
                    <td className="py-2.5 text-slate-900">{ap.description}</td>
                    <td className="py-2.5 text-slate-600">{ap.supplier_name || '—'}</td>
                    <td className="py-2.5 text-right font-mono tabular-nums font-semibold">
                      {formatCurrency(ap.amount_cents)}
                    </td>
                    <td className="py-2.5 text-right">
                      {ap.status === 'pendente' && canWrite ? (
                        <button
                          type="button"
                          onClick={() => handlePayPayable(ap.id)}
                          className="text-blue-700 font-semibold hover:underline"
                        >
                          Quitar Agora
                        </button>
                      ) : (
                        <span className="text-emerald-700 font-medium capitalize">{ap.status}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB: CONTAS A RECEBER */}
      {tab === 'receber' && canDetailed && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Contas a Receber (Cartões e Prazos D+N)
              </h3>
              <p className="text-xs text-slate-500">
                Vendas no cartão entram no faturamento na venda e no fluxo de caixa quando liquidadas
              </p>
            </div>
            {canWrite && (
              <button
                type="button"
                onClick={handleSettleDueCards}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
              >
                Liquidar Vencidos
              </button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="text-left py-2">Previsão</th>
                  <th className="text-left py-2">Descrição</th>
                  <th className="text-left py-2">Vendedor / Caixa</th>
                  <th className="text-right py-2">Bruto / Taxa</th>
                  <th className="text-right py-2">Líquido</th>
                  <th className="text-right py-2">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {receivables.map((ar) => (
                  <tr key={ar.id} className="hover:bg-slate-50">
                    <td className="py-2.5 font-mono tabular-nums">{formatDateBR(ar.due_date)}</td>
                    <td className="py-2.5 text-slate-900">{ar.description}</td>
                    <td className="py-2.5">
                      {ar.sale_operator_name ? (
                        <div className="leading-tight">
                          <div className="text-slate-800 font-medium">
                            {ar.sale_operator_name}
                            {ar.sale_operator_username && (
                              <span className="ml-1 font-mono text-[11px] font-normal text-slate-400">
                                @{ar.sale_operator_username}
                              </span>
                            )}
                          </div>
                          {ar.sale_operator_role_name && (
                            <div
                              className={`text-[11px] font-medium ${
                                ar.sale_operator_role_slug === 'cashier'
                                  ? 'text-blue-700'
                                  : 'text-slate-500'
                              }`}
                            >
                              {ar.sale_operator_role_name}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums text-slate-500">
                      {formatCurrency(ar.gross_amount_cents)} (-{formatCurrency(ar.fee_cents)})
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                      {formatCurrency(ar.net_amount_cents)}
                    </td>
                    <td className="py-2.5 text-right">
                      {ar.status === 'pendente' && canWrite ? (
                        <button
                          type="button"
                          onClick={() => handleSettleReceivable(ar.id)}
                          className="inline-flex items-center gap-1 text-emerald-700 font-semibold hover:underline"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Liquidar
                        </button>
                      ) : (
                        <span
                          className={
                            ar.status === 'recebido'
                              ? 'text-emerald-700 font-medium'
                              : 'text-red-600 font-medium'
                          }
                        >
                          {ar.status === 'recebido' ? 'Recebido' : 'Cancelado'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB: IMPOSTOS E MARGENS */}
      {tab === 'impostos' && taxReport && (
        <div className="space-y-5">
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-xs text-amber-900">
            <strong>Aviso Gerencial:</strong> {taxReport.disclaimer}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Percent className="w-4 h-4 text-blue-700" />
                <h3 className="text-base font-semibold text-slate-900">
                  Estimativas Tributárias Consolidadas
                </h3>
              </div>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="text-left py-2">Regra / Origem</th>
                    <th className="text-right py-2">Alíquota</th>
                    <th className="text-right py-2">Base</th>
                    <th className="text-right py-2">Imposto Est.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {taxReport.by_rule.map((r) => (
                    <tr key={`${r.tax_rule_name}-${r.tax_rate_bps}`}>
                      <td className="py-2 text-slate-800">{r.tax_rule_name}</td>
                      <td className="py-2 text-right font-mono tabular-nums">
                        {formatPercentFromBps(r.tax_rate_bps)}
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums">
                        {formatCurrency(r.base_revenue_cents)}
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums font-semibold text-blue-700">
                        {formatCurrency(r.estimated_tax_cents)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {canWrite && (
                <form onSubmit={handleAddTaxEstimate} className="pt-3 border-t border-slate-200 space-y-2">
                  <p className="text-xs font-semibold text-slate-900">
                    Lançar Estimativa Tributária Manual
                  </p>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <input
                      type="text"
                      required
                      value={estRuleName}
                      onChange={(e) => setEstRuleName(e.target.value)}
                      placeholder="Descrição / Guia"
                      className="rounded-lg border border-slate-300 px-2.5 py-1.5"
                    />
                    <input
                      type="date"
                      required
                      value={estDate}
                      onChange={(e) => setEstDate(e.target.value)}
                      className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                    />
                    <input
                      type="text"
                      required
                      value={estBaseVal}
                      onChange={(e) => setEstBaseVal(e.target.value)}
                      placeholder="Base R$"
                      className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono tabular-nums"
                    />
                    <input
                      type="text"
                      required
                      value={estTaxVal}
                      onChange={(e) => setEstTaxVal(e.target.value)}
                      placeholder="Imposto Est. R$"
                      className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono tabular-nums"
                    />
                  </div>
                  <button
                    type="submit"
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-semibold"
                  >
                    Registrar Estimativa
                  </button>
                </form>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <h3 className="text-base font-semibold text-slate-900">
                Regras Tributárias da Empresa
              </h3>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="text-left py-2">Nome da Regra</th>
                    <th className="text-right py-2">ICMS</th>
                    <th className="text-right py-2">PIS/COFINS</th>
                    <th className="text-right py-2">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {taxReport.rules.map((tr) => (
                    <tr key={tr.id}>
                      <td className="py-2 text-slate-800 font-medium">{tr.name}</td>
                      <td className="py-2 text-right font-mono tabular-nums">
                        {formatPercentFromBps(tr.icms_bps)}
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums">
                        {formatPercentFromBps(tr.pis_bps + tr.cofins_bps)}
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums font-semibold text-blue-700">
                        {formatPercentFromBps(tr.total_bps)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {canConfigTax && (
                <form onSubmit={handleAddTaxRule} className="pt-3 border-t border-slate-200 space-y-2">
                  <p className="text-xs font-semibold text-slate-900">Nova Regra Tributária (%)</p>
                  <input
                    type="text"
                    required
                    value={taxName}
                    onChange={(e) => setTaxName(e.target.value)}
                    placeholder="Ex.: Alíquota Específica"
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                  />
                  <div className="grid grid-cols-4 gap-2">
                    <input
                      type="text"
                      value={taxIcms}
                      onChange={(e) => setTaxIcms(e.target.value)}
                      placeholder="ICMS %"
                      className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs font-mono"
                    />
                    <input
                      type="text"
                      value={taxPis}
                      onChange={(e) => setTaxPis(e.target.value)}
                      placeholder="PIS %"
                      className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs font-mono"
                    />
                    <input
                      type="text"
                      value={taxCofins}
                      onChange={(e) => setTaxCofins(e.target.value)}
                      placeholder="COFINS %"
                      className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs font-mono"
                    />
                    <input
                      type="text"
                      value={taxExtra}
                      onChange={(e) => setTaxExtra(e.target.value)}
                      placeholder="Extra %"
                      className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs font-mono"
                    />
                  </div>
                  <button
                    type="submit"
                    className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
                  >
                    Cadastrar Alíquota
                  </button>
                </form>
              )}
            </div>
          </div>

          {user.company_modality === 'integrated' && margins.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex items-center gap-2 mb-4">
                <TrendingUp className="w-5 h-5 text-blue-700" />
                <h3 className="text-base font-semibold text-slate-900">
                  Margem de Lucro Estimada por Produto
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs text-slate-500">
                      <th className="text-left py-2">Produto</th>
                      <th className="text-right py-2">Custo</th>
                      <th className="text-right py-2">Venda</th>
                      <th className="text-right py-2">Imposto Est.</th>
                      <th className="text-right py-2">Lucro Líq.</th>
                      <th className="text-right py-2">Margem %</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {margins.map((m) => (
                      <tr key={m.id} className="hover:bg-slate-50">
                        <td className="py-2">
                          <span className="font-medium text-slate-900">{m.name}</span>
                          <span className="block text-xs text-slate-500">{m.tax_rule_name}</span>
                        </td>
                        <td className="py-2 text-right font-mono tabular-nums">
                          {formatCurrency(m.cost_price_cents)}
                        </td>
                        <td className="py-2 text-right font-mono tabular-nums font-semibold">
                          {formatCurrency(m.sale_price_cents)}
                        </td>
                        <td className="py-2 text-right font-mono tabular-nums text-slate-600">
                          {formatCurrency(m.tax_est_cents)}
                        </td>
                        <td
                          className={`py-2 text-right font-mono tabular-nums font-semibold ${
                            m.net_margin_cents >= 0 ? 'text-emerald-700' : 'text-red-600'
                          }`}
                        >
                          {formatCurrency(m.net_margin_cents)}
                        </td>
                        <td className="py-2 text-right font-mono tabular-nums font-semibold">
                          {m.margin_percent.toFixed(2).replace('.', ',')}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB: IMPORTACAO CSV / XLSX */}
      {tab === 'importar' && canDetailed && canImport && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-blue-700" />
                  Importação de Vendas, Receitas e Despesas via CSV ou XLSX
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Aceita planilhas Excel (.xlsx, .xls) e arquivos .csv com validação de colunas,
                  pré-visualização e bloqueio automático de registros duplicados
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleDownloadTemplate('xlsx')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-200 bg-blue-50 text-xs font-medium text-blue-800 hover:bg-blue-100 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  Modelo XLSX
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadTemplate('csv')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 text-blue-700" />
                  Modelo CSV
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Arquivo CSV ou Excel (.xlsx)</label>
                <label className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 py-2 cursor-pointer hover:bg-slate-50">
                  <Upload className="w-4 h-4 text-blue-700" />
                  <span className="truncate">{csvFilename}</span>
                  <input
                    type="file"
                    accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                    onChange={handleCsvFileUpload}
                    className="hidden"
                  />
                </label>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Sistema de Origem</label>
                <input
                  type="text"
                  value={csvSourceSystem}
                  onChange={(e) => setCsvSourceSystem(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="flex items-end gap-2">
                <button
                  type="button"
                  onClick={handlePreviewCsv}
                  disabled={!csvText.trim() && !csvFileBase64}
                  className="flex-1 py-2 px-3 rounded-lg border border-blue-600 text-blue-700 font-semibold hover:bg-blue-50 disabled:opacity-50"
                >
                  Pré-visualizar Dados
                </button>
                {csvPreview && csvPreview.counts.valid > 0 && (
                  <button
                    type="button"
                    onClick={handleCommitCsv}
                    className="flex-1 py-2 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold"
                  >
                    Importar ({csvPreview.counts.valid})
                  </button>
                )}
              </div>
            </div>

            {csvFileBase64 ? (
              <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 flex items-center justify-between text-xs text-blue-900">
                <span>
                  Planilha Excel carregada: <strong className="font-mono">{csvFilename}</strong>. Clique em
                  &nbsp;&ldquo;Pré-visualizar Dados&rdquo; para validar as linhas antes de gravar.
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setCsvFileBase64(null);
                    setCsvPreview(null);
                  }}
                  className="text-blue-700 hover:underline font-medium shrink-0 ml-3"
                >
                  Limpar arquivo Excel
                </button>
              </div>
            ) : (
              <textarea
                rows={5}
                value={csvText}
                onChange={(e) => {
                  setCsvFileBase64(null);
                  setCsvText(e.target.value);
                  setCsvPreview(null);
                }}
                placeholder="Cole aqui o conteúdo do CSV (separado por ; ou ,) ou selecione uma planilha .xlsx / .csv acima..."
                className="w-full rounded-lg border border-slate-300 p-3 font-mono text-xs focus:border-blue-600 focus:outline-none"
              />
            )}

            {csvPreview && (
              <div className="space-y-3 pt-2 border-t border-slate-200">
                <div className="flex flex-wrap items-center gap-4 text-xs font-medium">
                  <span className="text-slate-700">Total: {csvPreview.counts.total}</span>
                  <span className="text-emerald-700">Válidos: {csvPreview.counts.valid}</span>
                  <span className="text-amber-700">Duplicados: {csvPreview.counts.duplicate}</span>
                  <span className="text-red-600">Erros: {csvPreview.counts.error}</span>
                </div>

                <div className="overflow-x-auto max-h-64 overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="text-left py-2">Linha</th>
                        <th className="text-left py-2">Referência</th>
                        <th className="text-left py-2">Data</th>
                        <th className="text-left py-2">Tipo</th>
                        <th className="text-left py-2">Descrição</th>
                        <th className="text-right py-2">Valor</th>
                        <th className="text-left py-2 pl-3">Validação</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {csvPreview.rows.map((row) => (
                        <tr key={row.row_number}>
                          <td className="py-2 font-mono">{row.row_number}</td>
                          <td className="py-2 font-mono text-slate-600">{row.external_ref}</td>
                          <td className="py-2 font-mono">{formatDateBR(row.operation_date)}</td>
                          <td className="py-2">
                            {row.is_external_sale
                              ? 'Venda Externa'
                              : row.transaction_type === 'receita'
                                ? 'Receita'
                                : 'Despesa'}
                          </td>
                          <td className="py-2 text-slate-900">{row.description}</td>
                          <td className="py-2 text-right font-mono tabular-nums">
                            {formatCurrency(row.amount_cents)}
                          </td>
                          <td className="py-2 pl-3">
                            {row.status === 'valido' ? (
                              <span className="text-emerald-700 font-medium">Pronto</span>
                            ) : row.status === 'duplicado' ? (
                              <span className="text-amber-700 font-medium inline-flex items-center gap-1">
                                <AlertCircle className="w-3.5 h-3.5" />
                                {row.reason}
                              </span>
                            ) : (
                              <span className="text-red-600 font-medium">{row.reason}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h3 className="text-base font-semibold text-slate-900">Histórico de Importações CSV / XLSX</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="text-left py-2">Data</th>
                    <th className="text-left py-2">Arquivo / Origem</th>
                    <th className="text-left py-2">Usuário</th>
                    <th className="text-right py-2">Total</th>
                    <th className="text-right py-2">Importados</th>
                    <th className="text-right py-2">Duplicados</th>
                    <th className="text-right py-2">Erros</th>
                    <th className="text-right py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {importHistory.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-6 text-center text-slate-500">
                        Nenhuma importação realizada nesta empresa até o momento.
                      </td>
                    </tr>
                  ) : (
                    importHistory.map((h) => (
                      <tr key={h.id}>
                        <td className="py-2 font-mono text-slate-500">
                          {formatDateBR(h.created_at)}
                        </td>
                        <td className="py-2 text-slate-900">
                          {h.filename} · <span className="text-slate-500">{h.source_system}</span>
                        </td>
                        <td className="py-2 font-mono text-slate-600">{h.username}</td>
                        <td className="py-2 text-right font-mono tabular-nums">{h.total_rows}</td>
                        <td className="py-2 text-right font-mono tabular-nums text-emerald-700 font-semibold">
                          {h.imported_rows}
                        </td>
                        <td className="py-2 text-right font-mono tabular-nums text-amber-700">
                          {h.duplicate_rows}
                        </td>
                        <td className="py-2 text-right font-mono tabular-nums text-red-600">
                          {h.error_rows}
                        </td>
                        <td className="py-2 text-right capitalize font-medium">{h.status}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
