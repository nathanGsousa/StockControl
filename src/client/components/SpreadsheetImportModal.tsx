import { useState, type ChangeEvent } from 'react';
import { AlertCircle, Download, FileSpreadsheet, Upload, X } from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile } from '../api.ts';
import { formatCurrency, formatDateBR, formatQty } from '../../shared/formatters.ts';
import type {
  ProductImportPreviewRow,
  SupplierImportPreviewRow,
} from '../../shared/types.ts';

interface SpreadsheetImportModalProps {
  entityType: 'produtos' | 'fornecedores';
  onClose: () => void;
  onImported: () => Promise<void> | void;
  onToast: (type: 'success' | 'warning' | 'error', msg: string) => void;
}

type PreviewPayload =
  | {
      rows: ProductImportPreviewRow[];
      counts: { total: number; valid: number; duplicate: number; error: number };
    }
  | {
      rows: SupplierImportPreviewRow[];
      counts: { total: number; valid: number; duplicate: number; error: number };
    };

export function SpreadsheetImportModal({
  entityType,
  onClose,
  onImported,
  onToast,
}: SpreadsheetImportModalProps) {
  const [filename, setFilename] = useState(
    entityType === 'produtos' ? 'produtos.xlsx' : 'fornecedores.xlsx',
  );
  const [sourceSystem, setSourceSystem] = useState('Planilha Excel / CSV');
  const [csvText, setCsvText] = useState('');
  const [fileBase64, setFileBase64] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewPayload | null>(null);
  const [loading, setLoading] = useState(false);

  const baseApi =
    entityType === 'produtos' ? '/api/products/import' : '/api/suppliers/import';
  const title =
    entityType === 'produtos'
      ? 'Importar Produtos e Lotes via CSV ou XLSX'
      : 'Importar Fornecedores via CSV ou XLSX';

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFilename(file.name);
    setPreview(null);

    const lower = file.name.toLowerCase();
    if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        setFileBase64(result);
        setCsvText('');
      };
      reader.readAsDataURL(file);
    } else {
      const reader = new FileReader();
      reader.onload = () => {
        setCsvText(String(reader.result || ''));
        setFileBase64(null);
      };
      reader.readAsText(file, 'utf-8');
    }
  };

  const handleDownloadTemplate = async (format: 'csv' | 'xlsx') => {
    try {
      await downloadAuthenticatedFile(
        `/api/import/template?type=${entityType}&format=${format}`,
        `modelo-stockcontrol-${entityType}.${format}`,
      );
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handlePreview = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<PreviewPayload>(`${baseApi}/preview`, {
        method: 'POST',
        body: JSON.stringify({
          filename,
          csv_text: fileBase64 ? undefined : csvText,
          file_base64: fileBase64 || undefined,
        }),
      });
      setPreview(res);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleCommit = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{
        counts: { imported: number; duplicate: number; error: number };
      }>(`${baseApi}/commit`, {
        method: 'POST',
        body: JSON.stringify({
          filename,
          source_system: sourceSystem,
          csv_text: fileBase64 ? undefined : csvText,
          file_base64: fileBase64 || undefined,
        }),
      });
      onToast(
        'success',
        `Importação concluída: ${res.counts.imported} importado(s), ${res.counts.duplicate} duplicado(s), ${res.counts.error} erro(s).`,
      );
      await onImported();
      onClose();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const canPreview = Boolean(fileBase64 || csvText.trim());

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white border border-slate-200 rounded-xl max-w-4xl w-full p-6 space-y-4 my-8">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
          <div>
            <h4 className="font-semibold text-slate-900 flex items-center gap-2">
              <FileSpreadsheet className="w-5 h-5 text-blue-700" />
              {title}
            </h4>
            <p className="text-xs text-slate-500 mt-0.5">
              Envie planilhas <strong>.xlsx</strong>, <strong>.xls</strong> ou{' '}
              <strong>.csv</strong>, valide os registros antes de gravar e evite duplicidades.
            </p>
          </div>
          <button type="button" onClick={onClose}>
            <X className="w-5 h-5 text-slate-400" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs">
          <span className="text-slate-600">
            Baixe uma planilha modelo pronta para preenchimento:
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleDownloadTemplate('xlsx')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-medium hover:bg-slate-100"
            >
              <Download className="w-3.5 h-3.5 text-emerald-700" />
              Modelo XLSX
            </button>
            <button
              type="button"
              onClick={() => handleDownloadTemplate('csv')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-medium hover:bg-slate-100"
            >
              <Download className="w-3.5 h-3.5 text-blue-700" />
              Modelo CSV
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div>
            <label className="block font-medium text-slate-700 mb-1">Arquivo CSV ou XLSX</label>
            <label className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 py-2 cursor-pointer hover:bg-slate-50">
              <Upload className="w-4 h-4 text-blue-700 shrink-0" />
              <span className="truncate">{filename}</span>
              <input
                type="file"
                accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                onChange={handleFileChange}
                className="hidden"
              />
            </label>
          </div>

          <div>
            <label className="block font-medium text-slate-700 mb-1">Origem da Planilha</label>
            <input
              type="text"
              value={sourceSystem}
              onChange={(e) => setSourceSystem(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>

          <div className="flex items-end gap-2">
            <button
              type="button"
              onClick={handlePreview}
              disabled={!canPreview || loading}
              className="flex-1 py-2 px-3 rounded-lg border border-blue-600 text-blue-700 font-semibold hover:bg-blue-50 disabled:opacity-50"
            >
              {loading ? 'Validando...' : 'Pré-visualizar'}
            </button>
            {preview && preview.counts.valid > 0 && (
              <button
                type="button"
                onClick={handleCommit}
                disabled={loading}
                className="flex-1 py-2 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold disabled:opacity-50"
              >
                Importar ({preview.counts.valid})
              </button>
            )}
          </div>
        </div>

        {fileBase64 ? (
          <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 text-xs text-blue-900 flex items-center justify-between">
            <span>
              Planilha Excel carregada: <strong className="font-mono">{filename}</strong>. Clique em{' '}
              <strong>Pré-visualizar</strong> para conferir os dados extraídos.
            </span>
            <button
              type="button"
              onClick={() => {
                setFileBase64(null);
                setPreview(null);
              }}
              className="text-blue-700 font-semibold hover:underline"
            >
              Limpar arquivo
            </button>
          </div>
        ) : (
          <textarea
            rows={4}
            value={csvText}
            onChange={(e) => {
              setCsvText(e.target.value);
              setPreview(null);
            }}
            placeholder="Selecione um arquivo .xlsx / .csv acima ou cole aqui o conteúdo CSV..."
            className="w-full rounded-lg border border-slate-300 p-3 font-mono text-xs focus:border-blue-600 focus:outline-none"
          />
        )}

        {preview && (
          <div className="space-y-3 pt-2 border-t border-slate-200">
            <div className="flex flex-wrap items-center gap-4 text-xs font-medium">
              <span className="text-slate-700">Total: {preview.counts.total}</span>
              <span className="text-emerald-700">Válidos: {preview.counts.valid}</span>
              <span className="text-amber-700">Duplicados: {preview.counts.duplicate}</span>
              <span className="text-red-600">Erros: {preview.counts.error}</span>
            </div>

            <div className="overflow-x-auto max-h-64 overflow-y-auto border border-slate-200 rounded-lg">
              {entityType === 'produtos' ? (
                <table className="w-full text-xs">
                  <thead className="bg-slate-50">
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="text-left p-2">Linha</th>
                      <th className="text-left p-2">SKU</th>
                      <th className="text-left p-2">Produto</th>
                      <th className="text-left p-2">Categoria</th>
                      <th className="text-right p-2">Venda</th>
                      <th className="text-left p-2">Lote / Qtd</th>
                      <th className="text-left p-2">Validação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(preview.rows as ProductImportPreviewRow[]).map((r) => (
                      <tr key={r.row_number}>
                        <td className="p-2 font-mono">{r.row_number}</td>
                        <td className="p-2 font-mono text-slate-700">{r.sku}</td>
                        <td className="p-2 text-slate-900">{r.name}</td>
                        <td className="p-2 text-slate-600">{r.category_name}</td>
                        <td className="p-2 text-right font-mono tabular-nums">
                          {formatCurrency(r.sale_price_cents)}
                        </td>
                        <td className="p-2 text-slate-600">
                          {r.lot_qty_milli > 0
                            ? `${r.lot_code} (${formatQty(r.lot_qty_milli, r.unit_type)}${r.lot_expiry_date ? ` · val. ${formatDateBR(r.lot_expiry_date)}` : ''})`
                            : 'Sem lote inicial'}
                        </td>
                        <td className="p-2">
                          {r.status === 'valido' ? (
                            <span className="text-emerald-700 font-medium">
                              {r.action_type === 'add_lot_existing' ? 'Novo Lote' : 'Novo Produto'}
                            </span>
                          ) : r.status === 'duplicado' ? (
                            <span className="text-amber-700 font-medium inline-flex items-center gap-1">
                              <AlertCircle className="w-3.5 h-3.5" />
                              {r.reason}
                            </span>
                          ) : (
                            <span className="text-red-600 font-medium">{r.reason}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <table className="w-full text-xs">
                  <thead className="bg-slate-50">
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="text-left p-2">Linha</th>
                      <th className="text-left p-2">Fornecedor</th>
                      <th className="text-left p-2">Documento</th>
                      <th className="text-left p-2">Contato</th>
                      <th className="text-left p-2">Validação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(preview.rows as SupplierImportPreviewRow[]).map((r) => (
                      <tr key={r.row_number}>
                        <td className="p-2 font-mono">{r.row_number}</td>
                        <td className="p-2 text-slate-900 font-medium">{r.name}</td>
                        <td className="p-2 font-mono text-slate-600">{r.document || '—'}</td>
                        <td className="p-2 text-slate-600">
                          {r.phone || '—'} {r.email ? `· ${r.email}` : ''}
                        </td>
                        <td className="p-2">
                          {r.status === 'valido' ? (
                            <span className="text-emerald-700 font-medium">Pronto</span>
                          ) : r.status === 'duplicado' ? (
                            <span className="text-amber-700 font-medium inline-flex items-center gap-1">
                              <AlertCircle className="w-3.5 h-3.5" />
                              {r.reason}
                            </span>
                          ) : (
                            <span className="text-red-600 font-medium">{r.reason}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
