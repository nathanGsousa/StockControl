let inMemoryToken: string | null = null;
let currentCompanyId: number | null = null;
let onUnauthorizedCallback: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
  if (!token) {
    currentCompanyId = null;
  }
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export function setCurrentCompanyId(companyId: number | null): void {
  currentCompanyId = companyId;
}

export function getCurrentCompanyId(): number | null {
  return currentCompanyId;
}

export function setUnauthorizedHandler(cb: () => void): void {
  onUnauthorizedCallback = cb;
}

const PUBLIC_AUTH_PATHS = new Set([
  '/api/auth/status',
  '/api/auth/login',
  '/api/auth/bootstrap-admin',
  '/api/auth/register-company',
]);

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const isPublicAuth = PUBLIC_AUTH_PATHS.has(path);
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  if (!isPublicAuth && inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  if (!isPublicAuth && currentCompanyId !== null) {
    headers.set('x-company-id', String(currentCompanyId));
  }

  const res = await fetch(path, {
    ...options,
    headers,
  });

  if (res.status === 401 && !isPublicAuth) {
    inMemoryToken = null;
    currentCompanyId = null;
    if (onUnauthorizedCallback) onUnauthorizedCallback();
  }

  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    let errorMessage = `Erro ${res.status} ao comunicar com o servidor.`;
    if (contentType.includes('application/json')) {
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (data?.error) errorMessage = data.error;
    }
    throw new Error(errorMessage);
  }

  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }
  return (await res.text()) as unknown as T;
}

export async function downloadAuthenticatedFile(url: string, filename: string): Promise<void> {
  const headers = new Headers();
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  if (currentCompanyId !== null) {
    headers.set('x-company-id', String(currentCompanyId));
  }
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Falha ao exportar arquivo.' }));
    throw new Error(err.error || 'Falha ao exportar arquivo.');
  }
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objUrl);
}
