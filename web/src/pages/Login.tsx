import { useEffect, useState } from 'react';
import type { AuthOptionsDto, MeDto } from '../../../src/dashboard/contract';
import { api } from '../api';
import { Spinner } from '../components/ui';

const attempted = new Set<string>();

const ERRORS: Record<string, string> = {
  domain: 'Please use your college Google account (@klh.edu.in or @kluniversity.in).',
  not_registered: 'Your email is not on the staff list yet. Ask the PA to add your college email in the Staff directory.',
  staff_only: 'The web dashboard is for the Principal and the PA. Staff use the Telegram bot.',
  expired: 'The sign-in took too long. Please try again.',
  cancelled: 'Sign-in was cancelled.',
  google_failed: 'Google sign-in did not work. Please try again.',
  google_off: 'Google sign-in is not set up on this server yet.',
};

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

export function LoginPage({ onSignedIn }: { onSignedIn: (me: MeDto) => void }) {
  const [state, setState] = useState<'idle' | 'working' | 'error'>('idle');
  const [message, setMessage] = useState(() => ERRORS[new URLSearchParams(window.location.search).get('error') ?? ''] ?? '');
  const [options, setOptions] = useState<AuthOptionsDto | null>(null);

  useEffect(() => {
    api.get<AuthOptionsDto>('/auth/options').then(setOptions).catch(() => setOptions({ google: false, allowedDomains: [], botLink: null }));
  }, []);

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

  const domains = options?.allowedDomains.map((d) => `@${d}`).join(' or ') ?? '';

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
            <h1 style={{ fontSize: 20, margin: '6px 0 12px' }}>Sign in</h1>
            {message ? <div className="error-box" style={{ marginBottom: 12, textAlign: 'left' }}>{message}</div> : null}
            {options === null ? (
              <Spinner />
            ) : options.google ? (
              <>
                <a className="btn google-btn" href="/api/auth/google/start">
                  <GoogleMark /> Sign in with Google
                </a>
                <div className="muted small" style={{ marginTop: 8 }}>Use your college account ({domains}).</div>
                <div className="or-line">or with Telegram</div>
              </>
            ) : null}
            <ol>
              <li>Open the Campus Assistant bot in Telegram{options?.botLink ? <> (<a href={options.botLink} target="_blank" rel="noreferrer">open</a>)</> : null}.</li>
              <li>
                Send <span className="kbd">/dashboard</span>.
              </li>
              <li>Open the link it sends you (valid for 10 minutes, works once).</li>
            </ol>
            <p className="muted small">Only the Principal and the PA can use the dashboard. Staff use the Telegram bot.</p>
          </>
        )}
      </div>
    </div>
  );
}
