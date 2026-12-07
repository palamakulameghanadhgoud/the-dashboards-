import { useEffect, useMemo, useRef, useState } from 'react';
import type { ContactPersonDto, ContactsDto } from '../../../src/dashboard/contract';
import { CallDialog, ClipSettings, MessageDialog, type Recipients } from '../components/CallDialogs';
import { Chip, Loadable, PageHead } from '../components/ui';
import { useApi } from '../hooks';

type Dialog = { kind: 'call' | 'message'; recipients: Recipients } | { kind: 'clips' } | null;

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);

const one = (p: ContactPersonDto): Recipients => ({ empIds: [p.empId], label: p.name });

export function ContactsPage() {
  const { data, error, loading } = useApi<ContactsDto>('/contacts');
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<Dialog>(null);
  const search = useRef<HTMLInputElement>(null);

  const departments = useMemo(() => {
    const map = new Map<string, ContactPersonDto[]>();
    for (const p of data?.people ?? []) {
      if (p.role !== 'employee') continue;
      const key = p.department ?? 'No department';
      map.set(key, [...(map.get(key) ?? []), p]);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [data]);

  const needle = q.trim().toLowerCase();
  const matches = (p: ContactPersonDto) =>
    !needle || [p.name, p.empId, p.department ?? '', p.designation ?? ''].some((s) => s.toLowerCase().includes(needle));

  const hods = data?.hods ?? [];
  const selection = (data?.people ?? []).filter((p) => selected.has(p.empId));
  const selRecipients: Recipients = { empIds: [...selected], label: selection.length === 1 ? selection[0]!.name : `${selection.length} people` };

  const toggle = (empId: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(empId)) n.delete(empId);
      else n.add(empId);
      return n;
    });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dialog || isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const n = Number(e.key);
      if (Number.isInteger(n) && n >= 1 && n <= 9 && hods[n - 1]) {
        e.preventDefault();
        setDialog({ kind: 'call', recipients: one(hods[n - 1]!) });
        return;
      }
      const shifted = '!@#$%^&*('.indexOf(e.key);
      if (shifted >= 0 && hods[shifted]) {
        e.preventDefault();
        setDialog({ kind: 'message', recipients: one(hods[shifted]!) });
        return;
      }
      if (e.key === '/') {
        e.preventDefault();
        search.current?.focus();
      } else if (e.key.toLowerCase() === 'h' && hods.length) {
        setDialog({ kind: 'call', recipients: { hodsOnly: true, label: `all HoDs (${hods.length})` } });
      } else if (e.key.toLowerCase() === 'c' && selected.size) {
        setDialog({ kind: 'call', recipients: selRecipients });
      } else if (e.key.toLowerCase() === 'm' && selected.size) {
        setDialog({ kind: 'message', recipients: selRecipients });
      } else if (e.key === 'Escape') {
        setSelected(new Set());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <>
      <PageHead
        title="Call & message"
        sub={
          <>
            Reach one person, a department or all HoDs at once.{' '}
            {data && !data.callsLive ? <Chip tone="amber">Calls in test mode</Chip> : data ? <Chip tone="green">Calls live</Chip> : null}
          </>
        }
        actions={
          <>
            <button className="btn" onClick={() => setDialog({ kind: 'clips' })}>🎙️ Recordings & call log</button>
            {hods.length ? (
              <>
                <button className="btn" onClick={() => setDialog({ kind: 'message', recipients: { hodsOnly: true, label: `all HoDs (${hods.length})` } })}>💬 Message all HoDs</button>
                <button className="btn primary" onClick={() => setDialog({ kind: 'call', recipients: { hodsOnly: true, label: `all HoDs (${hods.length})` } })}>📞 Call all HoDs</button>
              </>
            ) : null}
          </>
        }
      />
      <Loadable data={data} error={error} loading={loading}>
        {() => (
          <>
            <div className="card card-pad" style={{ marginBottom: 16 }}>
              <div className="row" style={{ marginBottom: 10 }}>
                <h2 className="card-title" style={{ margin: 0 }}>HoD speed dial</h2>
                <span className="spacer" />
                <span className="muted small">
                  Press <span className="kbd">1</span>–<span className="kbd">9</span> to call · <span className="kbd">Shift</span>+number to message · <span className="kbd">H</span> call all HoDs
                </span>
              </div>
              {hods.length === 0 ? (
                <div className="muted small">No HoDs found. Set the designation to “Head of Department” or “HoD” in the Staff directory.</div>
              ) : (
                <div className="speed-grid">
                  {hods.map((p, i) => (
                    <div key={p.empId} className={`speed ${selected.has(p.empId) ? 'selected' : ''}`} onClick={() => toggle(p.empId)}>
                      {i < 9 ? <span className="key">{i + 1}</span> : null}
                      <span className="cell-title">{p.name}</span>
                      <span className="cell-sub">{p.department ?? '—'}{p.telegramLinked ? '' : ' · not on Telegram'}</span>
                      <div className="speed-actions" onClick={(e) => e.stopPropagation()}>
                        <button className="btn small" onClick={() => setDialog({ kind: 'call', recipients: one(p) })}>📞 Call</button>
                        <button className="btn small" onClick={() => setDialog({ kind: 'message', recipients: one(p) })}>💬</button>
                        {p.phone ? <a className="btn small" href={`tel:+91${p.phone}`} title="Dial from this device">☎</a> : null}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="toolbar">
              <input ref={search} className="input" placeholder="Search name, ID, department…  (press /)" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 320 }} />
              <button className="btn small" onClick={() => setOpen(new Set(departments.map(([d]) => d)))}>Expand all</button>
              <button className="btn small" onClick={() => setOpen(new Set())}>Collapse all</button>
            </div>

            <div className="card">
              {departments.map(([dept, people]) => {
                const shown = people.filter(matches);
                if (needle && shown.length === 0) return null;
                const expanded = !!needle || open.has(dept);
                const allSel = people.every((p) => selected.has(p.empId));
                const deptHods = people.filter((p) => p.isHod).length;
                return (
                  <div className="dept" key={dept}>
                    <div className="dept-head">
                      <input
                        type="checkbox"
                        aria-label={`Select ${dept}`}
                        checked={allSel}
                        onChange={() =>
                          setSelected((s) => {
                            const n = new Set(s);
                            for (const p of people) {
                              if (allSel) n.delete(p.empId);
                              else n.add(p.empId);
                            }
                            return n;
                          })
                        }
                      />
                      <button className="link-btn" onClick={() => setOpen((o) => { const n = new Set(o); if (n.has(dept)) n.delete(dept); else n.add(dept); return n; })}>
                        {expanded ? '▾' : '▸'} <b>{dept}</b>
                      </button>
                      <span className="muted small">{people.length} people</span>
                      <span className="spacer" />
                      <button className="btn small" onClick={() => setDialog({ kind: 'message', recipients: { departments: [dept], label: `${dept} (${people.length})` } })}>💬 Message dept</button>
                      <button className="btn small" onClick={() => setDialog({ kind: 'call', recipients: { departments: [dept], label: `${dept} (${people.length})` } })}>📞 Call dept</button>
                      {deptHods ? (
                        <button className="btn small" onClick={() => setDialog({ kind: 'call', recipients: { departments: [dept], hodsOnly: true, label: `${dept} HoD` } })}>📞 HoD</button>
                      ) : null}
                    </div>
                    {expanded
                      ? shown.map((p) => (
                          <div className="person-row" key={p.empId}>
                            <input type="checkbox" checked={selected.has(p.empId)} onChange={() => toggle(p.empId)} aria-label={`Select ${p.name}`} />
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div className="cell-title">
                                {p.name} <span className="muted" style={{ fontWeight: 500 }}>· {p.empId}</span> {p.isHod ? <Chip tone="violet">HoD</Chip> : null}
                              </div>
                              <div className="cell-sub">
                                {p.designation ?? '—'} {p.telegramLinked ? '' : '· not on Telegram'}
                              </div>
                            </div>
                            <button className="btn small" onClick={() => setDialog({ kind: 'call', recipients: one(p) })}>📞</button>
                            <button className="btn small" onClick={() => setDialog({ kind: 'message', recipients: one(p) })}>💬</button>
                            {p.phone ? <a className="btn small" href={`tel:+91${p.phone}`} title="Dial from this device">☎</a> : null}
                          </div>
                        ))
                      : null}
                  </div>
                );
              })}
            </div>

            {selected.size > 0 ? (
              <div className="sel-bar">
                <b>{selected.size} selected</b>
                <span className="small" style={{ opacity: 0.8 }}>{selection.slice(0, 4).map((p) => p.name).join(', ')}{selection.length > 4 ? '…' : ''}</span>
                <span className="spacer" />
                <button className="btn small" onClick={() => setSelected(new Set())}>Clear (Esc)</button>
                <button className="btn small" onClick={() => setDialog({ kind: 'message', recipients: selRecipients })}>💬 Message (M)</button>
                <button className="btn small primary" onClick={() => setDialog({ kind: 'call', recipients: selRecipients })}>📞 Call (C)</button>
              </div>
            ) : null}
          </>
        )}
      </Loadable>

      {dialog?.kind === 'call' ? <CallDialog recipients={dialog.recipients} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'message' ? <MessageDialog recipients={dialog.recipients} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'clips' ? <ClipSettings onClose={() => setDialog(null)} /> : null}
    </>
  );
}
