import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';

export function useApi<T>(path: string | null, intervalMs?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(path !== null);
  const seq = useRef(0);

  const load = useCallback(
    async (quiet = false) => {
      if (path === null) return;
      const mine = ++seq.current;
      if (!quiet) setLoading(true);
      try {
        const result = await api.get<T>(path);
        if (mine === seq.current) {
          setData(result);
          setError(null);
        }
      } catch (err) {
        if (mine === seq.current) setError(err instanceof Error ? err.message : 'Failed to load');
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [path],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!intervalMs) return;
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, intervalMs);
    return () => window.clearInterval(t);
  }, [load, intervalMs]);

  return { data, error, loading, reload: () => load(true), setData };
}
