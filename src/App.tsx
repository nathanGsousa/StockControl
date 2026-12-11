import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Boxes,
  Building2,
  FileText,
  KeyRound,
  Landmark,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  ShoppingCart,
  Store,
  Truck,
  Users,
  X,
} from 'lucide-react';
import {
  apiRequest,
  setAuthToken,
  setCurrentCompanyId,
  setUnauthorizedHandler,
} from './client/api.ts';
import { ToastContainer, type ToastItem } from './client/components/Toast.tsx';
import { LoginView } from './client/pages/LoginView.tsx';
import { DashboardView } from './client/pages/DashboardView.tsx';
import { PosView } from './client/pages/PosView.tsx';
import { InventoryView } from './client/pages/InventoryView.tsx';
import { FinanceView } from './client/pages/FinanceView.tsx';
import { SuppliersView } from './client/pages/SuppliersView.tsx';
import { ReportsView } from './client/pages/ReportsView.tsx';
import { UsersView } from './client/pages/UsersView.tsx';
import { SettingsView } from './client/pages/SettingsView.tsx';
import { formatCnpj } from './shared/cnpj.ts';
import { hasPermission, PERMISSIONS, type PermissionKey } from './shared/permissions.ts';
import type { CompanyModality, CompanySettings, UserPublic } from './shared/types.ts';

type NavTab =
  | 'dashboard'
  | 'sales'
  | 'inventory'
  | 'finance'
  | 'suppliers'
  | 'reports'
  | 'users'
  | 'settings';

const NAV_ITEMS: {
  id: NavTab;
  label: string;
  icon: typeof LayoutDashboard;
  permission?: PermissionKey;
  integratedOnly?: boolean;
}[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, permission: PERMISSIONS.DASHBOARD_READ },
  { id: 'sales', label: 'Vendas (PDV)', icon: ShoppingCart, permission: PERMISSIONS.SALES_CREATE, integratedOnly: true },
  { id: 'inventory', label: 'Estoque', icon: Boxes, permission: PERMISSIONS.PRODUCTS_READ, integratedOnly: true },
  { id: 'finance', label: 'Financeiro', icon: Landmark, permission: PERMISSIONS.FINANCE_READ_SUMMARY },
  { id: 'suppliers', label: 'Fornecedores', icon: Truck, permission: PERMISSIONS.SUPPLIERS_READ },
  { id: 'reports', label: 'Relatórios', icon: FileText, permission: PERMISSIONS.REPORTS_EXPORT },
  { id: 'users', label: 'Usuários', icon: Users, permission: PERMISSIONS.USERS_MANAGE },
  { id: 'settings', label: 'Configurações', icon: Settings, permission: PERMISSIONS.SETTINGS_MANAGE },
];

interface DemoCompanyHint {
  id: number;
  cnpj: string;
  cnpj_formatted: string;
  trade_name: string;
  modality: CompanyModality;
}

