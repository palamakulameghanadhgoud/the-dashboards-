import { randomBytes } from 'node:crypto';

export interface PlaceCallInput {
  /** 10-digit Indian mobile number. */
  to: string;
  answerUrl: string;
  hangupUrl: string;
  ringTimeoutSec: number;
}

export interface CallProvider {
  readonly name: 'test' | 'vobiz' | 'plivo';
  /** false = test mode: nothing is dialled. */
  readonly live: boolean;
  place(input: PlaceCallInput): Promise<{ providerCallId: string | null }>;
}

export class CallProviderError extends Error {}

export function createTestProvider(): CallProvider {
  return {
    name: 'test',
    live: false,
    async place() {
      return { providerCallId: `test-${randomBytes(6).toString('hex')}` };
    },
  };
}

export function createPlivoProvider(config: { authId: string; authToken: string; from: string; fetchFn?: typeof fetch }): CallProvider {
  const fetchFn = config.fetchFn ?? fetch;
  const auth = Buffer.from(`${config.authId}:${config.authToken}`).toString('base64');
  const from = config.from.replace(/\D/g, '');
  return {
    name: 'plivo',
    live: true,
    async place(input) {
      const res = await fetchFn(`https://api.plivo.com/v1/Account/${encodeURIComponent(config.authId)}/Call/`, {
        method: 'POST',
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from,
          to: `91${input.to}`,
          answer_url: input.answerUrl,
          answer_method: 'POST',
          hangup_url: input.hangupUrl,
          hangup_method: 'POST',
          ring_timeout: input.ringTimeoutSec,
          time_limit: 90,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const body = (await res.json().catch(() => null)) as { request_uuid?: string; error?: string; message?: string } | null;
      if (!res.ok) throw new CallProviderError(`plivo ${res.status}: ${body?.error ?? body?.message ?? 'request failed'}`);
      return { providerCallId: body?.request_uuid ?? null };
    },
  };
}

/**
 * Vobiz (https://vobiz.ai/docs/call/make-call): POST /api/v1/Account/{auth_id}/Call/ with
 * X-Auth-ID / X-Auth-Token headers. When answered, Vobiz fetches answer_url for the XML to play.
 */
export function createVobizProvider(config: { authId: string; authToken: string; from: string; fetchFn?: typeof fetch }): CallProvider {
  const fetchFn = config.fetchFn ?? fetch;
  const from = config.from.replace(/\D/g, '');
  return {
    name: 'vobiz',
    live: true,
    async place(input) {
      const res = await fetchFn(`https://api.vobiz.ai/api/v1/Account/${encodeURIComponent(config.authId)}/Call/`, {
        method: 'POST',
        headers: { 'X-Auth-ID': config.authId, 'X-Auth-Token': config.authToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from,
          to: `91${input.to}`,
          answer_url: input.answerUrl,
          answer_method: 'POST',
          hangup_url: input.hangupUrl,
          hangup_method: 'POST',
          // Stop ringing after this many seconds.
          hangup_on_ring: input.ringTimeoutSec,
          // The message plays twice; nothing needs longer than this.
          time_limit: 120,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const body = (await res.json().catch(() => null)) as { request_uuid?: string; error?: string; message?: string } | null;
      if (!res.ok) {
        const hint = res.status === 402 ? 'Vobiz balance is too low' : (body?.error ?? body?.message ?? 'request failed');
        throw new CallProviderError(`vobiz ${res.status}: ${hint}`);
      }
      return { providerCallId: body?.request_uuid ?? null };
    },
  };
}
