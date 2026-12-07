import { useEffect, useState } from 'react';
import type { DirectoryPersonDto } from '../../../src/dashboard/contract';
import { api } from '../api';
import { personLine } from '../format';
import { Chip, RoleChip } from './ui';

export function PersonSearch({
  onPick,
  placeholder = 'Search by name, ID or department…',
  autoFocus,
}: {
  onPick: (p: DirectoryPersonDto) => void;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<DirectoryPersonDto[] | null>(null);

  useEffect(() => {
    const query = q.trim();
    if (!query) {
      setResults(null);
      return;
    }
    let alive = true;
    const t = window.setTimeout(async () => {
      try {
        const r = await api.get<DirectoryPersonDto[]>(`/people?q=${encodeURIComponent(query)}`);
        if (alive) setResults(r.filter((p) => p.active).slice(0, 20));
      } catch {
        if (alive) setResults([]);
      }
    }, 200);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [q]);

  return (
    <div>
      <input
        className="input"
        style={{ width: '100%' }}
        placeholder={placeholder}
        value={q}
        autoFocus={autoFocus}
        onChange={(e) => setQ(e.target.value)}
        aria-label="Search people"
      />
      {results ? (
        <div className="people-results">
          {results.length === 0 ? (
            <div className="muted" style={{ padding: 12 }}>No active employee matches “{q}”.</div>
          ) : (
            results.map((p) => (
              <button
                key={p.empId}
                type="button"
                onClick={() => {
                  onPick(p);
                  setQ('');
                }}
              >
                <span>
                  <b>{p.name}</b> <span className="muted">· {p.empId}</span>
                  <div className="cell-sub">{personLine(p)}</div>
                </span>
                <span className="row" style={{ gap: 4 }}>
                  {p.sameNameCount > 0 ? <Chip tone="amber">Same name ×{p.sameNameCount + 1}</Chip> : null}
                  <RoleChip role={p.role} />
                </span>
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
