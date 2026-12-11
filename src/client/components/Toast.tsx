import { CheckCircle2, AlertTriangle, XCircle, X } from 'lucide-react';

export interface ToastItem {
  id: string;
  type: 'success' | 'warning' | 'error';
  message: string;
}

export function ToastContainer({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-md w-full px-4 sm:px-0 pointer-events-none"
    >
      {toasts.map((t) => {
        const styles =
          t.type === 'success'
            ? 'bg-white border-emerald-200 text-slate-900'
            : t.type === 'warning'
              ? 'bg-white border-amber-300 text-slate-900'
              : 'bg-white border-red-300 text-slate-900';

        const Icon =
          t.type === 'success'
            ? CheckCircle2
            : t.type === 'warning'
              ? AlertTriangle
              : XCircle;

        const iconColor =
          t.type === 'success'
            ? 'text-emerald-600'
            : t.type === 'warning'
              ? 'text-amber-600'
              : 'text-red-600';

        return (
          <div
            key={t.id}
            className={`pointer-events-auto flex items-start gap-3 rounded-xl border px-4 py-3 shadow-sm transition-all duration-150 ${styles}`}
          >
            <Icon className={`w-5 h-5 shrink-0 mt-0.5 ${iconColor}`} />
            <p className="text-sm leading-snug flex-1">{t.message}</p>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              className="text-slate-400 hover:text-slate-600 p-0.5 rounded"
              aria-label="Fechar aviso"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
