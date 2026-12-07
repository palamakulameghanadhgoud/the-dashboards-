import { useEffect, useMemo, useState } from 'react';
import type {
  CandidateDto,
  IntakeDto,
  MeDto,
  PriorityDto,
  ProposalDto,
} from '../../../src/dashboard/contract';
import { api } from '../api';
import { PersonSearch } from '../components/PersonSearch';
import { TaskDrawer } from '../components/TaskDrawer';
import { Chip, Empty, Loadable, PageHead, RoleChip } from '../components/ui';
import { fmtDate, fmtDateTime, fromInputValue, personLine, relative, toInputValue } from '../format';
import { useApi } from '../hooks';
import { navigate, useLocation } from '../router';
import { useToast } from '../toast';

type Tab = 'review' | 'all';

interface Picked {
  empId: string;
  name: string;
  line: string;
}

function CandidateCard({ c, selected, onSelect }: { c: CandidateDto; selected: boolean; onSelect: () => void }) {
  return (
    <button type="button" className={`cand ${selected ? 'selected' : ''}`} onClick={onSelect} aria-pressed={selected}>
      <div className="cand-name">
        <span>{c.name}</span>
        <span className="muted" style={{ fontWeight: 600 }}>{selected ? '✓' : ''}</span>
      </div>
      <div className="cand-meta">{personLine(c)}</div>
      <div className="cand-meta">
        ID <b>{c.empId}</b> · <RoleChip role={c.role} />
      </div>
      <div className="cand-badges">
        {c.exactName ? <Chip tone="teal">Exact name</Chip> : <Chip tone="grey">Partial match</Chip>}
        {c.departmentMatch ? <Chip tone="green">Dept matches</Chip> : null}
        {c.previousChoices > 0 ? (
          <Chip tone="violet">
            Chosen {c.previousChoices}× before{c.lastChosenAt ? ` · ${fmtDate(c.lastChosenAt)}` : ''}
          </Chip>
        ) : null}
        {!c.telegramLinked ? <Chip tone="amber">Not on Telegram</Chip> : null}
      </div>
    </button>
  );
}

