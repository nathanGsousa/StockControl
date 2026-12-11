import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { KeyRound, LogOut, Pencil, Plus, Power, Shield, Users, X } from 'lucide-react';
import { apiRequest } from '../api.ts';
import { formatDateTimeBR } from '../../shared/formatters.ts';
import type { RoleSlug, UserPublic } from '../../shared/types.ts';

interface ManagedUser {
  id: number;
  username: string;
  full_name: string;
  role_id: number;
  role_slug: RoleSlug;
  role_name: string;
  active: boolean;
  is_demo: boolean;
  created_at: string;
}

interface RoleRecord {
  id: number;
  slug: RoleSlug;
  name: string;
  description: string;
  permission_keys: string[];
}

interface PermissionRecord {
  id: number;
  key: string;
  description: string;
}

export function UsersView({
  currentUser,
  onToast,
}: {
  currentUser: UserPublic;
  onToast: (type: 'success' | 'warning' | 'error', msg: string) => void;
}) {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [roles, setRoles] = useState<RoleRecord[]>([]);
  const [permissions, setPermissions] = useState<PermissionRecord[]>([]);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ManagedUser | null>(null);
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [roleSlug, setRoleSlug] = useState<RoleSlug>('cashier');

  const loadUsers = useCallback(async () => {
    try {
      const [uRes, rRes] = await Promise.all([
        apiRequest<{ users: ManagedUser[] }>('/api/users'),
        apiRequest<{ roles: RoleRecord[]; permissions: PermissionRecord[] }>('/api/roles'),
      ]);
      setUsers(uRes.users);
      setRoles(rRes.roles);
      setPermissions(rRes.permissions);
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  }, [onToast]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  const openModal = (u: ManagedUser | null) => {
    setEditing(u);
    setUsername(u?.username || '');
    setFullName(u?.full_name || '');
    setPassword('');
    setRoleSlug(u?.role_slug || 'cashier');
    setModalOpen(true);
  };

  const handleSaveUser = async (e: FormEvent) => {
    e.preventDefault();
    try {
      if (editing) {
        await apiRequest(`/api/users/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            full_name: fullName,
            role_slug: roleSlug,
            new_password: password || undefined,
          }),
        });
        onToast('success', 'Usuário atualizado com sucesso.');
      } else {
        await apiRequest('/api/users', {
          method: 'POST',
          body: JSON.stringify({
            username,
            full_name: fullName,
            password,
            role_slug: roleSlug,
          }),
        });
        onToast('success', 'Usuário cadastrado com sucesso.');
      }
      setModalOpen(false);
      await loadUsers();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleToggleActive = async (u: ManagedUser) => {
    try {
      await apiRequest(`/api/users/${u.id}`, {
        method: 'PUT',
        body: JSON.stringify({ active: !u.active }),
      });
      onToast('success', `Usuário ${u.active ? 'inativado' : 'reativado'}.`);
      await loadUsers();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleRevokeSessions = async (u: ManagedUser) => {
    try {
      const res = await apiRequest<{ revokedCount: number }>(`/api/users/${u.id}/revoke-sessions`, {
        method: 'POST',
      });
      onToast('success', `${res.revokedCount} sessão(ões) ativa(s) revogada(s).`);
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const cashierRole = roles.find((r) => r.slug === 'cashier');

  const toggleCashierPerm = async (permKey: string) => {
    if (!cashierRole) return;
    const exists = cashierRole.permission_keys.includes(permKey);
    const nextKeys = exists
      ? cashierRole.permission_keys.filter((k) => k !== permKey)
      : [...cashierRole.permission_keys, permKey];
    try {
      await apiRequest(`/api/roles/${cashierRole.id}/permissions`, {
        method: 'PUT',
        body: JSON.stringify({ permission_keys: nextKeys }),
      });
      onToast('success', 'Permissões do Operador de Caixa atualizadas no servidor.');
      await loadUsers();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Users className="w-5 h-5 text-blue-700" />
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Usuários e Controle de Sessões
              </h3>
              <p className="text-xs text-slate-500">
                Senhas armazenadas com hash criptográfico scrypt e sal aleatório
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => openModal(null)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            Novo Usuário
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-500">
                <th className="text-left py-2.5">Usuário</th>
                <th className="text-left py-2.5">Nome Completo</th>
                <th className="text-left py-2.5">Perfil</th>
                <th className="text-left py-2.5">Criado em</th>
                <th className="text-left py-2.5">Status</th>
                <th className="text-right py-2.5">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.map((u) => (
                <tr key={u.id} className={!u.active ? 'opacity-55' : ''}>
                  <td className="py-2.5 font-mono text-xs font-semibold text-slate-900">
                    {u.username}
                  </td>
                  <td className="py-2.5 text-slate-800">{u.full_name}</td>
                  <td className="py-2.5 text-xs">
                    <span
                      className={
                        u.role_slug === 'admin'
                          ? 'text-blue-700 font-semibold'
                          : 'text-slate-700 font-medium'
                      }
                    >
                      {u.role_name}
                    </span>
                  </td>
                  <td className="py-2.5 font-mono tabular-nums text-xs text-slate-500">
                    {formatDateTimeBR(u.created_at)}
                  </td>
                  <td className="py-2.5 text-xs">
                    <span className={u.active ? 'text-emerald-700 font-medium' : 'text-red-600'}>
                      {u.active ? 'Ativo' : 'Inativo'}
                    </span>
                  </td>
                  <td className="py-2.5 text-right space-x-2.5 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => openModal(u)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Editar / Senha
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRevokeSessions(u)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:underline"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      Revogar Sessões
                    </button>
                    {u.id !== currentUser.id && (
                      <button
                        type="button"
                        onClick={() => handleToggleActive(u)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 hover:underline"
                      >
                        <Power className="w-3.5 h-3.5" />
                        {u.active ? 'Inativar' : 'Ativar'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* RBAC Matrix */}
      {cashierRole && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Shield className="w-5 h-5 text-blue-700" />
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Matriz de Permissões (Aplicada no Back-end)
              </h3>
              <p className="text-xs text-slate-500">
                O Administrador possui acesso total garantido; ajuste abaixo as permissões do
                Operador de Caixa
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {permissions.map((perm) => {
              const checked = cashierRole.permission_keys.includes(perm.key);
              return (
                <label
                  key={perm.id}
                  className="flex items-center justify-between gap-3 border border-slate-200 rounded-lg px-3.5 py-2.5 text-xs cursor-pointer hover:bg-slate-50"
                >
                  <div>
                    <p className="font-medium text-slate-900">{perm.description}</p>
                    <p className="font-mono text-[11px] text-slate-400">{perm.key}</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleCashierPerm(perm.key)}
                    className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                  />
                </label>
              );
            })}
          </div>
        </div>
      )}

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveUser}
            className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h4 className="font-semibold text-slate-900 flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-blue-700" />
                {editing ? `Editar ${editing.username}` : 'Novo Usuário'}
              </h4>
              <button type="button" onClick={() => setModalOpen(false)}>
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>

            {!editing && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Nome de Usuário (login)
                </label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Nome Completo
              </label>
              <input
                type="text"
                required
                minLength={3}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Perfil de Acesso
              </label>
              <select
                value={roleSlug}
                onChange={(e) => setRoleSlug(e.target.value as RoleSlug)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="cashier">Operador de caixa</option>
                <option value="admin">Administrador (Superusuário)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {editing ? 'Nova Senha (deixe em branco para manter)' : 'Senha (mín. 6 caracteres)'}
              </label>
              <input
                type="password"
                required={!editing}
                minLength={editing ? undefined : 6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-sm"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold"
              >
                Salvar Usuário
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
