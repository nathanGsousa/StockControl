import { useState, type FormEvent } from 'react';
import { Building2, Lock, PlusCircle, ShieldCheck, Store, UserCheck } from 'lucide-react';
import { apiRequest, setAuthToken, setCurrentCompanyId } from '../api.ts';
import { formatCnpj, isValidCnpj, normalizeCnpj } from '../../shared/cnpj.ts';
import type { CompanyModality, TaxRegime, UserPublic } from '../../shared/types.ts';

interface DemoCompanyHint {
  id: number;
  cnpj: string;
  cnpj_formatted: string;
  trade_name: string;
  modality: CompanyModality;
}

interface LoginViewProps {
  needsBootstrap: boolean;
  demoMode: boolean;
  demoCompanies: DemoCompanyHint[];
  onAuthenticated: (user: UserPublic) => void;
  onRefreshStatus: () => Promise<void>;
  onToast: (type: 'success' | 'warning' | 'error', msg: string) => void;
}

export function LoginView({
  needsBootstrap,
  demoMode,
  demoCompanies,
  onAuthenticated,
  onRefreshStatus,
  onToast,
}: LoginViewProps) {
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');

  // Login state
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loginCnpj, setLoginCnpj] = useState('');

  // Bootstrap state
  const [adminUsername, setAdminUsername] = useState('admin');
  const [adminFullName, setAdminFullName] = useState('Administrador Principal');
  const [adminPassword, setAdminPassword] = useState('');
  const [bootCnpj, setBootCnpj] = useState('11.222.333/0001-81');
  const [bootLegalName, setBootLegalName] = useState('Mercearia Bom Preço Ltda');
  const [bootTradeName, setBootTradeName] = useState('Mercearia Bom Preço');
  const [bootModality, setBootModality] = useState<CompanyModality>('integrated');
  const [bootTaxRegime, setBootTaxRegime] = useState<TaxRegime>('simples_nacional');
  const [enableDemoData, setEnableDemoData] = useState(true);
  const [createDemoCashier, setCreateDemoCashier] = useState(true);
  const [demoCashierPassword, setDemoCashierPassword] = useState('');

  // New isolated company registration state
  const [regCnpj, setRegCnpj] = useState('');
  const [regLegalName, setRegLegalName] = useState('');
  const [regTradeName, setRegTradeName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regModality, setRegModality] = useState<CompanyModality>('finance_only');
  const [regTaxRegime, setRegTaxRegime] = useState<TaxRegime>('simples_nacional');
  const [regUsername, setRegUsername] = useState('');
  const [regFullName, setRegFullName] = useState('');
  const [regPassword, setRegPassword] = useState('');

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (loginCnpj.trim() && !isValidCnpj(loginCnpj)) {
      setErrorMsg('O CNPJ informado para filtro é inválido.');
      return;
    }
    setLoading(true);
    try {
      const data = await apiRequest<{ user: UserPublic; token: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username,
          password,
          cnpj: loginCnpj.trim() ? normalizeCnpj(loginCnpj) : undefined,
        }),
      });
      setAuthToken(data.token);
      setCurrentCompanyId(data.user.company_id);
      onToast('success', `Bem-vindo(a), ${data.user.full_name}.`);
      onAuthenticated(data.user);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleBootstrap = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!isValidCnpj(bootCnpj)) {
      setErrorMsg('Informe um CNPJ válido de 14 dígitos.');
      return;
    }
    setLoading(true);
    try {
      const data = await apiRequest<{ user: UserPublic; token: string }>(
        '/api/auth/bootstrap-admin',
        {
          method: 'POST',
          body: JSON.stringify({
            username: adminUsername,
            full_name: adminFullName,
            password: adminPassword,
            company_cnpj: normalizeCnpj(bootCnpj),
            company_legal_name: bootLegalName,
            company_trade_name: bootTradeName,
            company_modality: bootModality,
            company_tax_regime: bootTaxRegime,
            enable_demo_data: enableDemoData,
            create_demo_cashier: createDemoCashier,
            demo_cashier_password: demoCashierPassword,
          }),
        },
      );
      setAuthToken(data.token);
      setCurrentCompanyId(data.user.company_id);
      onToast('success', 'Empresa e administrador configurados com sucesso.');
      onAuthenticated(data.user);
    } catch (err) {
      const msg = (err as Error).message;
      setErrorMsg(msg);
      if (msg.toLowerCase().includes('já foi concluído')) {
        await onRefreshStatus();
      }
    } finally {
      setLoading(false);
    }
  };

  const handleRegisterCompany = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!isValidCnpj(regCnpj)) {
      setErrorMsg('Informe um CNPJ válido de 14 dígitos.');
      return;
    }
    setLoading(true);
    try {
      const data = await apiRequest<{ user: UserPublic; token: string }>(
        '/api/auth/register-company',
        {
          method: 'POST',
          body: JSON.stringify({
            company_cnpj: normalizeCnpj(regCnpj),
            company_legal_name: regLegalName,
            company_trade_name: regTradeName,
            company_email: regEmail,
            company_modality: regModality,
            company_tax_regime: regTaxRegime,
            username: regUsername,
            full_name: regFullName,
            password: regPassword,
          }),
        },
      );
      setAuthToken(data.token);
      setCurrentCompanyId(data.user.company_id);
      onToast('success', `Empresa ${data.user.company_trade_name} criada com isolamento por CNPJ.`);
      onAuthenticated(data.user);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center py-8 px-4 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-xl">
        <div className="flex items-center justify-center gap-3 mb-5">
          <div className="w-11 h-11 rounded-xl bg-blue-900 text-white flex items-center justify-center">
            <Store className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">StockControl</h1>
            <p className="text-xs text-slate-500">
              Gestão Empresarial Multiempresa · Estoque, Vendas e Finanças
            </p>
          </div>
        </div>
      </div>

      <div className="sm:mx-auto sm:w-full sm:max-w-xl">
        <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
          {needsBootstrap ? (
            <form onSubmit={handleBootstrap} className="space-y-4">
              <div className="flex items-start gap-3 pb-4 border-b border-slate-200">
                <ShieldCheck className="w-5 h-5 text-blue-700 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-lg font-semibold text-slate-900">
                    Configuração Inicial da Empresa e Administrador
                  </h2>
                  <p className="text-xs text-slate-600 mt-1">
                    Defina a empresa principal e o administrador inicial. Após esta etapa, este
                    cadastro inicial será bloqueado permanentemente no servidor.
                  </p>
                </div>
              </div>

              {errorMsg && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
                  {errorMsg}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    CNPJ da Empresa
                  </label>
                  <input
                    type="text"
                    required
                    value={bootCnpj}
                    onChange={(e) => setBootCnpj(formatCnpj(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
                    placeholder="00.000.000/0000-00"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Modalidade de Uso
                  </label>
                  <select
                    value={bootModality}
                    onChange={(e) => setBootModality(e.target.value as CompanyModality)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                  >
                    <option value="integrated">Gestão Integrada (Estoque + PDV + Finanças)</option>
                    <option value="finance_only">Exclusivamente Financeira (Sistema Externo)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Nome Fantasia
                  </label>
                  <input
                    type="text"
                    required
                    value={bootTradeName}
                    onChange={(e) => setBootTradeName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Razão Social
                  </label>
                  <input
                    type="text"
                    required
                    value={bootLegalName}
                    onChange={(e) => setBootLegalName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Regime Tributário
                  </label>
                  <select
                    value={bootTaxRegime}
                    onChange={(e) => setBootTaxRegime(e.target.value as TaxRegime)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                  >
                    <option value="simples_nacional">Simples Nacional</option>
                    <option value="lucro_presumido">Lucro Presumido</option>
                    <option value="personalizado">Personalizado</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Usuário Admin
                  </label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    value={adminUsername}
                    onChange={(e) => setAdminUsername(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Senha (mín. 6)
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Nome Completo do Administrador
                </label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={adminFullName}
                  onChange={(e) => setAdminFullName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div className="pt-2 border-t border-slate-200 space-y-3">
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enableDemoData}
                    onChange={(e) => setEnableDemoData(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                  />
                  <span className="text-xs text-slate-700">
                    <strong>Carregar empresas demonstrativas</strong> (Mercearia Bom Preço em gestão
                    integrada e Horizonte Gestão Financeira em modo exclusivamente financeiro —
                    removível com segurança em Configurações).
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={createDemoCashier}
                    onChange={(e) => setCreateDemoCashier(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                  />
                  <span className="text-xs text-slate-700">
                    <strong>Criar contas de demonstração</strong> (<span className="font-mono">caixa</span>{' '}
                    na empresa integrada e <span className="font-mono">admin_fin</span> na empresa
                    exclusivamente financeira).
                  </span>
                </label>

                {createDemoCashier && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Senha das contas demo (<span className="font-mono">caixa</span> e{' '}
                      <span className="font-mono">admin_fin</span>)
                    </label>
                    <input
                      type="password"
                      required
                      minLength={4}
                      value={demoCashierPassword}
                      onChange={(e) => setDemoCashierPassword(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                      placeholder="Mínimo 4 caracteres"
                    />
                  </div>
                )}
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-semibold transition-colors"
              >
                {loading ? 'Configurando ambiente...' : 'Concluir Configuração e Entrar'}
              </button>
            </form>
          ) : (
            <div className="space-y-5">
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setAuthMode('login');
                  }}
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                    authMode === 'login' ? 'bg-white text-blue-800 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  <Lock className="w-3.5 h-3.5" />
                  Entrar na Empresa
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setAuthMode('register');
                  }}
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                    authMode === 'register' ? 'bg-white text-blue-800 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  <PlusCircle className="w-3.5 h-3.5" />
                  Cadastrar Nova Empresa
                </button>
              </div>

              {errorMsg && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
                  {errorMsg}
                </div>
              )}

              {authMode === 'login' ? (
                <form onSubmit={handleLogin} className="space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Usuário
                    </label>
                    <input
                      type="text"
                      required
                      autoFocus
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                      placeholder="Digite seu nome de usuário"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Senha</label>
                    <input
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                      placeholder="Digite sua senha"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      CNPJ da Empresa (opcional — para selecionar empresa específica)
                    </label>
                    <input
                      type="text"
                      value={loginCnpj}
                      onChange={(e) => setLoginCnpj(formatCnpj(e.target.value))}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
                      placeholder="00.000.000/0000-00"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-semibold transition-colors"
                  >
                    <UserCheck className="w-4 h-4" />
                    {loading ? 'Autenticando...' : 'Entrar no StockControl'}
                  </button>

                  {demoMode && demoCompanies.length > 0 && (
                    <div className="pt-3 border-t border-slate-200 text-xs text-slate-600 space-y-1.5">
                      <p className="font-semibold text-slate-800">
                        Empresas de demonstração disponíveis:
                      </p>
                      {demoCompanies.map((dc) => {
                        const demoUser = dc.modality === 'finance_only' ? 'admin_fin' : 'admin';
                        return (
                          <div
                            key={dc.id}
                            className="flex items-center justify-between gap-2 py-1 border-b border-slate-100 last:border-none"
                          >
                            <span>
                              {dc.trade_name} ·{' '}
                              <span className="font-mono text-slate-500">{dc.cnpj_formatted}</span>{' '}
                              <span className="text-slate-400">
                                (usuário: <span className="font-mono text-slate-600">{demoUser}</span>)
                              </span>
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setLoginCnpj(dc.cnpj_formatted);
                                if (!username.trim() || username === 'admin' || username === 'admin_fin') {
                                  setUsername(demoUser);
                                }
                              }}
                              className="text-blue-700 font-medium hover:underline whitespace-nowrap shrink-0"
                            >
                              {dc.modality === 'finance_only'
                                ? 'Somente Financeiro'
                                : 'Gestão Integrada'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </form>
              ) : (
                <form onSubmit={handleRegisterCompany} className="space-y-3.5">
                  <div className="flex items-start gap-2.5 pb-2 border-b border-slate-200">
                    <Building2 className="w-4 h-4 text-blue-700 mt-0.5 shrink-0" />
                    <p className="text-xs text-slate-600">
                      Cada empresa cadastrada por CNPJ opera em ambiente isolado com seus próprios
                      usuários, finanças, estoque e configurações.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">CNPJ</label>
                      <input
                        type="text"
                        required
                        value={regCnpj}
                        onChange={(e) => setRegCnpj(formatCnpj(e.target.value))}
                        placeholder="00.000.000/0000-00"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Modalidade de Operação
                      </label>
                      <select
                        value={regModality}
                        onChange={(e) => setRegModality(e.target.value as CompanyModality)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      >
                        <option value="integrated">Gestão Integrada (Estoque + PDV + Finanças)</option>
                        <option value="finance_only">Exclusivamente Financeira (Sistema Externo)</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Nome Fantasia
                      </label>
                      <input
                        type="text"
                        required
                        value={regTradeName}
                        onChange={(e) => setRegTradeName(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Razão Social
                      </label>
                      <input
                        type="text"
                        required
                        value={regLegalName}
                        onChange={(e) => setRegLegalName(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        E-mail Corporativo
                      </label>
                      <input
                        type="email"
                        value={regEmail}
                        onChange={(e) => setRegEmail(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Regime Tributário
                      </label>
                      <select
                        value={regTaxRegime}
                        onChange={(e) => setRegTaxRegime(e.target.value as TaxRegime)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      >
                        <option value="simples_nacional">Simples Nacional</option>
                        <option value="lucro_presumido">Lucro Presumido</option>
                        <option value="personalizado">Personalizado</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-200">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Usuário Admin
                      </label>
                      <input
                        type="text"
                        required
                        minLength={3}
                        value={regUsername}
                        onChange={(e) => setRegUsername(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Nome Completo
                      </label>
                      <input
                        type="text"
                        required
                        minLength={3}
                        value={regFullName}
                        onChange={(e) => setRegFullName(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Senha (mín. 6)
                      </label>
                      <input
                        type="password"
                        required
                        minLength={6}
                        value={regPassword}
                        onChange={(e) => setRegPassword(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-semibold transition-colors"
                  >
                    {loading ? 'Criando empresa...' : 'Criar Empresa e Entrar'}
                  </button>
                </form>
              )}
            </div>
          )}
        </div>

        <div className="mt-5 text-center text-xs text-slate-500 space-y-1">
          <p className="font-medium text-slate-600">Grupo 10 · Projeto StockControl</p>
          <p>
            Kayan Marques · Francivaldo Cabral · Gabriele Trajano · Antônio Gabriel · Letícia Lígia
          </p>
        </div>
      </div>
    </div>
  );
}
