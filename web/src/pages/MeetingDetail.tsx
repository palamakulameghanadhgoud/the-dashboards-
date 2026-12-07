import { useEffect, useRef, useState } from 'react';
import type { MeDto, MeetingCandidateDto, MeetingDetailDto, MinutesDocDto, MinutesItemDto, PersonDto, PriorityDto } from '../../../src/dashboard/contract';
import { api } from '../api';
import { MeetingRecorder } from '../components/MeetingRecorder';
import { PersonSearch } from '../components/PersonSearch';
import { ScheduleMeetingDrawer } from '../components/ScheduleMeeting';
import { TaskDrawer } from '../components/TaskDrawer';
import { TaskTable } from '../components/TaskTable';
import { Chip, Empty, Loadable, PageHead } from '../components/ui';
import { fmtDateTime, fromInputValue, personLine, toInputValue } from '../format';
import { useApi } from '../hooks';
import { Link, navigate } from '../router';
import { useToast } from '../toast';
import { MeetingStatusChip } from './Meetings';

const MAX_UPLOAD = 25 * 1024 * 1024;

function linesOf(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.replace(/^\s*[•\-*]\s*/, '').trim())
    .filter(Boolean);
}

function ListEditor({ label, value, onChange, readOnly, hint }: { label: string; value: string[]; onChange: (v: string[]) => void; readOnly: boolean; hint?: string }) {
  const [text, setText] = useState(value.join('\n'));
  useEffect(() => setText(value.join('\n')), [value]);
  if (readOnly) {
    return value.length ? (
      <div className="field">
        <label>{label}</label>
        <ul style={{ margin: 0, paddingLeft: 20 }}>
          {value.map((v, i) => (
            <li key={i}>{v}</li>
          ))}
        </ul>
      </div>
    ) : null;
  }
  return (
    <div className="field">
      <label>{label}</label>
      <textarea className="textarea" rows={Math.max(3, value.length + 1)} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => onChange(linesOf(text))} />
      <div className="muted small">{hint ?? 'One point per line.'}</div>
    </div>
  );
}

function OwnerPicker({
  item,
  meeting,
  readOnly,
  onToggle,
}: {
  item: MinutesItemDto;
  meeting: MeetingDetailDto;
  readOnly: boolean;
  onToggle: (p: PersonDto) => void;
}) {
  const [searching, setSearching] = useState(false);
  const lookup = (id: string) => meeting.candidates[`${item.key}:${id}`];
  const cands = item.candidateEmpIds.map(lookup).filter((c): c is MeetingCandidateDto => c !== undefined);
  const extras = item.ownerEmpIds
    .filter((id) => !item.candidateEmpIds.includes(id))
    .map(lookup)
    .filter((c): c is MeetingCandidateDto => c !== undefined);
  const chosen = item.ownerEmpIds.map(lookup).filter((c): c is MeetingCandidateDto => c !== undefined);
  const none = item.ownerEmpIds.length === 0;

  if (readOnly) {
    return chosen.length ? (
      <div className="small" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {chosen.map((c) => (
          <div key={c.empId}>
            👤 <b>{c.name}</b> · {c.empId} · {personLine(c)}
          </div>
        ))}
      </div>
    ) : (
      <Chip tone="amber">No owner chosen</Chip>
    );
  }

  return (
    <div className="field">
      <label>
        Who will do it {item.ownerEmpIds.length > 1 ? `(${item.ownerEmpIds.length} people — each gets the task)` : ''}
        {item.ownerName ? <> — heard “<b style={{ textTransform: 'none' }}>{item.ownerName}</b>”{item.departmentHint ? ` (${item.departmentHint})` : ''}</> : null}
      </label>
      {item.matchKind === 'multiple' && none ? (
        <div className="notice amber">{cands.length} people match this name. Pick the right one by department and ID.</div>
      ) : null}
      {item.matchKind === 'none' && none ? <div className="notice grey">No one in the directory matched. Search for the person below.</div> : null}
      <div className="cands">
        {[...cands, ...extras].map((c) => {
          const on = item.ownerEmpIds.includes(c.empId);
          return (
            <button key={c.empId} type="button" aria-pressed={on} className={`cand ${on ? 'selected' : ''}`} onClick={() => onToggle(c)}>
              <div className="cand-name">
                <span>{on ? '✓ ' : ''}{c.name}</span>
                <span className="muted small">{c.empId}</span>
              </div>
              <div className="cand-meta">{personLine(c)}</div>
              <div className="cand-badges">
                {c.attendee ? <Chip tone="teal">In this meeting</Chip> : null}
                {c.departmentMatch ? <Chip tone="green">Dept matches</Chip> : null}
                {c.previousChoices > 0 ? <Chip tone="violet">Chosen {c.previousChoices}× before</Chip> : null}
                {!c.telegramLinked ? <Chip tone="amber">Not on Telegram</Chip> : null}
              </div>
            </button>
          );
        })}
      </div>
      {searching ? (
        <PersonSearch
          autoFocus
          placeholder="Add a person by name, ID or department…"
          onPick={(p) => {
            if (!item.ownerEmpIds.includes(p.empId)) onToggle(p);
            setSearching(false);
          }}
        />
      ) : (
        <button className="link-btn small" style={{ alignSelf: 'flex-start' }} onClick={() => setSearching(true)}>
          ＋ Add {none ? 'a person' : 'another person'}…
        </button>
      )}
      <div className="muted small">Tap a card to select or unselect. You can choose more than one person.</div>
    </div>
  );
}

