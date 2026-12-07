import { useEffect, useRef, useState } from 'react';
import type { CallDto, CallStatusDto, ContactsDto, MessageResultDto, PlaceCallsDto } from '../../../src/dashboard/contract';
import { api } from '../api';
import { fmtDateTime } from '../format';
import { useApi } from '../hooks';
import { useToast } from '../toast';
import { Chip } from './ui';

export interface Recipients {
  empIds?: string[];
  departments?: string[];
  hodsOnly?: boolean;
  allStaff?: boolean;
  /** Human description, e.g. "Dr. Ravi Kumar" or "CSE department (12)". */
  label: string;
}

export const CALL_STATUS: Record<CallStatusDto, { label: string; tone: string; dot: string }> = {
  queued: { label: 'Waiting', tone: 'grey', dot: '' },
  ringing: { label: 'Ringing', tone: 'teal', dot: 'live' },
  answered: { label: 'On the call', tone: 'teal', dot: 'live' },
  completed: { label: 'Answered', tone: 'green', dot: 'ok' },
  no_answer: { label: 'No answer', tone: 'amber', dot: 'warn' },
  busy: { label: 'Busy', tone: 'amber', dot: 'warn' },
  failed: { label: 'Failed', tone: 'red', dot: 'bad' },
  test: { label: 'Test (not dialled)', tone: 'violet', dot: '' },
};
const FINAL: CallStatusDto[] = ['completed', 'no_answer', 'busy', 'failed', 'test'];

export function CallStatusChip({ status }: { status: CallStatusDto }) {
  const s = CALL_STATUS[status];
  return (
    <Chip tone={s.tone}>
      {s.dot ? <span className={`status-dot ${s.dot}`} /> : null}
      {s.label}
    </Chip>
  );
}

function Modal({ title, sub, onClose, children, wide }: { title: string; sub?: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ flex: 1 }}>
            <h2 style={{ fontSize: 18 }}>{title}</h2>
            {sub ? <div className="muted small" style={{ marginTop: 3 }}>{sub}</div> : null}
          </div>
          <button className="btn small" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

const body = (r: Recipients) => ({
  empIds: r.empIds ?? [],
  departments: r.departments ?? [],
  hodsOnly: !!r.hodsOnly,
  allStaff: !!r.allStaff,
});

/** Plays intro clip → spoken part (browser voice) → outro clip, roughly as the phone will. */
async function playPreview(spoken: string, clips: ContactsDto['clips'] | undefined) {
  const playClip = (kind: 'intro' | 'outro', fallback: string) =>
    new Promise<void>((resolve) => {
      if (clips?.[kind].recorded) {
        const a = new Audio(`/api/calls/clips/${kind}?v=${clips[kind].version}`);
        a.onended = () => resolve();
        a.onerror = () => resolve();
        void a.play().catch(() => resolve());
      } else speak(fallback).then(resolve);
    });
  const speak = (text: string) =>
    new Promise<void>((resolve) => {
      if (!('speechSynthesis' in window)) return resolve();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-IN';
      u.onend = () => resolve();
      u.onerror = () => resolve();
      window.speechSynthesis.speak(u);
    });
  await playClip('intro', "This is a call from the Principal's office.");
  await speak(spoken);
  await playClip('outro', "Please come to the Principal's office right now. Thank you.");
}

