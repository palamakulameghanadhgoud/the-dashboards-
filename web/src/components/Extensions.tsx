import { useState } from 'react';
import type { ExtensionDto } from '../../../src/dashboard/contract';
import { api } from '../api';
import { fmtDateTime, relative } from '../format';
import { useApi } from '../hooks';
import { useToast } from '../toast';
import { Empty, Loadable, PersonCell } from './ui';

export function ExtensionRequests({ onOpenTask, hideWhenEmpty }: { onOpenTask?: (id: number) => void; hideWhenEmpty?: boolean }) {
  const toast = useToast();
  const { data, error, loading, reload } = useApi<ExtensionDto[]>('/extensions?status=pending', 60_000);
  const [busy, setBusy] = useState<number | null>(null);

  const decide = async (r: ExtensionDto, approve: boolean) => {
    const note = approve ? null : window.prompt(`Reason for not approving (optional) — ${r.requester.name} will see this:`) ?? undefined;
    if (note === undefined) return;
    setBusy(r.id);
    try {
      await api.post(`/extensions/${r.id}/decide`, { approve, note: note || null });
      toast(approve ? `Deadline moved to ${fmtDateTime(r.newDueAt)}. ${r.requester.name} was told.` : `Rejected. ${r.requester.name} was told.`, 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    } finally {
      setBusy(null);
      void reload();
    }
  };

  if (hideWhenEmpty && (!data || data.length === 0)) return null;

  return (
    <div className="card card-pad">
      <div className="card-head">
        <div>
          <div className="card-title">Requests for more time <span className="muted">({data?.length ?? 0})</span></div>
          <div className="card-sub">Staff tapped “Need more time” on Telegram. Approving moves the deadline and tells them.</div>
        </div>
      </div>
      <Loadable data={data} error={error} loading={loading}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty title="No pending requests" />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td className="muted">#{r.task.id}</td>
                      <td style={{ cursor: onOpenTask ? 'pointer' : undefined }} onClick={() => onOpenTask?.(r.task.id)}>
                        <div className="cell-title">{r.task.title}</div>
                        <div className="cell-sub">
                          Now {fmtDateTime(r.task.dueAt)} → asked <b>{fmtDateTime(r.newDueAt)}</b> · {relative(r.createdAt)}
                        </div>
                        {r.reason ? <div className="small">“{r.reason}”</div> : null}
                      </td>
                      <td><PersonCell person={r.requester} /></td>
                      <td className="num" style={{ whiteSpace: 'nowrap' }}>
                        <button className="btn small primary" disabled={busy === r.id} onClick={() => decide(r, true)}>Approve</button>{' '}
                        <button className="btn small danger" disabled={busy === r.id} onClick={() => decide(r, false)}>Reject</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Loadable>
    </div>
  );
}
