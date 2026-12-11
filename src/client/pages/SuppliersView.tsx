import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { FileSpreadsheet, Pencil, Plus, Power, Search, Truck, X } from 'lucide-react';
import { apiRequest } from '../api.ts';
import { SpreadsheetImportModal } from '../components/SpreadsheetImportModal.tsx';
import { hasPermission, PERMISSIONS } from '../../shared/permissions.ts';
import type { Supplier, UserPublic } from '../../shared/types.ts';

export function SuppliersView({
  user,
  onToast,
}: {
  user: UserPublic;
  onToast: (type: 'success' | 'warning' | 'error', msg: string) => void;
}) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [editing, setEditing] = useState<Supplier | null>(null);

  const [name, setName] = useState('');
  const [doc, setDoc] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');

  const canWrite = hasPermission(user.permissions, PERMISSIONS.SUPPLIERS_WRITE);

  const loadSuppliers = useCallback(async () => {
    try {
      const res = await apiRequest<{ suppliers: Supplier[] }>('/api/suppliers');
      setSuppliers(res.suppliers);
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  }, [onToast]);

  useEffect(() => {
    loadSuppliers();
  }, [loadSuppliers]);

  const openModal = (s: Supplier | null) => {
    setEditing(s);
    setName(s?.name || '');
    setDoc(s?.document || '');
    setPhone(s?.phone || '');
    setEmail(s?.email || '');
    setAddress(s?.address || '');
    setModalOpen(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const payload = { name, document: doc, phone, email, address };
      if (editing) {
        await apiRequest(`/api/suppliers/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onToast('success', 'Fornecedor atualizado.');
      } else {
        await apiRequest('/api/suppliers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onToast('success', 'Fornecedor cadastrado.');
      }
      setModalOpen(false);
      await loadSuppliers();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleToggle = async (s: Supplier) => {
    try {
      await apiRequest(`/api/suppliers/${s.id}`, {
        method: 'PUT',
        body: JSON.stringify({ active: !s.active }),
      });
      onToast('success', `Fornecedor ${s.active ? 'inativado' : 'reativado'}.`);
      await loadSuppliers();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const filtered = suppliers.filter((s) =>
    s.name.toLowerCase().includes(search.trim().toLowerCase()),
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-white border border-slate-200 rounded-xl p-4">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Pesquisar fornecedor..."
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 text-sm"
          />
        </div>

        {canWrite && (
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
              onClick={() => openModal(null)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              Novo Fornecedor
            </button>
          </div>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-5 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-xs text-slate-500">
              <th className="text-left py-2.5 font-medium">Fornecedor</th>
              <th className="text-left py-2.5 font-medium">CNPJ / Documento</th>
              <th className="text-left py-2.5 font-medium">Contato</th>
              <th className="text-left py-2.5 font-medium">Endereço</th>
              <th className="text-left py-2.5 font-medium">Status</th>
              {canWrite && <th className="text-right py-2.5 font-medium">Ações</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.map((s) => (
              <tr key={s.id} className={`hover:bg-slate-50 ${!s.active ? 'opacity-55' : ''}`}>
                <td className="py-3 font-medium text-slate-900 flex items-center gap-2">
                  <Truck className="w-4 h-4 text-blue-700 shrink-0" />
                  {s.name}
                </td>
                <td className="py-3 font-mono text-xs text-slate-600">{s.document || '—'}</td>
                <td className="py-3 text-xs text-slate-600">
                  {s.phone || '—'} {s.email ? `· ${s.email}` : ''}
                </td>
                <td className="py-3 text-xs text-slate-600">{s.address || '—'}</td>
                <td className="py-3 text-xs">
                  <span className={s.active ? 'text-emerald-700 font-medium' : 'text-slate-500'}>
                    {s.active ? 'Ativo' : 'Inativo'}
                  </span>
                </td>
                {canWrite && (
                  <td className="py-3 text-right space-x-2 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => openModal(s)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Editar
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggle(s)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 hover:underline"
                    >
                      <Power className="w-3.5 h-3.5" />
                      {s.active ? 'Inativar' : 'Ativar'}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleSave}
            className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h4 className="font-semibold text-slate-900">
                {editing ? 'Editar Fornecedor' : 'Cadastrar Fornecedor'}
              </h4>
              <button type="button" onClick={() => setModalOpen(false)}>
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Razão Social / Nome</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">CNPJ / CPF</label>
                <input
                  type="text"
                  value={doc}
                  onChange={(e) => setDoc(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Telefone</label>
                <input
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">E-mail</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Endereço</label>
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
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
                Salvar
              </button>
            </div>
          </form>
        </div>
      )}

      {importModalOpen && (
        <SpreadsheetImportModal
          entityType="fornecedores"
          onClose={() => setImportModalOpen(false)}
          onImported={loadSuppliers}
          onToast={onToast}
        />
      )}
    </div>
  );
}