function ProposalCard({ p, onChanged, onOpenTask }: { p: ProposalDto; onChanged: (i: IntakeDto) => void; onOpenTask: (id: number) => void }) {
  const toast = useToast();
  const [title, setTitle] = useState(p.title);
  const [description, setDescription] = useState(p.description ?? '');
  const [priority, setPriority] = useState<PriorityDto>(p.priority);
  const [due, setDue] = useState(toInputValue(p.dueAt));
  const initial =
    p.matchKind === 'single' && p.candidates[0]
      ? { empId: p.candidates[0].empId, name: p.candidates[0].name, line: personLine(p.candidates[0]) }
      : null;
  const [picked, setPicked] = useState<Picked | null>(initial);
  const [searching, setSearching] = useState(p.matchKind === 'none');
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');

  if (p.status !== 'pending') {
    return (
      <div className="done-row">
        <span className="chip grey">#{p.seq}</span>
        {p.status === 'assigned' ? (
          <>
            <Chip tone="green">Assigned</Chip>
            <b>{p.title}</b>
            <span>→ {p.assignee?.name} ({p.assignee?.empId}{p.assignee?.department ? ` · ${p.assignee.department}` : ''})</span>
            {p.taskId ? (
              <button className="link-btn" onClick={() => onOpenTask(p.taskId!)}>
                task #{p.taskId}
              </button>
            ) : null}
          </>
        ) : (
          <>
            <Chip tone="grey">Dismissed</Chip>
            <b style={{ textDecoration: 'line-through' }}>{p.title}</b>
            {p.rejectReason ? <span className="muted">— {p.rejectReason}</span> : null}
          </>
        )}
        <span className="spacer" />
        <span className="muted small">
          {p.reviewedBy?.name} · {p.reviewedAt ? relative(p.reviewedAt) : ''}
        </span>
      </div>
    );
  }

  const payload = () => ({
    title,
    description: description.trim() || null,
    priority,
    dueAt: fromInputValue(due),
  });

  const assign = async () => {
    if (!picked) return;
    setBusy(true);
    try {
      const r = await api.post<{ taskId: number; delivered: boolean; reason: string | null; intake: IntakeDto }>(
        `/proposals/${p.id}/assign`,
        { ...payload(), assigneeEmpId: picked.empId },
      );
      toast(
        r.delivered
          ? `Task #${r.taskId} assigned to ${picked.name} and sent on Telegram.`
          : `Task #${r.taskId} saved for ${picked.name}, but they are not on Telegram yet so they were not notified.`,
        r.delivered ? 'ok' : 'error',
      );
      onChanged(r.intake);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const reject = async () => {
    setBusy(true);
    try {
      onChanged(await api.post<IntakeDto>(`/proposals/${p.id}/reject`, { reason: reason || null }));
      toast('Item dismissed.', 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const heard = p.mentionedName ?? p.mentionedEmpId;

  return (
    <div className={`proposal ${p.matchKind === 'multiple' ? 'needs-pick' : ''}`}>
      <div className="proposal-grid">
        <div className="field">
          <label htmlFor={`title-${p.id}`}>Item {p.seq} · task title</label>
          <input id={`title-${p.id}`} className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`pri-${p.id}`}>Priority</label>
          <select id={`pri-${p.id}`} className="select" value={priority} onChange={(e) => setPriority(e.target.value as PriorityDto)}>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
            <option value="critical">Critical</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor={`due-${p.id}`}>Deadline (IST)</label>
          <input id={`due-${p.id}`} type="datetime-local" className="input" value={due} onChange={(e) => setDue(e.target.value)} />
        </div>
      </div>
      <textarea
        className="textarea"
        style={{ marginTop: 10, minHeight: 44 }}
        placeholder="Details for the assignee (optional)"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <div className="heard" style={{ margin: '10px 0' }}>
        <span>Heard: <b>{heard ? `“${heard}”` : 'no person named'}</b></span>
        {p.departmentHint ? <span>Dept said: <b>{p.departmentHint}</b></span> : null}
        {p.duePhrase ? <span>Deadline said: <b>“{p.duePhrase}”</b>{!p.dueAt ? ' (could not be resolved — please set it)' : ''}</span> : null}
      </div>

      {p.matchKind === 'multiple' ? (
        <div className="notice amber">
          ⚠️ <b>{p.candidates.length} people match “{heard}”.</b> Check department and designation and choose the right
          person. Nothing is pre-selected — the system never guesses between people with the same name.
        </div>
      ) : p.matchKind === 'single' ? (
        <div className="notice teal">One match found. Please confirm it is the right person before assigning.</div>
      ) : (
        <div className="notice red">
          {heard ? <>No active employee matches “{heard}”.</> : <>The Principal didn’t name anyone for this.</>} Search the
          directory to choose who should do it.
        </div>
      )}

      {p.candidates.length > 0 ? (
        <div className="cands" style={{ marginTop: 10 }}>
          {p.candidates.map((c) => (
            <CandidateCard
              key={c.empId}
              c={c}
              selected={picked?.empId === c.empId}
              onSelect={() => setPicked({ empId: c.empId, name: c.name, line: personLine(c) })}
            />
          ))}
        </div>
      ) : null}

      <div style={{ marginTop: 10 }}>
        {picked && !p.candidates.some((c) => c.empId === picked.empId) ? (
          <div className="notice grey" style={{ marginBottom: 8 }}>
            Chosen from directory: <b>{picked.name}</b> ({picked.empId}) · {picked.line}{' '}
            <button className="link-btn" onClick={() => setPicked(null)}>clear</button>
          </div>
        ) : null}
        {searching ? (
          <PersonSearch onPick={(x) => { setPicked({ empId: x.empId, name: x.name, line: personLine(x) }); setSearching(false); }} />
        ) : (
          <button className="link-btn small" onClick={() => setSearching(true)}>Someone else? Search the directory</button>
        )}
      </div>

      {rejecting ? (
        <div className="row" style={{ marginTop: 12 }}>
          <input className="input" style={{ flex: 1 }} placeholder="Why dismiss this? (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className="btn danger" disabled={busy} onClick={reject}>Dismiss item</button>
          <button className="btn" onClick={() => setRejecting(false)}>Back</button>
        </div>
      ) : (
        <div className="row" style={{ marginTop: 14 }}>
          <button className="btn danger small" onClick={() => setRejecting(true)}>Dismiss</button>
          <span className="spacer" />
          <button className="btn primary" disabled={busy || !picked || !title.trim()} onClick={assign}>
            {picked ? `Verify & assign to ${picked.name} (${picked.empId})` : 'Choose a person to assign'}
          </button>
        </div>
      )}
    </div>
  );
}

function AddItem({ intakeId, onChanged }: { intakeId: number; onChanged: (i: IntakeDto) => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [name, setName] = useState('');
  if (!open) return <button className="link-btn small" onClick={() => setOpen(true)}>+ Add an item the AI missed</button>;
  return (
    <div className="row">
      <input className="input" style={{ flex: 2 }} placeholder="Task title" value={title} onChange={(e) => setTitle(e.target.value)} />
      <input className="input" style={{ flex: 1 }} placeholder="Person as said (optional)" value={name} onChange={(e) => setName(e.target.value)} />
      <button
        className="btn primary small"
        disabled={!title.trim()}
        onClick={async () => {
          try {
            onChanged(await api.post<IntakeDto>(`/intake/${intakeId}/proposals`, { title, mentionedName: name || null }));
            setTitle('');
            setName('');
            setOpen(false);
          } catch (err) {
            toast(err instanceof Error ? err.message : 'Failed', 'error');
          }
        }}
      >
        Add
      </button>
      <button className="btn small" onClick={() => setOpen(false)}>Cancel</button>
    </div>
  );
}

function IntakeCard({ intake, onChanged, onOpenTask }: { intake: IntakeDto; onChanged: (i: IntakeDto) => void; onOpenTask: (id: number) => void }) {
  const toast = useToast();
  const [expanded, setExpanded] = useState(false);
  const text = intake.transcript ?? intake.rawText;
  const proposals = intake.proposals;
  const pending = intake.proposals.filter((p) => p.status === 'pending').length;
  const sourceLabel =
    intake.source === 'telegram_voice'
      ? `Voice note${intake.audioDurationSec ? ` · ${Math.floor(intake.audioDurationSec / 60)}:${String(intake.audioDurationSec % 60).padStart(2, '0')}` : ''}`
      : intake.source === 'dashboard'
        ? 'Typed in dashboard'
        : 'Telegram message';

  return (
    <div className="card intake" id={`intake-${intake.id}`}>
      <div className="intake-head">
        <span className="icon-circle" aria-hidden>{intake.source === 'telegram_voice' ? '🎙️' : intake.source === 'dashboard' ? '🖥️' : '💬'}</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="card-title">{intake.summary ?? (intake.status === 'ready' ? 'Message' : 'New message')}</div>
          <div className="card-sub">
            {intake.from.name} · {sourceLabel} · {fmtDateTime(intake.createdAt)} ({relative(intake.createdAt)}) · #{intake.id}
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          {intake.status === 'failed' ? <Chip tone="red">Failed</Chip> : null}
          {intake.status === 'received' || intake.status === 'processing' ? <Chip tone="teal">{intake.source === 'telegram_voice' ? 'Transcribing…' : 'Extracting…'}</Chip> : null}
          {intake.status === 'ready' ? (pending ? <Chip tone="blue">{pending} to verify</Chip> : <Chip tone="green">Done</Chip>) : null}
        </div>
      </div>
      <div className="intake-body">
        {intake.hasAudio ? <audio controls preload="none" src={`/api/intake/${intake.id}/audio`} /> : null}
        {text ? (
          <div>
            <div className={`transcript ${!expanded && text.length > 380 ? 'clamp' : ''}`}>{text}</div>
            {text.length > 380 ? (
              <button className="link-btn small" onClick={() => setExpanded((e) => !e)}>{expanded ? 'Show less' : 'Show full transcript'}</button>
            ) : null}
          </div>
        ) : null}
        {intake.status === 'failed' ? (
          <div className="notice red row">
            <span style={{ flex: 1 }}>{intake.error ?? 'Processing failed.'} You can listen to it, retry, or add the tasks by hand.</span>
            <button
              className="btn small"
              onClick={async () => {
                try {
                  onChanged(await api.post<IntakeDto>(`/intake/${intake.id}/retry`));
                  toast('Retrying…', 'ok');
                } catch (err) {
                  toast(err instanceof Error ? err.message : 'Failed', 'error');
                }
              }}
            >
              Retry
            </button>
          </div>
        ) : null}
        {intake.status === 'ready' && intake.proposals.length === 0 ? (
          <div className="notice grey">No action items were found in this message.</div>
        ) : null}
        {proposals.map((p) => (
          <ProposalCard key={`${p.id}-${p.status}`} p={p} onChanged={onChanged} onOpenTask={onOpenTask} />
        ))}
        {intake.status === 'ready' || intake.status === 'failed' ? <AddItem intakeId={intake.id} onChanged={onChanged} /> : null}
      </div>
    </div>
  );
}

function Compose({ onCreated }: { onCreated: () => void }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="card card-pad">
      <div className="card-title">Add instructions received in person or by phone</div>
      <div className="card-sub" style={{ marginBottom: 10 }}>
        Type what the Principal asked for. It is split into action items the same way as a voice note.
      </div>
      <textarea className="textarea" placeholder="e.g. Ask Ravi Kumar from CSE to send the NAAC data by Friday, and Meena to share the lab budget tomorrow." value={text} onChange={(e) => setText(e.target.value)} />
      <div className="row" style={{ marginTop: 10 }}>
        <span className="spacer" />
        <button
          className="btn primary"
          disabled={busy || !text.trim()}
          onClick={async () => {
            setBusy(true);
            try {
              await api.post('/intake', { text });
              setText('');
              toast('Added. Extracting action items…', 'ok');
              onCreated();
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Failed', 'error');
            } finally {
              setBusy(false);
            }
          }}
        >
          Extract action items
        </button>
      </div>
    </div>
  );
}

export function InboxPage({ me }: { me: MeDto }) {
  const { query } = useLocation();
  const tab: Tab = query.get('tab') === 'all' ? 'all' : 'review';
  const { data, error, loading, reload, setData } = useApi<IntakeDto[]>(
    `/intake?filter=${tab === 'all' ? 'all' : 'needs_review'}`,
    15_000,
  );
  const [openTask, setOpenTask] = useState<number | null>(null);

  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (hash && data) document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [data]);

  const replace = (updated: IntakeDto) => setData((rows) => (rows ? rows.map((r) => (r.id === updated.id ? updated : r)) : rows));

  const visible = data;

  const counts = useMemo(() => {
    const rows = data ?? [];
    return { pending: rows.reduce((n, i) => n + i.proposals.filter((p) => p.status === 'pending').length, 0) };
  }, [data]);

  return (
    <>
      <PageHead
        title="Review inbox"
        sub="Voice notes and messages from the Principal, transcribed and split into action items. Verify each one, pick the right person and assign."
      />
      <div className="toolbar">
        <div className="tabs" role="tablist">
          <button className={`tab ${tab === 'review' ? 'active' : ''}`} onClick={() => navigate('/inbox')}>
            Needs review{tab !== 'all' ? <span className="n">{counts.pending}</span> : null}
          </button>
          <button className={`tab ${tab === 'all' ? 'active' : ''}`} onClick={() => navigate('/inbox?tab=all')}>
            All messages
          </button>
        </div>
        <span className="spacer" />
        <button className="btn small" onClick={() => void reload()}>↻ Refresh</button>
      </div>
      <div className="stack">
        {tab === 'review' && me.can.submitIntake ? <Compose onCreated={() => void reload()} /> : null}
        <Loadable data={visible} error={error} loading={loading}>
          {(rows) =>
            rows.length === 0 ? (
              <div className="card">
                <Empty icon="📭" title="Nothing waiting for review">
                  When the Principal sends a voice note to the bot, it shows up here within a few seconds.
                </Empty>
              </div>
            ) : (
              rows.map((i) => <IntakeCard key={i.id} intake={i} onChanged={replace} onOpenTask={setOpenTask} />)
            )
          }
        </Loadable>
      </div>
      {openTask !== null ? <TaskDrawer me={me} taskId={openTask} onClose={() => setOpenTask(null)} /> : null}
    </>
  );
}
