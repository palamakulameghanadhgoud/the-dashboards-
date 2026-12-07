import { useEffect, useState } from 'react';
import type { DirectoryPersonDto, PriorityDto, TaskHistoryDto } from '../../../src/dashboard/contract';
import { api } from '../api';
import { fromInputValue, personLine } from '../format';
import { useToast } from '../toast';
import { PersonSearch } from './PersonSearch';
import { Chip, RoleChip } from './ui';

type Person = Pick<DirectoryPersonDto, 'empId' | 'name' | 'department' | 'designation' | 'role' | 'telegramLinked' | 'active'> & {
  sameNameCount?: number;
};

export function NewTaskDrawer({ preset, onClose, onCreated }: { preset?: Person | null; onClose: () => void; onCreated?: (taskId: number) => void }) {
  const toast = useToast();
  const [people, setPeople] = useState<Person[]>(preset ? [preset] : []);
  const [adding, setAdding] = useState(!preset);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<PriorityDto>('medium');
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState(false);
  const [requestId] = useState(() => crypto.randomUUID());

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = async () => {
    if (people.length === 0) return;
    setBusy(true);
    try {
      const r = await api.post<TaskHistoryDto & { delivered: boolean; created: { taskId: number; empId: string; delivered: boolean }[] }>('/tasks', {
        title,
        description: description.trim() || null,
        assigneeEmpIds: people.map((p) => p.empId),
        priority,
        dueAt: fromInputValue(due),
        requestId,
      });
      const notSent = r.created.filter((c) => !c.delivered).map((c) => people.find((p) => p.empId === c.empId)?.name ?? c.empId);
      const ids = r.created.map((c) => `#${c.taskId}`).join(', ');
      toast(
        notSent.length === 0
          ? `Task ${ids} assigned to ${people.map((p) => p.name).join(', ')} and sent on Telegram.`
          : `Task ${ids} saved. Not on Telegram yet, so not notified: ${notSent.join(', ')}.`,
        notSent.length === 0 ? 'ok' : 'error',
      );
      onCreated?.(r.task.id);
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="New task">
        <div className="drawer-head">
          <div style={{ flex: 1 }}>
            <h2 style={{ fontSize: 19 }}>Assign a new task</h2>
            <div className="muted small">The person gets it on Telegram with Acknowledge / Need help / Done buttons.</div>
          </div>
          <button className="btn small" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="drawer-body">
          <div className="field">
            <label>Assign to {people.length > 1 ? `(${people.length} people — each gets their own copy)` : ''}</label>
            <div className="cands">
              {people.map((person) => (
                <div key={person.empId} className="cand selected" style={{ cursor: 'default' }}>
                  <div className="cand-name">
                    <span>{person.name}</span>
                    <button className="link-btn small" onClick={() => setPeople((xs) => xs.filter((x) => x.empId !== person.empId))}>remove</button>
                  </div>
                  <div className="cand-meta">{personLine(person)}</div>
                  <div className="cand-meta">ID <b>{person.empId}</b> · <RoleChip role={person.role} /></div>
                  <div className="cand-badges">
                    {person.sameNameCount ? <Chip tone="amber">{person.sameNameCount + 1} people share this name — check the ID</Chip> : null}
                    {!person.telegramLinked ? <Chip tone="amber">Not on Telegram</Chip> : null}
                  </div>
                </div>
              ))}
            </div>
            {adding || people.length === 0 ? (
              <PersonSearch
                autoFocus
                placeholder={people.length ? 'Add another person…' : 'Search by name, ID or department…'}
                onPick={(p) => {
                  setPeople((xs) => (xs.some((x) => x.empId === p.empId) ? xs : [...xs, p]));
                  setAdding(false);
                }}
              />
            ) : (
              <button className="link-btn small" style={{ alignSelf: 'flex-start' }} onClick={() => setAdding(true)}>
                ＋ Add another person
              </button>
            )}
          </div>
          <div className="field">
            <label htmlFor="nt-title">Task</label>
            <input id="nt-title" className="input" placeholder="e.g. Submit NAAC criterion 3 data" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
          </div>
          <div className="field">
            <label htmlFor="nt-desc">Details (optional)</label>
            <textarea id="nt-desc" className="textarea" value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="row">
            <div className="field">
              <label htmlFor="nt-pri">Priority</label>
              <select id="nt-pri" className="select" value={priority} onChange={(e) => setPriority(e.target.value as PriorityDto)}>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="nt-due">Deadline (IST)</label>
              <input id="nt-due" type="datetime-local" className="input" value={due} onChange={(e) => setDue(e.target.value)} />
            </div>
          </div>
          <div className="row">
            <span className="spacer" />
            <button className="btn" onClick={onClose}>Cancel</button>
            <button className="btn primary" disabled={busy || people.length === 0 || !title.trim()} onClick={submit}>
              {people.length === 0 ? 'Choose a person' : people.length === 1 ? `Assign to ${people[0]!.name} (${people[0]!.empId})` : `Assign to ${people.length} people`}
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}

export function NewTaskButton({ preset, onCreated, small }: { preset?: Person | null; onCreated?: (id: number) => void; small?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={`btn primary ${small ? 'small' : ''}`} onClick={() => setOpen(true)}>
        ＋ {small ? 'Assign' : 'New task'}
      </button>
      {open ? <NewTaskDrawer preset={preset} onClose={() => setOpen(false)} onCreated={onCreated} /> : null}
    </>
  );
}
