import { useEffect, useState } from 'react';
import type { MeetingDetailDto, PersonDto } from '../../../src/dashboard/contract';
import { api } from '../api';
import { fromInputValue, personLine, toInputValue } from '../format';
import { navigate } from '../router';
import { useToast } from '../toast';
import { PersonSearch } from './PersonSearch';

export function ScheduleMeetingDrawer({ meeting, onClose, onSaved }: { meeting?: MeetingDetailDto; onClose: () => void; onSaved?: (m: MeetingDetailDto) => void }) {
  const toast = useToast();
  const editing = Boolean(meeting);
  const [title, setTitle] = useState(meeting?.title ?? '');
  const [series, setSeries] = useState(meeting?.series ?? '');
  const [when, setWhen] = useState(toInputValue(meeting?.scheduledAt ?? null));
  const [agenda, setAgenda] = useState(meeting?.agenda ?? '');
  const [people, setPeople] = useState<PersonDto[]>(meeting?.attendees ?? []);
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = async () => {
    setBusy(true);
    try {
      const body = { title, scheduledAt: fromInputValue(when), agenda: agenda.trim() || null, attendeeEmpIds: people.map((p) => p.empId) };
      const saved = editing
        ? await api.patch<MeetingDetailDto>(`/meetings/${meeting!.id}`, body)
        : await api.post<MeetingDetailDto>('/meetings', { ...body, seriesName: series.trim() || null, notify });
      toast(editing ? 'Meeting updated.' : `Meeting scheduled${notify ? ' and attendees told on Telegram' : ''}.`, 'ok');
      onSaved?.(saved);
      onClose();
      if (!editing) navigate(`/meetings/${saved.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={editing ? 'Edit meeting' : 'Schedule meeting'}>
        <div className="drawer-head">
          <div style={{ flex: 1 }}>
            <h2 style={{ fontSize: 19 }}>{editing ? 'Edit meeting' : 'Schedule a meeting'}</h2>
            <div className="muted small">Record it later from Telegram with /minutes, or upload the recording here.</div>
          </div>
          <button className="btn small" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="drawer-body">
          <div className="field">
            <label htmlFor="mt-title">Title</label>
            <input id="mt-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="e.g. HoDs weekly review" />
          </div>
          <div className="row">
            <div className="field" style={{ flex: 1 }}>
              <label htmlFor="mt-when">Date & time (IST)</label>
              <input id="mt-when" type="datetime-local" className="input" value={when} onChange={(e) => setWhen(e.target.value)} />
            </div>
            {editing ? null : (
              <div className="field" style={{ flex: 1 }}>
                <label htmlFor="mt-series">Series (optional)</label>
                <input id="mt-series" className="input" value={series} onChange={(e) => setSeries(e.target.value)} maxLength={120} placeholder="Same as title" />
              </div>
            )}
          </div>
          <div className="muted small">Meetings in the same series carry unfinished action items forward to the next one.</div>
          <div className="field">
            <label>Attendees ({people.length})</label>
            <PersonSearch placeholder="Add attendee by name, ID or department…" onPick={(p) => setPeople((xs) => (xs.some((x) => x.empId === p.empId) ? xs : [...xs, p]))} />
            <div className="cand-badges" style={{ marginTop: 8 }}>
              {people.map((p) => (
                <span key={p.empId} className="chip teal" title={personLine(p)}>
                  {p.name} · {p.empId}{' '}
                  <button className="link-btn" aria-label={`Remove ${p.name}`} onClick={() => setPeople((xs) => xs.filter((x) => x.empId !== p.empId))}>✕</button>
                </span>
              ))}
            </div>
          </div>
          <div className="field">
            <label htmlFor="mt-agenda">Agenda</label>
            <textarea id="mt-agenda" className="textarea" rows={6} value={agenda} onChange={(e) => setAgenda(e.target.value)} maxLength={5000} />
          </div>
          {editing ? null : (
            <label className="small" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Tell attendees on Telegram
            </label>
          )}
          <div className="row">
            <span className="spacer" />
            <button className="btn" onClick={onClose}>Cancel</button>
            <button className="btn primary" disabled={busy || !title.trim() || !when} onClick={submit}>
              {editing ? 'Save' : 'Schedule'}
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
