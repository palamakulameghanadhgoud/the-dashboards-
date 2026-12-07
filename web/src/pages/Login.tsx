import { useEffect, useState } from 'react';
import type { MeDto } from '../../../src/dashboard/contract';
import { api } from '../api';
import { Spinner } from '../components/ui';

const attempted = new Set<string>();

export function LoginPage({ onSignedIn }: { onSignedIn: (me: MeDto) => void }) {
  const [state, setState] = useState<'idle' | 'working' | 'error'>('idle');
  const [message, setMessage] = useState('');

  useEffect(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get('token');
    if (!token || attempted.has(token)) return;
    attempted.add(token);
    window.history.replaceState({}, '', '/login');
    setState('working');
    api
      .post<MeDto>('/auth/exchange', { token })
      .then(onSignedIn)
      .catch((err: unknown) => {
        setState('error');
        setMessage(err instanceof Error ? err.message : 'Sign-in failed.');
      });
  }, [onSignedIn]);

  return (
    <div className="login-wrap">
      <div className="card login-card">
        <div className="brand-logo" style={{ alignItems: 'center' }}>
          <img src="/klh-logo.png" alt="KLH Deemed to be University, Aziznagar Campus" style={{ width: 220 }} />
          <div className="brand-sub">Principal’s Office · Campus Assistant</div>
        </div>
        {state === 'working' ? (
          <>
            <Spinner />
            <div className="muted">Signing you in…</div>
          </>
        ) : (
          <>
            <h1 style={{ fontSize: 20, margin: '6px 0 10px' }}>Sign in with Telegram</h1>
            {state === 'error' ? <div className="error-box" style={{ marginBottom: 12 }}>{message}</div> : null}
            <ol>
              <li>Open the Campus Assistant bot in Telegram.</li>
              <li>
                Send <span className="kbd">/dashboard</span>.
              </li>
              <li>Open the link it sends you (valid for 10 minutes, works once).</li>
            </ol>
            <p className="muted small">Only the Principal and the PA can use the dashboard.</p>
          </>
        )}
      </div>
    </div>
  );
}
