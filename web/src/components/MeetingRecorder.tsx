import { useEffect, useRef, useState } from 'react';
import type { MeetingDetailDto } from '../../../src/dashboard/contract';
import { api } from '../api';
import { useToast } from '../toast';

const SEGMENT_MS = 10 * 60 * 1000;

function pickMime(): string {
  for (const t of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) return t;
  }
  return '';
}

const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

export function MeetingRecorder({ meetingId, onSaved }: { meetingId: number; onSaved: (m: MeetingDetailDto) => void }) {
  const toast = useToast();
  const [state, setState] = useState<'idle' | 'starting' | 'recording' | 'finishing'>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [saved, setSaved] = useState(0);
  const [uploading, setUploading] = useState(0);
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const startedAt = useRef(0);
  const segmentTimer = useRef<number | null>(null);
  const stopping = useRef(false);
  const pending = useRef<Promise<unknown>[]>([]);

  const supported = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

  useEffect(() => {
    if (state !== 'recording') return;
    const t = window.setInterval(() => setElapsed(Date.now() - startedAt.current), 500);
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.clearInterval(t);
      window.removeEventListener('beforeunload', warn);
    };
  }, [state]);

  useEffect(
    () => () => {
      stopping.current = true;
      if (recorder.current?.state === 'recording') recorder.current.stop();
      stream.current?.getTracks().forEach((t) => t.stop());
    },
    [],
  );

  const upload = (blob: Blob) => {
    if (blob.size < 2000) return;
    setUploading((n) => n + 1);
    const p = api
      .upload<MeetingDetailDto>(`/meetings/${meetingId}/audio`, blob)
      .then((m) => {
        setSaved((n) => n + 1);
        onSaved(m);
      })
      .catch((err: unknown) => toast(`A part of the recording could not be saved: ${err instanceof Error ? err.message : 'error'}`, 'error'))
      .finally(() => setUploading((n) => n - 1));
    pending.current.push(p);
  };

  const startSegment = () => {
    if (!stream.current) return;
    const mime = pickMime();
    const rec = new MediaRecorder(stream.current, mime ? { mimeType: mime, audioBitsPerSecond: 32_000 } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      upload(new Blob(chunks, { type: (rec.mimeType || mime || 'audio/webm').split(';')[0] }));
      if (!stopping.current) startSegment();
    };
    rec.start(5000);
    recorder.current = rec;
    segmentTimer.current = window.setTimeout(() => rec.state === 'recording' && rec.stop(), SEGMENT_MS);
  };

  const start = async () => {
    setState('starting');
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      setState('idle');
      toast('Microphone access was blocked. Allow the microphone for this site in the browser and try again.', 'error');
      return;
    }
    stopping.current = false;
    startedAt.current = Date.now();
    setElapsed(0);
    setSaved(0);
    startSegment();
    setState('recording');
  };

  const stop = async () => {
    stopping.current = true;
    setState('finishing');
    if (segmentTimer.current) window.clearTimeout(segmentTimer.current);
    await new Promise<void>((resolve) => {
      const rec = recorder.current;
      if (!rec || rec.state !== 'recording') return resolve();
      rec.addEventListener('stop', () => resolve(), { once: true });
      rec.stop();
    });
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    await Promise.allSettled(pending.current);
    pending.current = [];
    setState('idle');
    toast('Recording saved. Press “Draft minutes with AI” when the meeting is over.', 'ok');
  };

  if (!supported) {
    return <div className="notice grey">This browser cannot record audio. Use Chrome or Edge, or record on Telegram with /minutes.</div>;
  }

  return (
    <div className="panel" style={{ background: state === 'recording' ? '#fff5f5' : undefined }}>
      <div className="row">
        {state === 'recording' || state === 'finishing' ? (
          <>
            <span style={{ width: 12, height: 12, borderRadius: 6, background: '#d92d20', display: 'inline-block', animation: 'spin 1.2s ease-in-out infinite alternate' }} />
            <b style={{ fontSize: 20, fontVariantNumeric: 'tabular-nums' }}>{clock(elapsed)}</b>
            <span className="muted small">
              {state === 'finishing' ? 'Saving…' : 'Recording — keep this page open'} · {saved} part{saved === 1 ? '' : 's'} saved
              {uploading ? ' · uploading…' : ''}
            </span>
            <span className="spacer" />
            <button className="btn danger" disabled={state === 'finishing'} onClick={stop}>
              ⏹ Stop
            </button>
          </>
        ) : (
          <>
            <button className="btn primary" disabled={state === 'starting'} onClick={start} style={{ fontSize: 15 }}>
              🎙️ {state === 'starting' ? 'Starting…' : 'Record with microphone'}
            </button>
            <span className="muted small">Records from this computer’s mic. Saved every 10 minutes so nothing is lost.</span>
          </>
        )}
      </div>
    </div>
  );
}
