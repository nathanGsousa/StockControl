import type { UnitType } from './types.ts';

export function formatCurrency(cents: number | null | undefined): string {
  const safe = typeof cents === 'number' && Number.isFinite(cents) ? cents : 0;
  return (safe / 100).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatPercentFromBps(bps: number | null | undefined): string {
  const safe = typeof bps === 'number' && Number.isFinite(bps) ? bps : 0;
  return `${(safe / 100).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}%`;
}

export function formatQty(qtyMilli: number | null | undefined, unit: UnitType = 'UN'): string {
  const safe = typeof qtyMilli === 'number' && Number.isFinite(qtyMilli) ? qtyMilli : 0;
  const value = safe / 1000;
  if (unit === 'UN' && safe % 1000 === 0) {
    return `${value.toLocaleString('pt-BR', { maximumFractionDigits: 0 })} un`;
  }
  const unitLabel = unit.toLowerCase();
  return `${value.toLocaleString('pt-BR', {
    minimumFractionDigits: unit === 'UN' ? 0 : 3,
    maximumFractionDigits: 3,
  })} ${unitLabel}`;
}

export function formatDateBR(value: string | null | undefined): string {
  if (!value) return '—';
  const datePart = value.slice(0, 10);
  const parts = datePart.split('-');
  if (parts.length === 3 && parts[0].length === 4) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
}

export function formatDateTimeBR(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return formatDateBR(value);
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  const hours = String(d.getHours()).padStart(2, '0');
  const mins = String(d.getMinutes()).padStart(2, '0');
  return `${day}/${month}/${year} ${hours}:${mins}`;
}

export function parseMoneyInputToCents(input: string | number): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return 0;
    return Math.round(input * 100);
  }
  const cleaned = input.trim().replace(/[R$\s]/g, '');
  if (!cleaned) return 0;
  // Handle Brazilian 1.234,56 or dot decimal 1234.56
  const normalized = cleaned.includes(',')
    ? cleaned.replace(/\./g, '').replace(',', '.')
    : cleaned;
  const num = Number(normalized);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}

export function parseQtyInputToMilli(input: string | number, allowsFraction: boolean): number {
  let num: number;
  if (typeof input === 'number') {
    num = input;
  } else {
    const cleaned = String(input).trim().replace(/\s/g, '');
    const normalized = cleaned.includes(',')
      ? cleaned.replace(/\./g, '').replace(',', '.')
      : cleaned;
    num = Number(normalized);
  }
  if (!Number.isFinite(num) || num <= 0) return 0;
  const milli = Math.round(num * 1000);
  if (!allowsFraction) {
    return Math.round(num) * 1000;
  }
  return milli;
}

export function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysIsoDate(baseIso: string, days: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + days);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}
