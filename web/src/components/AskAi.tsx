import { useEffect, useRef, useState } from 'react';
import type { AgentPlanDto, AgentRunDto } from '../../../src/dashboard/contract';
import { api } from '../api';
import { useToast } from '../toast';
import { Chip } from './ui';

const SUGGESTIONS = [
  'Call all HoDs about the IQAC meeting at 3 pm today',
  'Message the CSE department: submit attendance registers by Friday',
  'Who has overdue tasks in ECE?',
  'Remind everyone with overdue tasks',
  'Ask Lakshmi Narayana to send the EEE lab audit report by Monday, high priority',
];

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start(): void;
  stop(): void;
}

function speechRecognition(): SpeechRecognitionLike | null {
  const w = window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike; webkitSpeechRecognition?: new () => SpeechRecognitionLike };
  const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return Ctor ? new Ctor() : null;
}

export function AskAi({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<AgentPlanDto | null>(null);
  const [skip, setSkip] = useState<Set<number>>(new Set());
  const [results, setResults] = useState<AgentRunDto['results'] | null>(null);
  const [listening, setListening] = useState(false);
  const rec = useRef<SpeechRecognitionLike | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    box.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      rec.current?.stop();
    };
  }, [onClose]);

  const ask = async (command = text) => {
    if (!command.trim()) return;
    setBusy(true);
    setPlan(null);
    setResults(null);
    setSkip(new Set());
    try {
      setPlan(await api.post<AgentPlanDto>('/agent/plan', { text: command }));
    } catch (err) {
      toast(err instanceof Error ? err.message : 'The AI could not answer', 'error');
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    if (!plan?.planId) return;
    setBusy(true);
    try {
      const only = plan.actions.map((a) => a.index).filter((i) => !skip.has(i));
      const r = await api.post<AgentRunDto>(`/agent/plans/${plan.planId}/run`, { only });
      setResults(r.results);
      toast('Done.', 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const mic = () => {
    if (listening) {
      rec.current?.stop();
      return;
    }
    const r = speechRecognition();
    if (!r) {
      toast('Voice typing needs Chrome or Edge.', 'error');
      return;
    }
    r.lang = 'en-IN';
    r.interimResults = true;
    r.continuous = false;
    const before = text ? `${text.trim()} ` : '';
    r.onresult = (e) => setText(before + Array.from(e.results).map((x) => x[0]?.transcript ?? '').join(''));
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    rec.current = r;
    setListening(true);
    r.start();
  };

  const chosen = plan ? plan.actions.filter((a) => !skip.has(a.index)).length : 0;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal wide" role="dialog" aria-modal="true" aria-label="Ask AI" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ flex: 1 }}>
            <h2 style={{ fontSize: 18 }}>✨ Ask AI</h2>
            <div className="muted small">Type or speak. The AI prepares the calls, messages, tasks or reminders and waits for you to confirm.</div>
          </div>
          <button className="btn small" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="modal-body">
          <div className="row" style={{ alignItems: 'stretch', flexWrap: 'nowrap' }}>
            <textarea
              ref={box}
              className="textarea"
              rows={3}
              maxLength={2000}
              value={text}
              placeholder="e.g. Call all HoDs about the NAAC review at 3 pm"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  if (!busy) void ask();
                }
              }}
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <button className={`btn ${listening ? 'danger' : ''}`} onClick={mic} title="Speak">
                {listening ? <span className="rec-dot" /> : '🎙️'}
              </button>
              <button className="btn ai-btn" disabled={busy || !text.trim()} onClick={() => void ask()}>
                {busy && !plan ? '…' : 'Ask'}
              </button>
            </div>
          </div>
          {!plan && !busy ? (
            <div className="suggest">
              {SUGGESTIONS.map((s) => (
                <button key={s} onClick={() => { setText(s); void ask(s); }}>{s}</button>
              ))}
            </div>
          ) : null}
          {busy && !plan ? <div className="muted small">Thinking…</div> : null}
          {plan ? (
            <>
              <div className="ai-reply">🤖 {plan.reply}</div>
              {plan.actions.map((a) => {
                const off = skip.has(a.index);
                const result = results?.find((r) => r.index === a.index);
                return (
                  <div key={a.index} className={`ai-action ${off && !results ? 'off' : ''}`}>
                    {!results ? (
                      <input
                        type="checkbox"
                        checked={!off}
                        aria-label={`Include step ${a.index + 1}`}
                        onChange={() => setSkip((s) => { const n = new Set(s); if (n.has(a.index)) n.delete(a.index); else n.add(a.index); return n; })}
                        style={{ marginTop: 4 }}
                      />
                    ) : null}
                    <div style={{ flex: 1 }}>
                      <div className="cell-title">{a.title}</div>
                      <div className="small" style={{ marginTop: 3 }}>{a.detail}</div>
                      {a.warning ? <div className="small" style={{ marginTop: 4, color: '#8a5a0c' }}>⚠️ {a.warning}</div> : null}
                      {result ? (
                        <div style={{ marginTop: 6 }}>
                          <Chip tone={result.ok ? 'green' : 'red'}>{result.ok ? 'Done' : 'Failed'}</Chip> <span className="small">{result.summary}</span>
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              })}
              <div className="row">
                <span className="spacer" />
                {results || !plan.planId ? (
                  <>
                    <button className="btn" onClick={() => { setPlan(null); setResults(null); setText(''); box.current?.focus(); }}>Ask something else</button>
                    <button className="btn primary" onClick={onClose}>Close</button>
                  </>
                ) : (
                  <>
                    <button className="btn" onClick={() => { void api.post(`/agent/plans/${plan.planId}/discard`).catch(() => undefined); setPlan(null); }}>Cancel</button>
                    <button className="btn primary" disabled={busy || chosen === 0} onClick={run}>
                      {busy ? 'Working…' : `✅ Do it (${chosen} step${chosen === 1 ? '' : 's'})`}
                    </button>
                  </>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