export default function App() {
  const [bootLoading, setBootLoading] = useState(true);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [demoMode, setDemoMode] = useState(false);
  const [demoCompanies, setDemoCompanies] = useState<DemoCompanyHint[]>([]);
  const [user, setUser] = useState<UserPublic | null>(null);
  const [settings, setSettings] = useState<CompanySettings | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // Password change modal
  const [pwdModalOpen, setPwdModalOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const addToast = useCallback((type: ToastItem['type'], message: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setToasts((prev) => [...prev.slice(-3), { id, type, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }, []);

  const checkStatus = useCallback(async () => {
    try {
      const res = await apiRequest<{
        needsBootstrap: boolean;
        demoMode: boolean;
        demoCompanies: DemoCompanyHint[];
      }>('/api/auth/status');
      setNeedsBootstrap(res.needsBootstrap);
      setDemoMode(res.demoMode);
      setDemoCompanies(res.demoCompanies || []);
    } catch {
      // Ignore boot check error
    } finally {
      setBootLoading(false);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
      setSettings(null);
      addToast('warning', 'Sua sessão expirou ou foi revogada. Faça login novamente.');
    });
    checkStatus();
  }, [checkStatus, addToast]);

  const loadCompanySettings = useCallback(async () => {
    try {
      const setRes = await apiRequest<{ settings: CompanySettings }>('/api/settings');
      setSettings(setRes.settings);
    } catch {
      // Non-fatal
    }
  }, []);

  const handleAuthenticated = async (authedUser: UserPublic) => {
    setCurrentCompanyId(authedUser.company_id);
    setUser(authedUser);
    setNeedsBootstrap(false);
    await loadCompanySettings();
    if (hasPermission(authedUser.permissions, PERMISSIONS.DASHBOARD_READ)) {
      setActiveTab('dashboard');
    } else if (
      authedUser.company_modality === 'integrated' &&
      hasPermission(authedUser.permissions, PERMISSIONS.SALES_CREATE)
    ) {
      setActiveTab('sales');
    } else {
      setActiveTab('finance');
    }
  };

  const handleSwitchCompany = async (companyId: number) => {
    if (!user || companyId === user.company_id) return;
    try {
      const res = await apiRequest<{ user: UserPublic }>('/api/auth/switch-company', {
        method: 'POST',
        body: JSON.stringify({ company_id: companyId }),
      });
      await handleAuthenticated(res.user);
      addToast('success', `Contexto alternado para ${res.user.company_trade_name}.`);
    } catch (err) {
      addToast('error', (err as Error).message);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setPwdModalOpen(false);
      addToast('success', 'Senha alterada com sucesso.');
    } catch (err) {
      addToast('error', (err as Error).message);
    }
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore
    }
    setAuthToken(null);
    setCurrentCompanyId(null);
    setUser(null);
    setSettings(null);
    await checkStatus();
  };

  if (bootLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-sm text-slate-500">Carregando StockControl...</div>
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <LoginView
          needsBootstrap={needsBootstrap}
          demoMode={demoMode}
          demoCompanies={demoCompanies}
          onAuthenticated={handleAuthenticated}
          onRefreshStatus={checkStatus}
          onToast={addToast}
        />
        <ToastContainer
          toasts={toasts}
          onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))}
        />
      </>
    );
  }

  const visibleNav = NAV_ITEMS.filter((item) => {
    if (item.integratedOnly && user.company_modality !== 'integrated') return false;
    return !item.permission || hasPermission(user.permissions, item.permission);
  });
  const currentNav = visibleNav.find((n) => n.id === activeTab) || visibleNav[0];

  const defaultSettings: CompanySettings = settings || {
    id: 1,
    company_id: user.company_id,
    alert_days_before_expiry: 15,
    operator_max_discount_bps: 500,
    tax_regime: 'simples_nacional',
    simples_das_bps: 400,
    presumido_irpj_csll_bps: 228,
    backup_interval_hours: 24,
    demo_mode: false,
    company: {
      id: user.company_id,
      cnpj: user.company_cnpj,
      cnpj_formatted: formatCnpj(user.company_cnpj),
      legal_name: user.company_legal_name,
      trade_name: user.company_trade_name,
      address: '',
      phone: '',
      email: '',
      tax_regime: 'simples_nacional',
      modality: user.company_modality,
      active: true,
      is_demo: false,
      created_at: user.created_at,
    },
  };

  const modalityText =
    user.company_modality === 'finance_only'
      ? 'Exclusivamente Financeira'
      : 'Gestão Integrada';

  const canOpenPos =
    user.company_modality === 'integrated' &&
    hasPermission(user.permissions, PERMISSIONS.SALES_CREATE);

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-white border-r border-slate-200">
        <div className="flex items-center gap-3 px-5 h-16 border-b border-slate-200">
          <div className="w-9 h-9 rounded-lg bg-blue-900 text-white flex items-center justify-center shrink-0">
            <Store className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="font-display font-bold text-slate-900 truncate">StockControl</p>
            <p className="text-[11px] text-slate-500 truncate">{defaultSettings.company.trade_name}</p>
          </div>
        </div>

        {/* Company Scope & Modality Info */}
        <div className="px-4 py-3 border-b border-slate-200 space-y-1.5 text-xs">
          <div className="flex items-center gap-1.5 font-medium text-slate-800">
            <Building2 className="w-3.5 h-3.5 text-blue-700 shrink-0" />
            <span className="truncate">{defaultSettings.company.trade_name}</span>
          </div>
          <p className="font-mono text-[11px] text-slate-500">
            {defaultSettings.company.cnpj_formatted} · {modalityText}
          </p>
          {user.companies && user.companies.length > 1 && (
            <select
              value={user.company_id}
              onChange={(e) => handleSwitchCompany(Number(e.target.value))}
              className="w-full mt-1 rounded-md border border-slate-300 px-2 py-1 text-xs bg-white"
              aria-label="Trocar empresa ativa"
            >
              {user.companies.map((c) => (
                <option key={c.company_id} value={c.company_id}>
                  {c.trade_name} ({c.cnpj_formatted})
                </option>
              ))}
            </select>
          )}
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = currentNav?.id === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-blue-800'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-blue-700' : 'text-slate-400'}`} />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-2.5">
          <div className="text-xs">
            <p className="font-semibold text-slate-900 truncate">{user.full_name}</p>
            <p className="text-slate-500 truncate">
              {user.role_name} · <span className="font-mono">{user.username}</span>
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setPwdModalOpen(true)}
              className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <KeyRound className="w-3.5 h-3.5" />
              Senha
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sair
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-64 max-w-[80vw] bg-white h-full flex flex-col border-r border-slate-200 z-10">
            <div className="flex items-center justify-between px-4 h-16 border-b border-slate-200">
              <span className="font-display font-bold text-slate-900">StockControl</span>
              <button type="button" onClick={() => setMobileMenuOpen(false)}>
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>
            <div className="px-4 py-2.5 border-b border-slate-200 text-xs">
              <p className="font-medium text-slate-900 truncate">{defaultSettings.company.trade_name}</p>
              <p className="font-mono text-[11px] text-slate-500">
                {defaultSettings.company.cnpj_formatted}
              </p>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {visibleNav.map((item) => {
                const Icon = item.icon;
                const active = currentNav?.id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium ${
                      active ? 'bg-blue-50 text-blue-800' : 'text-slate-600'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    {item.label}
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-200 flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setPwdModalOpen(true);
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-700"
              >
                <KeyRound className="w-3.5 h-3.5" />
                Senha
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-700"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sair
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg border border-slate-200 text-slate-600"
              aria-label="Abrir menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <h2 className="text-lg font-bold text-slate-900 truncate">
                {currentNav?.label || 'StockControl'}
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <span className="hidden md:inline text-xs text-slate-500 font-mono">
              {defaultSettings.company.trade_name} · {modalityText}
              {defaultSettings.demo_mode ? ' · Dados de Demonstração' : ''}
            </span>
            {canOpenPos ? (
              <button
                type="button"
                onClick={() => setActiveTab('sales')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
              >
                <ShoppingCart className="w-3.5 h-3.5" />
                Abrir PDV
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActiveTab('finance')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
              >
                <Landmark className="w-3.5 h-3.5" />
                Lançar Financeiro
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-7xl w-full mx-auto">
          {currentNav?.id === 'dashboard' && (
            <DashboardView onNavigate={(t) => setActiveTab(t)} />
          )}
          {currentNav?.id === 'sales' && user.company_modality === 'integrated' && (
            <PosView user={user} settings={defaultSettings} onToast={addToast} />
          )}
          {currentNav?.id === 'inventory' && user.company_modality === 'integrated' && (
            <InventoryView user={user} onToast={addToast} />
          )}
          {currentNav?.id === 'finance' && <FinanceView user={user} onToast={addToast} />}
          {currentNav?.id === 'suppliers' && <SuppliersView user={user} onToast={addToast} />}
          {currentNav?.id === 'reports' && <ReportsView onToast={addToast} />}
          {currentNav?.id === 'users' && <UsersView currentUser={user} onToast={addToast} />}
          {currentNav?.id === 'settings' && (
            <SettingsView
              onSettingsUpdated={(next) => {
                setSettings(next);
                setUser((prev) =>
                  prev
                    ? {
                        ...prev,
                        company_cnpj: next.company.cnpj,
                        company_trade_name: next.company.trade_name,
                        company_legal_name: next.company.legal_name,
                        company_modality: next.company.modality,
                      }
                    : null,
                );
              }}
              onToast={addToast}
            />
          )}
        </main>
      </div>

      {pwdModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleChangePassword}
            className="bg-white border border-slate-200 rounded-xl max-w-sm w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h4 className="font-semibold text-slate-900">Alterar Própria Senha</h4>
              <button type="button" onClick={() => setPwdModalOpen(false)}>
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Senha Atual</label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Nova Senha (mín. 6 caracteres)
              </label>
              <input
                type="password"
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPwdModalOpen(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-sm"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
              >
                Atualizar Senha
              </button>
            </div>
          </form>
        </div>
      )}

      <ToastContainer
        toasts={toasts}
        onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))}
      />
    </div>
  );
}
