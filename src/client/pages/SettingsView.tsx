import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  Copy,
  DatabaseBackup,
  Download,
  FileClock,
  Key,
  Plus,
  Power,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile } from '../api.ts';
import { formatCnpj } from '../../shared/cnpj.ts';
import { formatDateTimeBR, formatPercentFromBps } from '../../shared/formatters.ts';
import type {
  AuditLog,
  CompanyModality,
  CompanySettings,
  ExternalIntegration,
  PaymentMethod,
  TaxRegime,
} from '../../shared/types.ts';

interface BackupItem {
  id: number;
  filename: string;
  file_size_bytes: number;
  backup_type: string;
  created_by: string;
  created_at: string;
  file_exists: boolean;
}

export function SettingsView({
  onSettingsUpdated,
  onToast,
}: {
  onSettingsUpdated: (s: CompanySettings) => void;
  onToast: (type: 'success' | 'warning' | 'error', msg: string) => void;
}) {
  const [settings, setSettings] = useState<CompanySettings | null>(null);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);
  const [integrations, setIntegrations] = useState<ExternalIntegration[]>([]);
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [purgePassword, setPurgePassword] = useState('');
  const [saving, setSaving] = useState(false);

  // Payment method inline editing state
  const [pmDrafts, setPmDrafts] = useState<Record<number, { feePct: string; days: string }>>({});

  // External integration form
  const [intName, setIntName] = useState('');
  const [intSystem, setIntSystem] = useState('ERP Externo');
  const [intUrl, setIntUrl] = useState('');
  const [newApiKey, setNewApiKey] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [setRes, pmRes, intRes, bkpRes, audRes] = await Promise.all([
        apiRequest<{ settings: CompanySettings }>('/api/settings'),
        apiRequest<{ paymentMethods: PaymentMethod[] }>('/api/payment-methods'),
        apiRequest<{ integrations: ExternalIntegration[] }>('/api/integrations'),
        apiRequest<{ backups: BackupItem[] }>('/api/backups'),
        apiRequest<{ logs: AuditLog[] }>('/api/audit-logs'),
      ]);
      setSettings(setRes.settings);
      setPaymentMethods(pmRes.paymentMethods);
      const drafts: Record<number, { feePct: string; days: string }> = {};
      for (const pm of pmRes.paymentMethods) {
        drafts[pm.id] = {
          feePct: (pm.fee_bps / 100).toFixed(2).replace('.', ','),
          days: String(pm.settlement_days),
        };
      }
      setPmDrafts(drafts);
      setIntegrations(intRes.integrations);
      setBackups(bkpRes.backups);
      setAuditLogs(audRes.logs);
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  }, [onToast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    try {
      const res = await apiRequest<{ settings: CompanySettings }>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          cnpj: settings.company.cnpj_formatted,
          legal_name: settings.company.legal_name,
          trade_name: settings.company.trade_name,
          address: settings.company.address,
          phone: settings.company.phone,
          email: settings.company.email,
          modality: settings.company.modality,
          tax_regime: settings.tax_regime,
          alert_days_before_expiry: settings.alert_days_before_expiry,
          operator_max_discount_bps: settings.operator_max_discount_bps,
          backup_interval_hours: settings.backup_interval_hours,
        }),
      });
      setSettings(res.settings);
      onSettingsUpdated(res.settings);
      onToast('success', 'Configurações da empresa salvas com sucesso.');
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleUpdatePm = async (pm: PaymentMethod) => {
    const draft = pmDrafts[pm.id];
    if (!draft) return;
    const feePctNum = Number(draft.feePct.replace(',', '.'));
    const daysNum = Number(draft.days);
    if (!Number.isFinite(feePctNum) || feePctNum < 0 || !Number.isFinite(daysNum) || daysNum < 0) {
      onToast('error', 'Taxa ou prazo inválido.');
      return;
    }
    try {
      await apiRequest(`/api/payment-methods/${pm.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          fee_bps: Math.round(feePctNum * 100),
          settlement_days: Math.round(daysNum),
        }),
      });
      onToast('success', `Parâmetros de "${pm.name}" atualizados.`);
      await loadAll();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleCreateIntegration = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{ integration: ExternalIntegration; apiKey: string }>(
        '/api/integrations',
        {
          method: 'POST',
          body: JSON.stringify({
            name: intName,
            system_name: intSystem,
            endpoint_url: intUrl || null,
          }),
        },
      );
      setNewApiKey(res.apiKey);
      setIntName('');
      setIntUrl('');
      onToast('success', 'Chave de integração gerada. Copie e guarde em local seguro.');
      await loadAll();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleToggleIntegration = async (it: ExternalIntegration) => {
    try {
      const nextStatus = it.status === 'ativo' ? 'inativo' : 'ativo';
      await apiRequest(`/api/integrations/${it.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      onToast('success', `Integração ${nextStatus === 'ativo' ? 'ativada' : 'desativada'}.`);
      await loadAll();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleCreateBackup = async () => {
    try {
      const res = await apiRequest<{ backups: BackupItem[] }>('/api/backups', {
        method: 'POST',
      });
      setBackups(res.backups);
      onToast('success', 'Backup consistente SQLite gerado com sucesso.');
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleRestoreUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const arrayBuf = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      let binary = '';
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const dataBase64 = btoa(binary);
      await apiRequest('/api/backups/restore', {
        method: 'POST',
        body: JSON.stringify({ dataBase64 }),
      });
      onToast('success', 'Banco de dados restaurado e validado com sucesso.');
      await loadAll();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      e.target.value = '';
    }
  };

  const handlePurgeDemo = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/demo/purge', {
        method: 'POST',
        body: JSON.stringify({ confirm_password: purgePassword }),
      });
      setPurgePassword('');
      onToast('success', 'Dados fictícios desta empresa removidos.');
      await loadAll();
      if (settings) {
        onSettingsUpdated({ ...settings, demo_mode: false });
      }
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  if (!settings) return null;

  return (
    <div className="space-y-6">
      {/* Company & Tax Settings */}
      <form
        onSubmit={handleSaveSettings}
        className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Dados da Empresa, Modalidade e Regime Tributário
            </h3>
            <p className="text-xs text-slate-500">
              A alteração de modalidade preserva todos os registros históricos já lançados
            </p>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Salvando...' : 'Salvar Configurações'}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div>
            <label className="block font-medium text-slate-700 mb-1">CNPJ (14 dígitos)</label>
            <input
              type="text"
              required
              value={settings.company.cnpj_formatted}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  company: { ...settings.company, cnpj_formatted: formatCnpj(e.target.value) },
                })
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Nome Fantasia</label>
            <input
              type="text"
              required
              value={settings.company.trade_name}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  company: { ...settings.company, trade_name: e.target.value },
                })
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Razão Social</label>
            <input
              type="text"
              required
              value={settings.company.legal_name}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  company: { ...settings.company, legal_name: e.target.value },
                })
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Modalidade de Uso</label>
            <select
              value={settings.company.modality}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  company: {
                    ...settings.company,
                    modality: e.target.value as CompanyModality,
                  },
                })
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="integrated">Gestão Integrada (Estoque + PDV + Finanças)</option>
              <option value="finance_only">Exclusivamente Financeira</option>
            </select>
          </div>

          <div>
            <label className="block font-medium text-slate-700 mb-1">E-mail Corporativo</label>
            <input
              type="email"
              value={settings.company.email}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  company: { ...settings.company, email: e.target.value },
                })
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Telefone</label>
            <input
              type="text"
              value={settings.company.phone}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  company: { ...settings.company, phone: e.target.value },
                })
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
            />
          </div>
          <div className="lg:col-span-2">
            <label className="block font-medium text-slate-700 mb-1">Endereço</label>
            <input
              type="text"
              value={settings.company.address}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  company: { ...settings.company, address: e.target.value },
                })
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block font-medium text-slate-700 mb-1">Regime Tributário</label>
            <select
              value={settings.tax_regime}
              onChange={(e) =>
                setSettings({ ...settings, tax_regime: e.target.value as TaxRegime })
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="simples_nacional">Simples Nacional (Anexo I)</option>
              <option value="lucro_presumido">Lucro Presumido</option>
              <option value="personalizado">Personalizado por Produto</option>
            </select>
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Antecedência Validade (dias)
            </label>
            <input
              type="number"
              min={1}
              value={settings.alert_days_before_expiry}
              onChange={(e) =>
                setSettings({ ...settings, alert_days_before_expiry: Number(e.target.value) })
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Limite Desconto Operador (%)
            </label>
            <input
              type="number"
              step="0.5"
              min={0}
              max={100}
              value={settings.operator_max_discount_bps / 100}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  operator_max_discount_bps: Math.round(Number(e.target.value) * 100),
                })
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Backup Automático (horas)
            </label>
            <input
              type="number"
              min={1}
              value={settings.backup_interval_hours}
              onChange={(e) =>
                setSettings({ ...settings, backup_interval_hours: Number(e.target.value) })
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
            />
          </div>
        </div>
      </form>

      {/* Payment Method Fees & Settlement Days */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <h3 className="text-base font-semibold text-slate-900">
          Taxas e Prazos de Recebimento por Forma de Pagamento
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="text-left py-2">Forma de Pagamento</th>
                <th className="text-right py-2">Taxa Atual</th>
                <th className="text-right py-2">Prazo Atual</th>
                <th className="text-right py-2">Nova Taxa (%)</th>
                <th className="text-right py-2">Novo Prazo (dias)</th>
                <th className="text-right py-2">Ação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paymentMethods.map((pm) => {
                const draft = pmDrafts[pm.id] || { feePct: '0,00', days: '0' };
                return (
                  <tr key={pm.id}>
                    <td className="py-2.5 font-medium text-slate-900">{pm.name}</td>
                    <td className="py-2.5 text-right font-mono tabular-nums">
                      {formatPercentFromBps(pm.fee_bps)}
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums">
                      D+{pm.settlement_days}
                    </td>
                    <td className="py-2.5 text-right">
                      <input
                        type="text"
                        value={draft.feePct}
                        disabled={pm.is_physical_cash}
                        onChange={(e) =>
                          setPmDrafts((prev) => ({
                            ...prev,
                            [pm.id]: { ...draft, feePct: e.target.value },
                          }))
                        }
                        className="w-20 text-right rounded border border-slate-300 px-2 py-1 font-mono tabular-nums disabled:bg-slate-100"
                      />
                    </td>
                    <td className="py-2.5 text-right">
                      <input
                        type="number"
                        min={0}
                        value={draft.days}
                        disabled={pm.is_physical_cash}
                        onChange={(e) =>
                          setPmDrafts((prev) => ({
                            ...prev,
                            [pm.id]: { ...draft, days: e.target.value },
                          }))
                        }
                        className="w-16 text-right rounded border border-slate-300 px-2 py-1 font-mono tabular-nums disabled:bg-slate-100"
                      />
                    </td>
                    <td className="py-2.5 text-right">
                      {!pm.is_physical_cash && (
                        <button
                          type="button"
                          onClick={() => handleUpdatePm(pm)}
                          className="text-blue-700 hover:underline font-semibold"
                        >
                          Aplicar
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* External API Integrations */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Key className="w-5 h-5 text-blue-700" />
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Integrações Externas e Chaves de API (REST)
            </h3>
            <p className="text-xs text-slate-500">
              Conecte PDVs externos, e-commerces ou ERPs via{' '}
              <span className="font-mono">POST /api/integrations/external-sales</span> com cabeçalho{' '}
              <span className="font-mono">X-API-Key</span>
            </p>
          </div>
        </div>

        <form onSubmit={handleCreateIntegration} className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 text-xs">
          <input
            type="text"
            required
            value={intName}
            onChange={(e) => setIntName(e.target.value)}
            placeholder="Nome da integração (ex.: Loja Online)"
            className="rounded-lg border border-slate-300 px-3 py-2"
          />
          <input
            type="text"
            required
            value={intSystem}
            onChange={(e) => setIntSystem(e.target.value)}
            placeholder="Sistema externo"
            className="rounded-lg border border-slate-300 px-3 py-2"
          />
          <input
            type="url"
            value={intUrl}
            onChange={(e) => setIntUrl(e.target.value)}
            placeholder="URL do webhook/sistema (opcional)"
            className="rounded-lg border border-slate-300 px-3 py-2"
          />
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold"
          >
            <Plus className="w-3.5 h-3.5" />
            Gerar Chave API
          </button>
        </form>

        {newApiKey && (
          <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-xs space-y-1.5">
            <p className="font-semibold text-emerald-900">
              Nova chave gerada (exibida uma única vez):
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 bg-white border border-emerald-200 rounded px-2.5 py-1.5 font-mono text-slate-900 break-all">
                {newApiKey}
              </code>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(newApiKey);
                  onToast('success', 'Chave copiada para a área de transferência.');
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-emerald-700 text-white font-medium shrink-0"
              >
                <Copy className="w-3.5 h-3.5" />
                Copiar
              </button>
            </div>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="text-left py-2">Integração</th>
                <th className="text-left py-2">Sistema</th>
                <th className="text-left py-2">Prefixo Chave</th>
                <th className="text-left py-2">Última Sincronização</th>
                <th className="text-right py-2">Status / Ação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {integrations.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-4 text-center text-slate-500">
                    Nenhuma integração externa configurada nesta empresa.
                  </td>
                </tr>
              ) : (
                integrations.map((it) => (
                  <tr key={it.id}>
                    <td className="py-2 font-medium text-slate-900">{it.name}</td>
                    <td className="py-2 text-slate-600">{it.system_name}</td>
                    <td className="py-2 font-mono text-slate-600">{it.key_prefix}...</td>
                    <td className="py-2 font-mono text-slate-500">
                      {it.last_sync_at ? formatDateTimeBR(it.last_sync_at) : 'Nunca sincronizado'}
                    </td>
                    <td className="py-2 text-right">
                      <button
                        type="button"
                        onClick={() => handleToggleIntegration(it)}
                        className={`inline-flex items-center gap-1 font-medium hover:underline ${
                          it.status === 'ativo' ? 'text-amber-700' : 'text-emerald-700'
                        }`}
                      >
                        <Power className="w-3.5 h-3.5" />
                        {it.status === 'ativo' ? 'Desativar' : 'Ativar'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Consistent Backups & Restore */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <DatabaseBackup className="w-5 h-5 text-blue-700" />
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Backups Consistentes e Restauração (SQLite)
                </h3>
                <p className="text-xs text-slate-500">
                  Snapshots consistentes a quente com verificação de integridade
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleCreateBackup}
              className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
            >
              Gerar Backup Agora
            </button>
          </div>

          <div className="border border-dashed border-slate-300 rounded-lg p-3 flex items-center justify-between gap-3 text-xs">
            <span className="text-slate-600">
              Restaurar de arquivo <span className="font-mono">.db</span>:
            </span>
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 font-medium cursor-pointer">
              <Upload className="w-3.5 h-3.5 text-blue-700" />
              Selecionar Arquivo
              <input type="file" accept=".db,.sqlite" onChange={handleRestoreUpload} className="hidden" />
            </label>
          </div>

          <div className="max-h-52 overflow-y-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="text-left py-2">Data</th>
                  <th className="text-left py-2">Tipo</th>
                  <th className="text-right py-2">Tamanho</th>
                  <th className="text-right py-2">Baixar</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {backups.map((b) => (
                  <tr key={b.id}>
                    <td className="py-2 font-mono tabular-nums text-slate-600">
                      {formatDateTimeBR(b.created_at)}
                    </td>
                    <td className="py-2 text-slate-800">{b.backup_type}</td>
                    <td className="py-2 text-right font-mono tabular-nums">
                      {(b.file_size_bytes / 1024).toFixed(1)} KB
                    </td>
                    <td className="py-2 text-right">
                      {b.file_exists ? (
                        <button
                          type="button"
                          onClick={() =>
                            downloadAuthenticatedFile(
                              `/api/backups/download/${encodeURIComponent(b.filename)}`,
                              b.filename,
                            )
                          }
                          className="inline-flex items-center gap-1 text-blue-700 hover:underline font-medium"
                        >
                          <Download className="w-3.5 h-3.5" />
                          .db
                        </button>
                      ) : (
                        <span className="text-slate-400">Expirado</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Demo Mode Purge & Security */}
        <div className="space-y-4">
          {settings.demo_mode && (
            <form
              onSubmit={handlePurgeDemo}
              className="bg-white border border-amber-300 rounded-xl p-5 space-y-3"
            >
              <div className="flex items-center gap-2 text-amber-800 font-semibold text-sm">
                <AlertTriangle className="w-5 h-5" />
                Modo Demonstração Ativo — Limpeza Segura
              </div>
              <p className="text-xs text-slate-600">
                Remove exclusivamente os registros fictícios de demonstração desta empresa (sem
                afetar dados reais ou outras empresas).
              </p>
              <div className="flex gap-2">
                <input
                  type="password"
                  required
                  value={purgePassword}
                  onChange={(e) => setPurgePassword(e.target.value)}
                  placeholder="Confirme sua senha de Administrador"
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remover Dados Demo
                </button>
              </div>
            </form>
          )}

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2 text-xs text-slate-600">
            <div className="flex items-center gap-2 font-semibold text-slate-900 text-sm">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              Segurança, Isolamento Multiempresa e Auditoria
            </div>
            <p>
              Todos os dados operacionais e financeiros são isolados por{' '}
              <span className="font-mono">company_id</span> (CNPJ). Sessões com expiração e
              revogação, senhas com scrypt + sal aleatório, consultas SQL parametrizadas e trilha de
              auditoria por empresa.
            </p>
            <p className="text-slate-500">
              Projeto StockControl · Grupo 10 (Kayan Marques Barreto, Francivaldo Cabral de Andrade,
              Gabriele Trajano de Lima, Antônio Gabriel Lima de Oliveira, Letícia Lígia).
            </p>
          </div>
        </div>
      </div>

      {/* Audit Log */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2">
          <FileClock className="w-4 h-4 text-blue-700" />
          <h3 className="text-base font-semibold text-slate-900">
            Registro de Auditoria da Empresa ({settings.company.trade_name})
          </h3>
        </div>
        <div className="overflow-x-auto max-h-72 overflow-y-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="text-left py-2">Data/Hora</th>
                <th className="text-left py-2">Usuário / Perfil</th>
                <th className="text-left py-2">Operação</th>
                <th className="text-left py-2">Detalhes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {auditLogs.map((log) => (
                <tr key={log.id}>
                  <td className="py-2 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                    {formatDateTimeBR(log.created_at)}
                  </td>
                  <td className="py-2 text-slate-800 whitespace-nowrap">
                    <span className="font-mono font-medium">{log.username}</span> · {log.role_name}
                  </td>
                  <td className="py-2 font-mono text-blue-700 whitespace-nowrap">{log.action}</td>
                  <td className="py-2 text-slate-600">{log.details}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
