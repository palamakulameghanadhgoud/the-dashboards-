import { createHash, randomBytes } from 'node:crypto';
import type { KeyValueStore } from '../../db/redis.js';
import type { Logger } from '../../utils/logger.js';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const STATE_TTL_SECONDS = 10 * 60;
const ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);

export interface GoogleAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  allowedDomains: string[];
}

export type GoogleSignInResult =
  | { ok: true; email: string; name: string | null }
  | { ok: false; reason: 'state' | 'exchange' | 'unverified' | 'domain'; email?: string };

const b64url = (buf: Buffer) => buf.toString('base64url');

/** Google OpenID Connect sign-in (authorization code + PKCE). Only allowed email domains get through. */
export function createGoogleAuth(config: GoogleAuthConfig, kv: KeyValueStore, logger: Logger, fetchFn: typeof fetch = fetch) {
  const stateKey = (state: string) => `oauth:google:${createHash('sha256').update(state).digest('hex')}`;

  return {
    allowedDomains: config.allowedDomains,

    async start(): Promise<{ url: string; state: string }> {
      const state = b64url(randomBytes(24));
      const verifier = b64url(randomBytes(32));
      const nonce = b64url(randomBytes(16));
      await kv.set(stateKey(state), JSON.stringify({ verifier, nonce }), STATE_TTL_SECONDS);
      const params = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: config.redirectUri,
        response_type: 'code',
        scope: 'openid email profile',
        state,
        nonce,
        code_challenge: b64url(createHash('sha256').update(verifier).digest()),
        code_challenge_method: 'S256',
        prompt: 'select_account',
      });
      if (config.allowedDomains.length === 1) params.set('hd', config.allowedDomains[0]!);
      return { url: `${AUTH_URL}?${params.toString()}`, state };
    },

    async finish(code: string, state: string, cookieState: string | undefined): Promise<GoogleSignInResult> {
      if (!state || state !== cookieState) return { ok: false, reason: 'state' };
      const raw = await kv.getDel(stateKey(state));
      if (!raw) return { ok: false, reason: 'state' };
      const { verifier, nonce } = JSON.parse(raw) as { verifier: string; nonce: string };

      let idToken: string | undefined;
      try {
        const res = await fetchFn(TOKEN_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: config.clientId,
            client_secret: config.clientSecret,
            redirect_uri: config.redirectUri,
            grant_type: 'authorization_code',
            code_verifier: verifier,
          }),
          signal: AbortSignal.timeout(10_000),
        });
        const body = (await res.json()) as { id_token?: string; error?: string };
        if (!res.ok || !body.id_token) {
          logger.warn({ status: res.status, error: body.error }, 'google token exchange failed');
          return { ok: false, reason: 'exchange' };
        }
        idToken = body.id_token;
      } catch (err) {
        logger.warn({ err }, 'google token exchange error');
        return { ok: false, reason: 'exchange' };
      }

      // The ID token came straight from Google's token endpoint over TLS, so its claims can be
      // trusted without re-checking the signature (OpenID Connect Core §3.1.3.7).
      let claims: Record<string, unknown>;
      try {
        claims = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
      } catch {
        return { ok: false, reason: 'exchange' };
      }
      const now = Math.floor(Date.now() / 1000);
      if (
        !ISSUERS.has(String(claims.iss)) ||
        claims.aud !== config.clientId ||
        typeof claims.exp !== 'number' ||
        claims.exp < now ||
        claims.nonce !== nonce
      ) {
        return { ok: false, reason: 'exchange' };
      }
      const email = String(claims.email ?? '').toLowerCase();
      if (!email || claims.email_verified !== true) return { ok: false, reason: 'unverified' };
      const domain = email.split('@')[1] ?? '';
      if (!config.allowedDomains.includes(domain)) return { ok: false, reason: 'domain', email };
      if (typeof claims.hd === 'string' && !config.allowedDomains.includes(claims.hd.toLowerCase())) {
        return { ok: false, reason: 'domain', email };
      }
      return { ok: true, email, name: typeof claims.name === 'string' ? claims.name : null };
    },
  };
}

export type GoogleAuth = ReturnType<typeof createGoogleAuth>;
