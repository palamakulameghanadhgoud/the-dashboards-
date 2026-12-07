import { useRef, useState } from 'react';
import type { ImportPlanDto } from '../../../src/dashboard/contract';
import { api } from '../api';
import { useToast } from '../toast';
import { Chip } from './ui';

const ACTION_TONE = { create: 'green', update: 'teal', unchanged: 'grey', error: 'red' } as const;
const ACTION_LABEL = { create: 'Add', update: 'Update', unchanged: 'No change', error: 'Problem' } as const;

/** Upload an Excel sheet → preview every change → apply. */
export function StaffImportButton({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [plan, setPlan] = useState<ImportPlanDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState(true);
  const [showUnchanged, setShowUnchanged] = useState(false);

  const close = () => {
    setFile(null);
    setPlan(null);
    if (input.current) input.current.value = '';
  };

  const preview = async (f: File) => {
    setBusy(true);
    try {
      setFile(f);
      setPlan(await api.upload<ImportPlanDto>('/staff/import?apply=0', f));
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not read the file', 'error');
      close();
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await api.upload<ImportPlanDto>(`/staff/import?apply=1&invite=${invite ? 1 : 0}`, file);
      const inv = r.invites ? ` · ${r.invites.sent} bot invite(s) emailed` : '';
      toast(`Saved: ${r.counts.create} added, ${r.counts.update} updated${r.counts.error ? `, ${r.counts.error} problem row(s)` : ''}${inv}.`, r.counts.error ? 'error' : 'ok');
      setPlan(r);
      onDone();
      if (!r.counts.error) close();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Import failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const changes = plan ? plan.counts.create + plan.counts.update : 0;
  const rows = plan?.rows.filter((r) => showUnchanged || r.action !== 'unchanged') ?? [];

  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void preview(f);
        }}
      />
      <button className="btn" disabled={busy} onClick={() => input.current?.click()}>⬆ Upload Excel</button>
      {plan ? (
        <div className="modal-backdrop" onClick={close}>
          <div className="modal wide" role="dialog" aria-modal="true" aria-label="Excel import preview" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div style={{ flex: 1 }}>
                <h2 style={{ fontSize: 18 }}>Check the changes from {file?.name}</h2>
                <div className="row small" style={{ marginTop: 6, gap: 8 }}>
                  <Chip tone="green">{plan.counts.create} to add</Chip>
                  <Chip tone="teal">{plan.counts.update} to update</Chip>
                  <Chip tone="grey">{plan.counts.unchanged} unchanged</Chip>
                  {plan.counts.error ? <Chip tone="red">{plan.counts.error} with problems (skipped)</Chip> : null}
                </div>
              </div>
              <button className="btn small" onClick={close} aria-label="Close">✕</button>
            </div>
            <div className="modal-body">
              <div className="table-wrap" style={{ maxHeight: '48vh', overflowY: 'auto' }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Row</th>
                      <th>Person</th>
                      <th>What happens</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.rowNumber}>
                        <td className="muted">{r.rowNumber}</td>
                        <td>
                          <div className="cell-title">{r.name || '—'}</div>
                          <div className="cell-sub">ID {r.empId}</div>
                        </td>
                        <td>
                          <Chip tone={ACTION_TONE[r.action]}>{ACTION_LABEL[r.action]}</Chip>
                          {r.changes.length ? <div className="small" style={{ marginTop: 4 }}>{r.changes.join(' · ')}</div> : null}
                          {r.message ? <div className="small" style={{ marginTop: 4, color: r.action === 'error' ? '#a83a35' : undefined }}>{r.message}</div> : null}
                        </td>
                      </tr>
                    ))}
                    {rows.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="muted">Nothing changes: the sheet matches the current staff list.</td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
              <label className="small muted" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="checkbox" checked={showUnchanged} onChange={(e) => setShowUnchanged(e.target.checked)} /> Show unchanged rows
              </label>
              {plan.counts.create > 0 ? (
                <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input type="checkbox" checked={invite} onChange={(e) => setInvite(e.target.checked)} /> Email the Telegram bot link to the new people
                </label>
              ) : null}
              <div className="row">
                <span className="spacer" />
                <button className="btn" onClick={close}>Cancel</button>
                <button className="btn primary" disabled={busy || changes === 0} onClick={apply}>
                  {busy ? 'Saving…' : `Apply ${changes} change${changes === 1 ? '' : 's'}`}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