function ActionItems({
  doc,
  meeting,
  readOnly,
  onChange,
}: {
  doc: MinutesDocDto;
  meeting: MeetingDetailDto;
  readOnly: boolean;
  onChange: (items: MinutesItemDto[]) => void;
}) {
  const set = (key: string, patch: Partial<MinutesItemDto>) => onChange(doc.actionItems.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  const add = () =>
    onChange([
      ...doc.actionItems,
      { key: crypto.randomUUID().slice(0, 8), title: '', ownerName: null, ownerEmpIds: [], matchKind: 'none', candidateEmpIds: [], departmentHint: null, duePhrase: null, dueAt: null, priority: 'medium' },
    ]);

  return (
    <div className="stack" style={{ gap: 14 }}>
      {doc.actionItems.length === 0 ? <div className="muted">No action items.</div> : null}
      {doc.actionItems.map((item, n) => (
        <div className="panel" key={item.key}>
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <b className="muted">{n + 1}.</b>
            {readOnly ? (
              <div style={{ flex: 1 }}>
                <div className="cell-title">{item.title}</div>
                <div className="small muted">
                  {item.dueAt ? `Due ${fmtDateTime(item.dueAt)}` : 'No deadline'} · {item.priority}
                </div>
              </div>
            ) : (
              <input className="input" style={{ flex: 1 }} value={item.title} placeholder="What needs to be done" maxLength={300} onChange={(e) => set(item.key, { title: e.target.value })} />
            )}
            {readOnly ? null : (
              <button className="btn small danger" onClick={() => onChange(doc.actionItems.filter((i) => i.key !== item.key))} aria-label="Remove item">
                Remove
              </button>
            )}
          </div>
          <OwnerPicker
            item={item}
            meeting={meeting}
            readOnly={readOnly}
            onToggle={(p) => {
              meeting.candidates[`${item.key}:${p.empId}`] ??= { ...p, attendee: meeting.attendees.some((a) => a.empId === p.empId), exactName: false, departmentMatch: false, previousChoices: 0 };
              set(item.key, {
                ownerEmpIds: item.ownerEmpIds.includes(p.empId) ? item.ownerEmpIds.filter((e) => e !== p.empId) : [...item.ownerEmpIds, p.empId],
              });
            }}
          />
          {readOnly ? null : (
            <div className="row">
              <div className="field">
                <label>Deadline (IST){item.duePhrase ? ` — heard “${item.duePhrase}”` : ''}</label>
                <input type="datetime-local" className="input" value={toInputValue(item.dueAt)} onChange={(e) => set(item.key, { dueAt: fromInputValue(e.target.value) })} />
              </div>
              <div className="field">
                <label>Priority</label>
                <select className="select" value={item.priority} onChange={(e) => set(item.key, { priority: e.target.value as PriorityDto })}>
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="critical">Critical</option>
                </select>
              </div>
            </div>
          )}
        </div>
      ))}
      {readOnly ? null : (
        <button className="btn small" style={{ alignSelf: 'flex-start' }} onClick={add}>
          ＋ Add action item
        </button>
      )}
    </div>
  );
}

function CapturePanel({ m, me, onChange }: { m: MeetingDetailDto; me: MeDto; onChange: (m: MeetingDetailDto) => void }) {
  const toast = useToast();
  const [notes, setNotes] = useState(m.notes ?? '');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const canRecord = me.can.scheduleMeetings || me.can.editMinutes;

  const run = async (fn: () => Promise<MeetingDetailDto>, ok: string) => {
    setBusy(true);
    try {
      onChange(await fn());
      toast(ok, 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const upload = (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_UPLOAD) {
      toast('That file is over 25 MB. Split the recording into parts and upload each.', 'error');
      return;
    }
    void run(() => api.upload<MeetingDetailDto>(`/meetings/${m.id}/audio`, file), `Uploaded ${file.name}.`);
    if (fileRef.current) fileRef.current.value = '';
  };

  return (
    <div className="card card-pad">
      <div className="card-head">
        <div>
          <div className="card-title">Capture the meeting</div>
          <div className="card-sub">
            Record right here with the microphone, upload a recording, or type notes. On Telegram: send <b>/minutes</b>, pick this meeting, send voice notes, then <b>/done</b>.
          </div>
        </div>
      </div>
      {m.status === 'failed' && m.error ? <div className="notice red">Drafting failed: {m.error}</div> : null}
      <div className="row" style={{ marginBottom: 12 }}>
        <Chip tone={m.audioParts ? 'teal' : 'grey'}>🎙️ {m.audioParts} recording part{m.audioParts === 1 ? '' : 's'}</Chip>
        <Chip tone={m.hasNotes ? 'teal' : 'grey'}>📝 {m.hasNotes ? 'Notes added' : 'No notes'}</Chip>
      </div>
      {canRecord ? (
        <div className="stack" style={{ gap: 12 }}>
          <MeetingRecorder meetingId={m.id} onSaved={onChange} />
          <div className="field">
            <label htmlFor="mt-upload">Upload recording (audio file, up to 25 MB each)</label>
            <input id="mt-upload" ref={fileRef} type="file" accept="audio/*" disabled={busy} onChange={(e) => upload(e.target.files?.[0])} />
          </div>
          <div className="field">
            <label htmlFor="mt-notes">Typed notes</label>
            <textarea id="mt-notes" className="textarea" rows={8} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Points discussed, who will do what, by when…" />
          </div>
          <div className="row">
            <button className="btn" disabled={busy || notes === (m.notes ?? '')} onClick={() => run(() => api.patch<MeetingDetailDto>(`/meetings/${m.id}`, { notes }), 'Notes saved.')}>
              Save notes
            </button>
            <span className="spacer" />
            <button
              className="btn primary"
              disabled={busy || (!m.audioParts && !notes.trim())}
              onClick={() =>
                run(async () => {
                  if (notes !== (m.notes ?? '')) await api.patch(`/meetings/${m.id}`, { notes });
                  return api.post<MeetingDetailDto>(`/meetings/${m.id}/process`);
                }, 'Drafting the minutes. This takes a minute or two.')
              }
            >
              ✨ Draft minutes with AI
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function MinutesCard({ m, me, onChange }: { m: MeetingDetailDto; me: MeDto; onChange: (m: MeetingDetailDto) => void }) {
  const toast = useToast();
  const [doc, setDoc] = useState<MinutesDocDto>(m.minutes!);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const readOnly = m.status !== 'draft' || !me.can.editMinutes;
  useEffect(() => {
    setDoc(m.minutes!);
    setDirty(false);
  }, [m]);

  const update = (patch: Partial<MinutesDocDto>) => {
    setDoc((d) => ({ ...d, ...patch }));
    setDirty(true);
  };

  const save = async () => api.put<MeetingDetailDto>(`/meetings/${m.id}/minutes`, doc);

  const act = async (fn: () => Promise<MeetingDetailDto>, ok: (r: MeetingDetailDto) => string) => {
    if (doc.actionItems.some((i) => !i.title.trim())) {
      toast('Every action item needs a title.', 'error');
      return;
    }
    setBusy(true);
    try {
      const r = await fn();
      onChange(r);
      toast(ok(r), 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const missing = doc.actionItems.filter((i) => i.ownerEmpIds.length === 0).length;

  return (
    <div className="card card-pad">
      <div className="card-head">
        <div>
          <div className="card-title">Minutes of meeting</div>
          <div className="card-sub">
            {m.status === 'approved'
              ? `Approved by ${m.approvedBy?.name ?? '—'} on ${fmtDateTime(m.approvedAt)}`
              : m.approvalRequested
                ? 'Sent to the Principal for approval'
                : 'AI draft — check every point and choose who does each action item'}
            {m.editedBy ? ` · last edited by ${m.editedBy.name}` : ''}
          </div>
        </div>
      </div>
      <div className="stack" style={{ gap: 16 }}>
        <div className="field">
          <label>Crux</label>
          {readOnly ? (
            <div style={{ fontSize: 15, lineHeight: 1.55 }}>{doc.crux}</div>
          ) : (
            <textarea className="textarea" rows={4} value={doc.crux} onChange={(e) => update({ crux: e.target.value })} />
          )}
        </div>
        <ListEditor label="Key points" value={doc.keyPoints} readOnly={readOnly} onChange={(v) => update({ keyPoints: v })} />
        <ListEditor label="Decisions" value={doc.decisions} readOnly={readOnly} onChange={(v) => update({ decisions: v })} />
        <div className="field">
          <label>Action items ({doc.actionItems.length})</label>
          <ActionItems doc={doc} meeting={m} readOnly={readOnly} onChange={(items) => update({ actionItems: items })} />
        </div>
        <ListEditor label="Open questions" value={doc.openQuestions} readOnly={readOnly} onChange={(v) => update({ openQuestions: v })} />
        <ListEditor label="For the next meeting" value={doc.nextAgenda} readOnly={readOnly} onChange={(v) => update({ nextAgenda: v })} hint="Becomes the agenda when you schedule the next meeting. One point per line." />
        {m.status === 'draft' ? (
          <div className="row">
            {missing > 0 ? <Chip tone="amber">{missing} item{missing > 1 ? 's' : ''} without an owner</Chip> : null}
            <span className="spacer" />
            {me.can.editMinutes ? (
              <button className="btn" disabled={busy || !dirty} onClick={() => act(save, () => 'Minutes saved.')}>
                Save draft
              </button>
            ) : null}
            {me.can.editMinutes && !me.can.approveMinutes ? (
              <button
                className="btn primary"
                disabled={busy || missing > 0}
                onClick={() =>
                  act(async () => {
                    if (dirty) await save();
                    return api.post<MeetingDetailDto>(`/meetings/${m.id}/request-approval`);
                  }, () => 'Sent to the Principal for approval.')
                }
              >
                {m.approvalRequested ? 'Re-send for approval' : 'Send to Principal for approval'}
              </button>
            ) : null}
            {me.can.approveMinutes ? (
              <button
                className="btn primary"
                disabled={busy || missing > 0}
                onClick={() =>
                  window.confirm(`Approve these minutes? ${doc.actionItems.reduce((n, i) => n + i.ownerEmpIds.length, 0)} task(s) will be created and the minutes sent to the attendees on Telegram.`) &&
                  act(async () => {
                    if (dirty && me.can.editMinutes) await save();
                    return api.post<MeetingDetailDto & { result: { tasks: number; delivered: number } }>(`/meetings/${m.id}/approve`);
                  }, (r) => {
                    const res = (r as MeetingDetailDto & { result?: { tasks: number; delivered: number } }).result;
                    return res ? `Approved. ${res.tasks} task(s) created, ${res.delivered} delivered on Telegram.` : 'Approved.';
                  })
                }
              >
                ✅ Approve & send
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function NextMeeting({ m, onDone }: { m: MeetingDetailDto; onDone: (id: number) => void }) {
  const toast = useToast();
  const [when, setWhen] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="card card-pad">
      <div className="card-title">Schedule the next meeting</div>
      <div className="card-sub" style={{ marginBottom: 10 }}>Same series and attendees. Open action items and “for the next meeting” points become its agenda.</div>
      <div className="row">
        <input type="datetime-local" className="input" value={when} onChange={(e) => setWhen(e.target.value)} />
        <button
          className="btn primary"
          disabled={busy || !when}
          onClick={async () => {
            setBusy(true);
            try {
              const r = await api.post<MeetingDetailDto>(`/meetings/${m.id}/next`, { scheduledAt: fromInputValue(when) });
              toast('Next meeting scheduled and attendees told.', 'ok');
              onDone(r.id);
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Failed', 'error');
            } finally {
              setBusy(false);
            }
          }}
        >
          Schedule
        </button>
      </div>
    </div>
  );
}

export function MeetingDetailPage({ me, id }: { me: MeDto; id: number }) {
  const { data, error, loading, setData, reload } = useApi<MeetingDetailDto>(`/meetings/${id}`);
  const [openTask, setOpenTask] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (data?.status !== 'processing') return;
    const t = window.setInterval(() => void reload(), 5000);
    return () => window.clearInterval(t);
  }, [data?.status, reload]);

  return (
    <Loadable data={data} error={error} loading={loading}>
      {(m) => (
        <>
          <PageHead
            title={m.title}
            sub={
              <span className="row" style={{ gap: 8 }}>
                <span>{fmtDateTime(m.scheduledAt)}</span>
                <MeetingStatusChip m={m} />
                {m.series !== m.title ? <span className="muted">Series: {m.series}</span> : null}
              </span>
            }
            actions={
              <>
                <Link to="/meetings" className="btn small">← All meetings</Link>
                {me.can.scheduleMeetings && m.status !== 'approved' ? (
                  <button className="btn small" onClick={() => setEditing(true)}>Edit details</button>
                ) : null}
              </>
            }
          />
          <div className="grid-main">
            <div className="stack">
              {m.status === 'processing' ? (
                <div className="card card-pad">
                  <div className="notice teal">✨ Transcribing and drafting the minutes… this page refreshes by itself.</div>
                </div>
              ) : null}
              {['scheduled', 'recording', 'failed'].includes(m.status) ? <CapturePanel m={m} me={me} onChange={setData} /> : null}
              {m.minutes && (m.status === 'draft' || m.status === 'approved') ? <MinutesCard m={m} me={me} onChange={setData} /> : null}
              {m.status === 'draft' && me.can.editMinutes ? (
                <details className="card card-pad">
                  <summary className="small muted" style={{ cursor: 'pointer' }}>Re-draft from the recording (replaces your edits)</summary>
                  <div style={{ marginTop: 10 }}>
                    <CapturePanel m={m} me={me} onChange={setData} />
                  </div>
                </details>
              ) : null}
              {m.status === 'approved' ? (
                <div className="card card-pad">
                  <div className="card-title" style={{ marginBottom: 10 }}>Tasks created from these minutes</div>
                  <TaskTable tasks={m.tasksCreated} onOpen={setOpenTask} compact emptyTitle="No action items" />
                </div>
              ) : null}
              {m.status === 'approved' && me.can.scheduleMeetings ? <NextMeeting m={m} onDone={(nid) => navigate(`/meetings/${nid}`)} /> : null}
            </div>
            <div className="stack">
              <div className="card card-pad">
                <div className="card-title">Attendees ({m.attendees.length})</div>
                {m.attendees.length === 0 ? (
                  <Empty icon="👥" title="No attendees listed" />
                ) : (
                  <ul style={{ listStyle: 'none', padding: 0, margin: '10px 0 0', display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {m.attendees.map((a) => (
                      <li key={a.empId}>
                        <b>{a.name}</b> <span className="muted small">· {a.empId}</span>
                        <div className="small muted">{personLine(a)}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {m.agenda ? (
                <div className="card card-pad">
                  <div className="card-title">Agenda</div>
                  <div style={{ whiteSpace: 'pre-wrap', marginTop: 8 }}>{m.agenda}</div>
                </div>
              ) : null}
              <div className="card card-pad">
                <div className="card-title">Carried forward ({m.carriedForward.length})</div>
                <div className="card-sub" style={{ marginBottom: 8 }}>Open action items from earlier meetings in this series</div>
                <TaskTable tasks={m.carriedForward} onOpen={setOpenTask} compact emptyTitle="Nothing pending from earlier meetings" />
              </div>
              {m.previous.length ? (
                <div className="card card-pad">
                  <div className="card-title">Earlier in this series</div>
                  <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {m.previous.map((p) => (
                      <li key={p.id} className="row" style={{ gap: 8 }}>
                        <Link to={`/meetings/${p.id}`}>{fmtDateTime(p.scheduledAt)}</Link>
                        <MeetingStatusChip m={p} />
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {m.transcript ? (
                <details className="card card-pad">
                  <summary className="card-title" style={{ cursor: 'pointer' }}>Transcript</summary>
                  <div className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 10, maxHeight: 420, overflowY: 'auto' }}>{m.transcript}</div>
                </details>
              ) : null}
            </div>
          </div>
          {openTask !== null ? <TaskDrawer taskId={openTask} me={me} onClose={() => setOpenTask(null)} onChanged={() => void reload()} /> : null}
          {editing ? <ScheduleMeetingDrawer meeting={m} onClose={() => setEditing(false)} onSaved={setData} /> : null}
        </>
      )}
    </Loadable>
  );
}
