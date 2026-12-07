import { useEffect, useState } from 'react';
import type { MeDto, PriorityDto, TaskHistoryDto } from '../../../src/dashboard/contract';
import { api } from '../api';
import { dueIn, fmtDateTime, fromInputValue, personLine, toInputValue } from '../format';
import { useApi } from '../hooks';
import { useToast } from '../toast';
import { CallDialog } from './CallDialogs';
import { PersonSearch } from './PersonSearch';
import { Chip, ErrorBox, PriorityChip, Spinner, StatusChip } from './ui';

type Mode = 'view' | 'edit' | 'reassign' | 'nudge' | 'cancel';

export function TaskDrawer({ me, taskId, onClose, onChanged }: { me: MeDto; taskId: number; onClose: () => void; onChanged?: () => void }) {
  const { data, error, setData } = useApi<TaskHistoryDto>(`/tasks/${taskId}`);
  const toast = useToast();
  const [mode, setMode] = useState<Mode>('view');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ title: '', description: '', priority: 'medium' as PriorityDto, due: '' });
  const [note, setNote] = useState('');
  const [target, setTarget] = useState<{ empId: string; name: string } | null>(null);
  const [calling, setCalling] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (!data) return;
    setForm({
      title: data.task.title,
      description: data.task.description ?? '',
      priority: data.task.priority,
      due: toInputValue(data.task.dueAt),
    });
  }, [data]);

  const run = async (fn: () => Promise<unknown>, success: string) => {
    setBusy(true);
    try {
      await fn();
      toast(success, 'ok');
      setMode('view');
      setNote('');
      setTarget(null);
      onChanged?.();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const task = data?.task;
  const open = task && task.status !== 'done' && task.status !== 'cancelled';
  const canManage = me.can.manageTasks && open;

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Task details">
        <div className="drawer-head">
          <div style={{ flex: 1 }}>
            <div className="muted small">Task #{taskId}</div>
            <h2 style={{ fontSize: 19 }}>{task?.title ?? 'Loading…'}</h2>
            {task ? (
              <div className="row" style={{ marginTop: 8, gap: 6 }}>
                <StatusChip status={task.status} />
                <PriorityChip priority={task.priority} />
                {task.overdue ? <Chip tone="red">Overdue · {dueIn(task.dueAt)}</Chip> : null}
              </div>
            ) : null}
          </div>
          <button className="btn small" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="drawer-body">
          {error ? <ErrorBox message={error} /> : null}
          {!data && !error ? <Spinner /> : null}
          {data && task ? (
            <>
              <dl className="kv">
                <dt>Assigned to</dt>
                <dd>
                  {task.assignee.name} <span className="muted">· {task.assignee.empId}</span>
                  <div className="cell-sub">{personLine(task.assignee)}</div>
                  {!task.assignee.telegramLinked ? <Chip tone="amber">Not on Telegram — not notified</Chip> : null}
                </dd>
                <dt>Assigned by</dt>
                <dd>
                  {task.assignedBy.name}
                  {task.assignedVia === 'pa' ? <span className="muted"> · via {task.createdBy.name} (PA)</span> : null}
                </dd>
                <dt>Due</dt>
                <dd>{fmtDateTime(task.dueAt)}{task.dueAt && open ? <span className="muted"> · {dueIn(task.dueAt)}</span> : null}</dd>
                <dt>Created</dt>
                <dd>{fmtDateTime(task.createdAt)}</dd>
                {task.completedAt ? (
                  <>
                    <dt>Completed</dt>
                    <dd>{fmtDateTime(task.completedAt)}</dd>
                  </>
                ) : null}
              </dl>
              {task.description ? <div className="transcript">{task.description}</div> : null}

              {data.source ? (
                <div className="panel">
                  <h3>From the Principal’s message #{data.source.intakeId}</h3>
                  {data.source.mentionedName ? (
                    <div className="small muted">
                      Heard as “<b>{data.source.mentionedName}</b>” — verified by the PA before assigning.
                    </div>
                  ) : null}
                  {data.source.transcript ? <div className="transcript clamp">{data.source.transcript}</div> : null}
                </div>
              ) : null}

              {canManage && mode === 'view' ? (
                <div className="row">
                  <button className="btn" onClick={() => setMode('edit')}>✏️ Edit / deadline</button>
                  <button className="btn" onClick={() => setMode('reassign')}>↪️ Reassign</button>
                  <button className="btn" onClick={() => setMode('nudge')}>⏰ Send reminder</button>
                  <button className="btn danger" onClick={() => setMode('cancel')}>Cancel task</button>
                </div>
              ) : null}
              {me.can.contactStaff && mode === 'view' && !['done', 'cancelled'].includes(data.task.status) ? (
                <div className="row">
                  <button className="btn" onClick={() => setCalling(true)}>📞 Call {data.task.assignee.name}</button>
                  <span className="muted small">Automated call about this task, asking them to come to the Principal’s office.</span>
                </div>
              ) : null}
              {calling ? (
                <CallDialog
                  recipients={{ empIds: [data.task.assignee.empId], label: data.task.assignee.name }}
                  initialReason={`the task: ${data.task.title.length > 110 ? `${data.task.title.slice(0, 107)}…` : data.task.title}`}
                  taskId={data.task.id}
                  onClose={() => setCalling(false)}
                />
              ) : null}
              {!me.can.manageTasks ? (
                <div className="notice grey small">Assignments and changes are handled by the PA. You can see every step below.</div>
              ) : null}

              {mode === 'edit' ? (
                <div className="panel">
                  <h3>Edit task</h3>
                  <div className="field">
                    <label htmlFor="t-title">Title</label>
                    <input id="t-title" className="input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="t-desc">Details</label>
                    <textarea id="t-desc" className="textarea" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
                  </div>
                  <div className="row">
                    <div className="field">
                      <label htmlFor="t-pri">Priority</label>
                      <select id="t-pri" className="select" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value as PriorityDto })}>
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                        <option value="critical">Critical</option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="t-due">Deadline (IST)</label>
                      <input id="t-due" type="datetime-local" className="input" value={form.due} onChange={(e) => setForm({ ...form, due: e.target.value })} />
                    </div>
                  </div>
                  <div className="row">
                    <button
                      className="btn primary"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          const next = await api.patch<TaskHistoryDto>(`/tasks/${taskId}`, {
                            title: form.title,
                            description: form.description || null,
                            priority: form.priority,
                            dueAt: fromInputValue(form.due),
                          });
                          setData(next);
                        }, 'Task updated. The assignee was notified.')
                      }
                    >
                      Save changes
                    </button>
                    <button className="btn" onClick={() => setMode('view')}>Back</button>
                  </div>
                </div>
              ) : null}

              {mode === 'reassign' ? (
                <div className="panel">
                  <h3>Reassign to someone else</h3>
                  {target ? (
                    <div className="notice teal">New assignee: <b>{target.name}</b> ({target.empId}) <button className="link-btn" onClick={() => setTarget(null)}>change</button></div>
                  ) : (
                    <PersonSearch autoFocus onPick={(p) => setTarget({ empId: p.empId, name: p.name })} />
                  )}
                  <textarea className="textarea" placeholder="Reason (optional, kept in the audit trail)" value={note} onChange={(e) => setNote(e.target.value)} />
                  <div className="row">
                    <button
                      className="btn primary"
                      disabled={busy || !target}
                      onClick={() =>
                        run(async () => {
                          setData(await api.post<TaskHistoryDto>(`/tasks/${taskId}/reassign`, { assigneeEmpId: target!.empId, note: note || null }));
                        }, `Reassigned to ${target?.name}.`)
                      }
                    >
                      Reassign
                    </button>
                    <button className="btn" onClick={() => setMode('view')}>Back</button>
                  </div>
                </div>
              ) : null}

              {mode === 'nudge' ? (
                <div className="panel">
                  <h3>Send a reminder on Telegram</h3>
                  <textarea className="textarea" placeholder="Optional note, e.g. ‘Principal is asking for this today’" value={note} onChange={(e) => setNote(e.target.value)} />
                  <div className="row">
                    <button
                      className="btn primary"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          const r = await api.post<{ delivered: boolean; reason?: string }>(`/tasks/${taskId}/nudge`, { note: note || null });
                          toast(
                            r.delivered
                              ? 'Reminder sent.'
                              : r.reason === 'cooldown'
                                ? 'A reminder was sent in the last 10 minutes.'
                                : r.reason === 'not_linked'
                                  ? 'This person has not linked Telegram, so no reminder could be sent.'
                                  : 'The reminder could not be delivered.',
                            r.delivered ? 'ok' : 'error',
                          );
                          setMode('view');
                          setNote('');
                        } catch (err) {
                          toast(err instanceof Error ? err.message : 'Failed', 'error');
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Send reminder
                    </button>
                    <button className="btn" onClick={() => setMode('view')}>Back</button>
                  </div>
                </div>
              ) : null}

              {mode === 'cancel' ? (
                <div className="panel">
                  <h3>Cancel this task?</h3>
                  <textarea className="textarea" placeholder="Reason (sent to the assignee)" value={note} onChange={(e) => setNote(e.target.value)} />
                  <div className="row">
                    <button
                      className="btn danger"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          setData(await api.post<TaskHistoryDto>(`/tasks/${taskId}/cancel`, { reason: note || null }));
                        }, 'Task cancelled.')
                      }
                    >
                      Cancel task
                    </button>
                    <button className="btn" onClick={() => setMode('view')}>Back</button>
                  </div>
                </div>
              ) : null}

              <div>
                <h3 style={{ fontSize: 15, marginBottom: 10 }}>Audit trail</h3>
                <ul className="timeline">
                  {data.history.map((h) => (
                    <li key={h.id}>
                      <div>{h.summary}</div>
                      <div className="when">
                        {fmtDateTime(h.at)} · {h.actor ? h.actor.name : 'System'} · {h.channel}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          ) : null}
        </div>
      </aside>
    </>
  );
}
