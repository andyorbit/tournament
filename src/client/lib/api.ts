import { useCallback, useEffect, useRef, useState } from 'react';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers: opts.body !== undefined ? { 'content-type': 'application/json' } : {},
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
      signal: opts.signal,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, 'offline', 'Could not reach the server. Check your connection.');
  }
  const ct = res.headers.get('content-type') ?? '';
  const data = ct.includes('json') ? await res.json() : await res.text();
  if (!res.ok) {
    const d = data as { error?: string; message?: string; details?: unknown };
    throw new ApiError(res.status, d.error ?? 'error', d.message ?? `Request failed (${res.status})`, d.details);
  }
  return data as T;
}

export const put = <T = unknown>(path: string, body: unknown) => api<T>(path, { method: 'PUT', body });
export const del = <T = unknown>(path: string) => api<T>(path, { method: 'DELETE' });

/** Data hook with reload, optional polling, and abort on unmount. */
export function useApi<T>(path: string | null, opts: { poll?: number } = {}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(!!path);
  const ctrl = useRef<AbortController | null>(null);
  const load = useCallback(
    async (quiet = false) => {
      if (!path) return;
      ctrl.current?.abort();
      const c = new AbortController();
      ctrl.current = c;
      if (!quiet) setLoading(true);
      try {
        const d = await api<T>(path, { signal: c.signal });
        setData(d);
        setError(null);
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setError(e as ApiError);
      } finally {
        if (!c.signal.aborted) setLoading(false);
      }
    },
    [path],
  );
  useEffect(() => {
    setData(null);
    void load();
    return () => ctrl.current?.abort();
  }, [load]);
  useEffect(() => {
    if (!opts.poll) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, opts.poll);
    return () => clearInterval(t);
  }, [opts.poll, load]);
  return { data, error, loading, reload: () => load(true), setData };
}

export function idemKey() {
  return crypto.randomUUID();
}

export const mediaUrl = (id: string | null | undefined, variant: 'thumb' | 'medium' | 'original' = 'medium') => (id ? `/media/${id}${variant === 'original' ? '' : `/${variant}`}` : null);