export function CallDialog({
  recipients,
  initialLine = '',
  taskId = null,
  onClose,
  onPlaced,
}: {
  recipients: Recipients;
  initialLine?: string;
  taskId?: number | null;
  onClose: () => void;
  onPlaced?: () => void;
}) {
  const toast = useToast();
  const contacts = useApi<ContactsDto>('/contacts');
  const [line, setLine] = useState(initialLine);
  const [alsoTelegram, setAlsoTelegram] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PlaceCallsDto | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const live = contacts.data?.callsLive ?? false;
  const batch = useApi<CallDto[]>(result && live ? '/calls?limit=200' : null, 3000);
  const calls = result ? (batch.data?.filter((c) => c.batchId === result.batchId) ?? result.calls) : [];

  useEffect(() => inputRef.current?.focus(), []);

  const place = async () => {
    setBusy(true);
    try {
      const r = await api.post<PlaceCallsDto>('/calls', { ...body(recipients), spokenLine: line, taskId, alsoTelegram });
      setResult(r);
      toast(r.live ? `Calling ${r.calls.length}…` : `Test mode: ${r.calls.length} call(s) logged, no phone rang.`, 'ok');
      onPlaced?.();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Calls failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const example = `${recipients.empIds?.length === 1 ? recipients.label : 'Dr. Ravi Kumar'}, this is regarding ${line.trim() || '…'}.`;
  const done = calls.length > 0 && calls.every((c) => FINAL.includes(c.status));

  return (
    <Modal title={`📞 Call ${recipients.label}`} sub="Automated call: your recorded greeting, then their name and the reason, then “Please come to the Principal’s office”." onClose={onClose}>
      {!result ? (
        <>
          {contacts.data && !live ? (
            <div className="notice amber">Test mode: no calling service is connected yet, so phones will not ring. Calls are still logged and the Telegram message is sent.</div>
          ) : null}
          <div className="field">
            <label htmlFor="call-line">The call is about</label>
            <input
              id="call-line"
              ref={inputRef}
              className="input"
              value={line}
              maxLength={160}
              placeholder="e.g. the NAAC criterion 3 report"
              onChange={(e) => setLine(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && line.trim() && !busy && void place()}
            />
          </div>
          <div className="panel small">
            <div>
              🎙️ <i>{contacts.data?.clips.intro.recorded ? 'Your recorded greeting' : '“This is a call from the Principal’s office.”'}</i>
            </div>
            <div>
              🤖 “{example}”
            </div>
            <div>
              🎙️ <i>{contacts.data?.clips.outro.recorded ? 'Your recorded closing' : '“Please come to the Principal’s office right now.”'}</i>
            </div>
            <div className="row">
              <button className="btn small" disabled={!line.trim()} onClick={() => void playPreview(example, contacts.data?.clips)}>▶ Hear a preview</button>
              <span className="muted">The message plays twice. Keep it short so the call stays under 30 seconds.</span>
            </div>
          </div>
          <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" checked={alsoTelegram} onChange={(e) => setAlsoTelegram(e.target.checked)} /> Also send it on Telegram
          </label>
          <div className="row">
            <span className="muted small">Press Enter to call</span>
            <span className="spacer" />
            <button className="btn" onClick={onClose}>Cancel</button>
            <button className="btn primary" disabled={busy || !line.trim()} onClick={place}>
              {busy ? 'Placing calls…' : `📞 Call ${recipients.label}`}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="table-wrap" style={{ maxHeight: '50vh', overflowY: 'auto' }}>
            <table className="table">
              <tbody>
                {calls.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <div className="cell-title">{c.person.name}</div>
                      <div className="cell-sub">{c.person.department ?? ''}</div>
                    </td>
                    <td>
                      <CallStatusChip status={c.status} />
                      {c.error ? <div className="small" style={{ color: '#a83a35' }}>{c.error}</div> : null}
                    </td>
                  </tr>
                ))}
                {result.skipped.map((s) => (
                  <tr key={s.empId}>
                    <td>{s.name}</td>
                    <td>
                      <Chip tone="red">Skipped</Chip> <span className="small">{s.reason}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row">
            <span className="muted small">{live && !done ? 'Updating live…' : 'Done.'}</span>
            <span className="spacer" />
            <button className="btn primary" onClick={onClose}>Close</button>
          </div>
        </>
      )}
    </Modal>
  );
}

export function MessageDialog({ recipients, initialText = '', onClose }: { recipients: Recipients; initialText?: string; onClose: () => void }) {
  const toast = useToast();
  const [text, setText] = useState(initialText);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<MessageResultDto | null>(null);
  const send = async () => {
    setBusy(true);
    try {
      const r = await api.post<MessageResultDto>('/contacts/message', { ...body(recipients), text });
      setResult(r);
      toast(`Sent to ${r.delivered.length}.`, 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`💬 Message ${recipients.label}`} sub="Sent on Telegram from the Principal’s office." onClose={onClose}>
      {!result ? (
        <>
          <textarea
            className="textarea"
            autoFocus
            rows={5}
            maxLength={1500}
            value={text}
            placeholder="Type the message…"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.key === 'Enter' && text.trim() && !busy && void send()}
          />
          <div className="row">
            <span className="muted small">Ctrl + Enter to send</span>
            <span className="spacer" />
            <button className="btn" onClick={onClose}>Cancel</button>
            <button className="btn primary" disabled={busy || !text.trim()} onClick={send}>
              {busy ? 'Sending…' : 'Send'}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="notice teal">✅ Delivered to {result.delivered.length}.</div>
          {result.notLinked.length ? (
            <div className="notice amber">
              Not on Telegram yet ({result.notLinked.length}): {result.notLinked.map((p) => p.name).join(', ')}. Send them the bot invite from the Staff directory, or call them.
            </div>
          ) : null}
          {result.failed.length ? <div className="notice red">Failed: {result.failed.map((p) => p.name).join(', ')}</div> : null}
          <div className="row">
            <span className="spacer" />
            <button className="btn primary" onClick={onClose}>Close</button>
          </div>
        </>
      )}
    </Modal>
  );
}

/** Records mono 16 kHz WAV in the browser (phone networks play WAV/MP3, not WebM). */
function useWavRecorder() {
  const [recording, setRecording] = useState(false);
  const state = useRef<{ ctx: AudioContext; stream: MediaStream; node: ScriptProcessorNode; chunks: Float32Array[] } | null>(null);

  const start = async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(stream);
    const node = ctx.createScriptProcessor(4096, 1, 1);
    const chunks: Float32Array[] = [];
    node.onaudioprocess = (e) => chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    source.connect(node);
    node.connect(ctx.destination);
    state.current = { ctx, stream, node, chunks };
    setRecording(true);
  };

  const stop = async (): Promise<Blob | null> => {
    const s = state.current;
    state.current = null;
    setRecording(false);
    if (!s) return null;
    s.node.disconnect();
    s.stream.getTracks().forEach((t) => t.stop());
    const rate = s.ctx.sampleRate;
    await s.ctx.close();
    const total = s.chunks.reduce((n, c) => n + c.length, 0);
    const all = new Float32Array(total);
    let o = 0;
    for (const c of s.chunks) {
      all.set(c, o);
      o += c.length;
    }
    const target = 16000;
    const ratio = rate / target;
    const samples = Math.floor(all.length / ratio);
    const buf = new DataView(new ArrayBuffer(44 + samples * 2));
    const w = (off: number, str: string) => [...str].forEach((ch, i) => buf.setUint8(off + i, ch.charCodeAt(0)));
    w(0, 'RIFF');
    buf.setUint32(4, 36 + samples * 2, true);
    w(8, 'WAVE');
    w(12, 'fmt ');
    buf.setUint32(16, 16, true);
    buf.setUint16(20, 1, true);
    buf.setUint16(22, 1, true);
    buf.setUint32(24, target, true);
    buf.setUint32(28, target * 2, true);
    buf.setUint16(32, 2, true);
    buf.setUint16(34, 16, true);
    w(36, 'data');
    buf.setUint32(40, samples * 2, true);
    for (let i = 0; i < samples; i++) {
      const v = Math.max(-1, Math.min(1, all[Math.floor(i * ratio)] ?? 0));
      buf.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
    }
    return new Blob([buf.buffer], { type: 'audio/wav' });
  };

  return { recording, start, stop };
}

const CLIP_HINT = {
  intro: '“This is a call from the Principal’s office, KLH Aziznagar.”',
  outro: '“Please come to the Principal’s office right now. Thank you.”',
} as const;

function ClipBox({ kind, info, onSaved }: { kind: 'intro' | 'outro'; info: ContactsDto['clips']['intro']; onSaved: () => void }) {
  const toast = useToast();
  const rec = useWavRecorder();
  const [draft, setDraft] = useState<Blob | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const url = draft ? URL.createObjectURL(draft) : info.recorded ? `/api/calls/clips/${kind}?v=${info.version}` : null;

  const save = async (blob: Blob) => {
    setBusy(true);
    try {
      await api.upload(`/calls/clips/${kind}`, blob);
      toast('Recording saved. All calls use it from now on.', 'ok');
      setDraft(null);
      onSaved();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Upload failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="clip-box">
      <div className="row">
        <b>{kind === 'intro' ? '1. Greeting (start of call)' : '2. Closing (end of call)'}</b>
        <span className="spacer" />
        {info.recorded ? <Chip tone="green">Recorded</Chip> : <Chip tone="grey">Using computer voice</Chip>}
      </div>
      <div className="muted small">Say: {CLIP_HINT[kind]}</div>
      {url ? <audio controls src={url} /> : null}
      <div className="row">
        {rec.recording ? (
          <button className="btn small danger" onClick={async () => setDraft(await rec.stop())}>
            <span className="rec-dot" /> Stop
          </button>
        ) : (
          <button className="btn small" onClick={() => rec.start().catch(() => toast('Microphone permission was denied.', 'error'))}>🎙️ Record</button>
        )}
        <button className="btn small" onClick={() => file.current?.click()}>⬆ Upload MP3/WAV</button>
        <input
          ref={file}
          type="file"
          accept="audio/mpeg,audio/wav,.mp3,.wav"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void save(f);
            e.target.value = '';
          }}
        />
        {draft ? (
          <>
            <span className="spacer" />
            <button className="btn small" onClick={() => setDraft(null)}>Discard</button>
            <button className="btn small primary" disabled={busy} onClick={() => void save(draft)}>Save this recording</button>
          </>
        ) : null}
      </div>
    </div>
  );
}

export function ClipSettings({ onClose }: { onClose: () => void }) {
  const contacts = useApi<ContactsDto>('/contacts');
  const recent = useApi<CallDto[]>('/calls?limit=50');
  return (
    <Modal title="🎙️ Call recordings & log" sub="Record the greeting and closing once in your own voice. The person’s name and the reason are spoken by the computer in between." onClose={onClose} wide>
      {contacts.data ? (
        <>
          <div className={`notice ${contacts.data.callsLive ? 'teal' : 'amber'}`}>
            {contacts.data.callsLive
              ? `Calls are live (${contacts.data.callProvider}).`
              : 'Test mode: no calling service connected yet. Add the provider keys in .env (see DEPLOY.md) to make phones ring.'}
          </div>
          <ClipBox kind="intro" info={contacts.data.clips.intro} onSaved={() => void contacts.reload()} />
          <ClipBox kind="outro" info={contacts.data.clips.outro} onSaved={() => void contacts.reload()} />
        </>
      ) : null}
      <h3 style={{ fontSize: 14 }}>Recent calls</h3>
      <div className="table-wrap" style={{ maxHeight: '35vh', overflowY: 'auto' }}>
        <table className="table">
          <tbody>
            {(recent.data ?? []).map((c) => (
              <tr key={c.id}>
                <td className="small muted" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(c.createdAt)}</td>
                <td>
                  <div className="cell-title">{c.person.name}</div>
                  <div className="cell-sub">“{c.spokenText}”</div>
                </td>
                <td>
                  <CallStatusChip status={c.status} />
                  {c.durationSec ? <div className="small muted">{c.durationSec}s</div> : null}
                </td>
              </tr>
            ))}
            {recent.data?.length === 0 ? (
              <tr>
                <td className="muted">No calls yet.</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}
