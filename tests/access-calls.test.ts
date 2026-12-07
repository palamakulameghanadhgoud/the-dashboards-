import { describe, expect, it } from 'vitest';
import type { Db, TxRunner } from '../src/db/prisma.js';
import { createAuditService } from '../src/modules/audit/service.js';
import { createGoogleAuth } from '../src/modules/auth/google.js';
import { createPlivoProvider, createVobizProvider } from '../src/modules/calls/provider.js';
import { createCallService, taskReason } from '../src/modules/calls/service.js';
import { isHod, resolveRecipients } from '../src/modules/contacts/recipients.js';
import { buildStaffWorkbook, parseStaffWorkbook } from '../src/modules/employees/excel.js';
import { createStaffImport } from '../src/modules/employees/staff-import.js';
import { createStaffService, normalizeEmail } from '../src/modules/employees/staff.js';
import { callbackData, parseCallbackData } from '../src/utils/callback-data.js';
import { employee, memoryEmployeeRepo, memoryKv, PA, PRINCIPAL, silentLogger } from './fakes.js';
import ExcelJS from 'exceljs';

const HOD_CSE = employee('2041', 'Ravi Kumar', 'employee', { department: 'CSE', designation: 'Head of Department', salutation: 'Dr.' });
const CSE_PROF = employee('2050', 'Anil Varma', 'employee', { department: 'CSE', designation: 'Professor' });
const HOD_ECE = employee('2060', 'Priya Sharma', 'employee', { department: 'ECE', designation: 'HoD' });
const GONE = employee('2099', 'Old Staff', 'employee', { department: 'CSE', active: false });
const ALL = [PRINCIPAL, PA, HOD_CSE, CSE_PROF, HOD_ECE, GONE];

describe('recipients', () => {
  it('detects HoDs from the designation', () => {
    expect([HOD_CSE, CSE_PROF, HOD_ECE].map(isHod)).toEqual([true, false, true]);
  });

  it('expands departments, HoDs and everyone; skips inactive people, the sender and office roles', () => {
    expect(resolveRecipients(ALL, { departments: ['cse'] }).map((e) => e.empId)).toEqual(['2050', '2041']);
    expect(resolveRecipients(ALL, { hodsOnly: true }).map((e) => e.empId)).toEqual(['2041', '2060']);
    expect(resolveRecipients(ALL, { departments: ['ECE'], hodsOnly: true }).map((e) => e.empId)).toEqual(['2060']);
    expect(resolveRecipients(ALL, { allStaff: true }).map((e) => e.empId).sort()).toEqual(['2041', '2050', '2060']);
    expect(resolveRecipients(ALL, { empIds: ['2041', '2099', '1002'] }, '1002').map((e) => e.empId)).toEqual(['2041']);
  });
});

describe('calls', () => {
  it('words the call reason for a task', () => {
    expect(taskReason('Submit IQAC data. ')).toBe('the task: Submit IQAC data');
  });

  it('places a Vobiz call with its auth headers and callback URLs', async () => {
    const seen: { url: string; body: Record<string, unknown>; headers: Headers }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      seen.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown>, headers: new Headers(init.headers) });
      return new Response(JSON.stringify({ api_id: 'x', message: 'Call fired', request_uuid: 'vb-1' }), { status: 200 });
    }) as unknown as typeof fetch;
    const p = createVobizProvider({ authId: 'MA_ID', authToken: 'tok', from: '+91 80 1234 5678', fetchFn: fake });
    const r = await p.place({ to: '9876543210', answerUrl: 'https://x/voice/answer/t', hangupUrl: 'https://x/voice/hangup/t', ringTimeoutSec: 30 });
    expect(r.providerCallId).toBe('vb-1');
    expect(seen[0]!.url).toBe('https://api.vobiz.ai/api/v1/Account/MA_ID/Call/');
    expect(seen[0]!.headers.get('x-auth-id')).toBe('MA_ID');
    expect(seen[0]!.headers.get('x-auth-token')).toBe('tok');
    expect(seen[0]!.body).toMatchObject({ from: '918012345678', to: '919876543210', answer_url: 'https://x/voice/answer/t', hangup_url: 'https://x/voice/hangup/t', hangup_on_ring: 30 });

    const broke = createVobizProvider({ authId: 'A', authToken: 'B', from: '1', fetchFn: (async () => new Response('{}', { status: 402 })) as unknown as typeof fetch });
    await expect(broke.place({ to: '9876543210', answerUrl: 'a', hangupUrl: 'b', ringTimeoutSec: 30 })).rejects.toThrow(/balance/);
  });

  function callHarness(recorded: boolean) {
    const call = { id: 1, token: 't'.repeat(32), status: 'ringing', providerCallId: 'vb-1' } as Record<string, unknown>;
    const db = {
      contactCall: {
        findUnique: async () => ({ ...call }),
        updateMany: async ({ data }: { data: Record<string, unknown> }) => {
          Object.assign(call, data);
          return { count: 1 };
        },
        count: async () => 0,
      },
    } as unknown as Db;
    const settings = { get: async () => (recorded ? { message: { file: 'm.mp3', ext: 'mp3', version: 3 } } : null), set: async () => undefined };
    const svc = createCallService({
      db,
      employees: { listActive: async () => [HOD_CSE] } as never,
      audit: createAuditService({ insert: async () => undefined }),
      notifications: {} as never,
      settings: settings as never,
      provider: { name: 'vobiz', live: true, place: async () => ({ providerCallId: 'vb-1' }) },
      mediaDir: 'data/media',
      publicUrl: 'https://office.example.test',
      callsPerSecond: 1,
      dailyLimit: 300,
      logger: silentLogger,
    });
    return { svc, call };
  }

  it('plays only the recorded message, twice, and no computer voice', async () => {
    const { svc, call } = callHarness(true);
    const xml = await svc.answerXml('t'.repeat(32));
    expect(xml).toContain('<Play loop="2">https://office.example.test/voice/clips/message.mp3?v=3</Play>');
    expect(xml).not.toContain('<Speak');
    expect(call.status).toBe('answered');
    expect(await callHarness(false).svc.answerXml('t'.repeat(32))).toContain('<Hangup/>');
  });

  it('refuses live calls until the message is recorded', async () => {
    await expect(callHarness(false).svc.place(PA, { empIds: ['2041'] })).rejects.toMatchObject({ userMessage: expect.stringMatching(/Record the call message/) });
  });

  it('reads Vobiz hangup callbacks', async () => {
    const { svc, call } = callHarness(true);
    call.status = 'ringing';
    await svc.hangup('t'.repeat(32), { CallStatus: 'completed', HangupCause: 'NO_ANSWER' });
    expect(call.status).toBe('no_answer');
    const b = callHarness(true);
    await b.svc.hangup('t'.repeat(32), { CallStatus: 'completed', AnswerTime: '2026-12-07 10:00:00', EndTime: '2026-12-07 10:00:24' });
    expect(b.call).toMatchObject({ status: 'completed', durationSec: 24 });
  });

  it('places a Plivo call with Indian numbering and callback URLs', async () => {
    const seen: { url: string; body: Record<string, unknown>; auth: string | null }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      seen.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown>, auth: new Headers(init.headers).get('authorization') });
      return new Response(JSON.stringify({ request_uuid: 'abc-123' }), { status: 201 });
    }) as unknown as typeof fetch;
    const p = createPlivoProvider({ authId: 'MAID', authToken: 'secret', from: '+91 80 1234 5678', fetchFn: fake });
    const r = await p.place({ to: '9876543210', answerUrl: 'https://x/voice/answer/t', hangupUrl: 'https://x/voice/hangup/t', ringTimeoutSec: 30 });
    expect(r.providerCallId).toBe('abc-123');
    expect(seen[0]!.url).toBe('https://api.plivo.com/v1/Account/MAID/Call/');
    expect(seen[0]!.body).toMatchObject({ from: '918012345678', to: '919876543210', answer_url: 'https://x/voice/answer/t', ring_timeout: 30 });
    expect(seen[0]!.auth).toBe(`Basic ${Buffer.from('MAID:secret').toString('base64')}`);
  });
});

describe('staff Excel', () => {
  it('round-trips the exported sheet', async () => {
    const data = await buildStaffWorkbook([HOD_CSE, { ...CSE_PROF, email: 'anil@klh.edu.in' }]);
    const rows = await parseStaffWorkbook(data);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ empId: '2050', name: 'Anil Varma', email: 'anil@klh.edu.in', role: 'employee', active: true, department: 'CSE' });
    expect(rows[0]!.salutation).toBe('Dr.');
  });

  async function sheet(rows: (string | number)[][]): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Staff access');
    rows.forEach((r) => ws.addRow(r));
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  const db = {
    employee: { findMany: async () => [{ empId: '2041', email: 'ravi@klh.edu.in' }] },
    notificationPref: { create: async () => undefined },
  } as unknown as Db;
  const tx: TxRunner = (fn) => fn(db);
  const build = () => {
    const repo = memoryEmployeeRepo([PRINCIPAL, PA, HOD_CSE]);
    const staff = createStaffService({ db, tx, repo, audit: createAuditService({ insert: async () => undefined }), allowedDomains: ['klh.edu.in', 'kluniversity.in'] });
    return { repo, imp: createStaffImport({ db, repo, staff, allowedDomains: ['klh.edu.in', 'kluniversity.in'] }) };
  };

  it('previews adds, updates and problems; only the Principal can grant PA access', async () => {
    const file = await sheet([
      ['Employee ID', 'Name', 'Email', 'Mobile', 'Department', 'Role', 'Active'],
      ['2041', 'Ravi Kumar', '', '', 'CSE', 'Staff', 'Yes'],
      ['3001', 'New Person', 'new@kluniversity.in', 9876543210, 'EEE', 'Staff', 'Yes'],
      ['3002', 'Wrong Mail', 'x@gmail.com', 9876543211, 'EEE', 'Staff', 'Yes'],
      ['3003', 'Would Be PA', 'pa2@klh.edu.in', 9876543212, 'Office', 'PA', 'Yes'],
      ['3004', 'Dup Mail', 'ravi@klh.edu.in', 9876543213, 'EEE', 'Staff', 'Yes'],
      ['2041', 'Twice', '', '', '', 'Staff', 'Yes'],
    ]);
    await expect(build().imp.preview(PA, file)).rejects.toMatchObject({ userMessage: expect.stringMatching(/appears twice/) });

    const ok = await sheet([
      ['Employee ID', 'Name', 'Email', 'Mobile', 'Department', 'Role', 'Active'],
      ['2041', 'Ravi Kumar', '', '', 'CSE Dept', 'Staff', 'No'],
      ['3001', 'New Person', 'new@kluniversity.in', 9876543210, 'EEE', 'Staff', 'Yes'],
      ['3002', 'Wrong Mail', 'x@gmail.com', 9876543211, 'EEE', 'Staff', 'Yes'],
      ['3003', 'Would Be PA', 'pa2@klh.edu.in', 9876543212, 'Office', 'PA', 'Yes'],
      ['3004', 'Dup Mail', 'ravi@klh.edu.in', 9876543213, 'EEE', 'Staff', 'Yes'],
    ]);
    const plan = await build().imp.preview(PA, ok);
    const by = Object.fromEntries(plan.rows.map((r) => [r.empId, r]));
    expect(by['2041']!.action).toBe('update');
    expect(by['2041']!.changes).toEqual(['department: CSE → CSE Dept', 'access: removed']);
    expect(by['3001']!.action).toBe('create');
    expect(by['3002']).toMatchObject({ action: 'error', message: expect.stringMatching(/klh\.edu\.in/) });
    expect(by['3003']).toMatchObject({ action: 'error', message: 'Only the Principal can give PA access.' });
    expect(by['3004']).toMatchObject({ action: 'error', message: expect.stringMatching(/already belongs to 2041/) });
    expect((await build().imp.preview(PRINCIPAL, ok)).rows.find((r) => r.empId === '3003')!.action).toBe('create');

    const { repo, imp } = build();
    const result = await imp.apply(PA, ok, false);
    expect(result.created).toEqual(['3001']);
    expect(repo.rows.get('3001')).toMatchObject({ email: 'new@kluniversity.in', phone: '9876543210', department: 'EEE' });
    expect(repo.rows.get('2041')!.active).toBe(false);
  });

  it('only accepts college email domains', () => {
    expect(normalizeEmail(' Ravi@KLH.edu.in ', ['klh.edu.in'])).toBe('ravi@klh.edu.in');
    let message = '';
    try {
      normalizeEmail('ravi@gmail.com', ['klh.edu.in', 'kluniversity.in']);
    } catch (err) {
      message = (err as { userMessage: string }).userMessage;
    }
    expect(message).toBe('Only @klh.edu.in or @kluniversity.in emails can be used.');
  });
});

describe('Google sign-in', () => {
  const idToken = (claims: Record<string, unknown>) =>
    `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;

  async function signIn(claims: (nonce: string) => Record<string, unknown>, tamperState = false) {
    const kv = memoryKv();
    let nonce = '';
    const fake = (async () => new Response(JSON.stringify({ id_token: idToken(claims(nonce)) }), { status: 200 })) as unknown as typeof fetch;
    const g = createGoogleAuth(
      { clientId: 'cid', clientSecret: 'cs', redirectUri: 'http://x/api/auth/google/callback', allowedDomains: ['klh.edu.in', 'kluniversity.in'] },
      kv,
      silentLogger,
      fake,
    );
    const { url, state } = await g.start();
    nonce = new URL(url).searchParams.get('nonce')!;
    expect(new URL(url).searchParams.get('code_challenge_method')).toBe('S256');
    return g.finish('code', state, tamperState ? 'other' : state);
  }

  const good = (nonce: string) => ({ iss: 'https://accounts.google.com', aud: 'cid', exp: Math.floor(Date.now() / 1000) + 300, nonce, email: 'Ravi@kluniversity.in', email_verified: true, hd: 'kluniversity.in', name: 'Ravi' });

  it('accepts a verified college account', async () => {
    expect(await signIn(good)).toEqual({ ok: true, email: 'ravi@kluniversity.in', name: 'Ravi' });
  });

  it('rejects other domains, unverified emails, wrong audience and a state that does not match the cookie', async () => {
    expect(await signIn((n) => ({ ...good(n), email: 'ravi@gmail.com', hd: undefined }))).toMatchObject({ ok: false, reason: 'domain' });
    expect(await signIn((n) => ({ ...good(n), email_verified: false }))).toMatchObject({ ok: false, reason: 'unverified' });
    expect(await signIn((n) => ({ ...good(n), aud: 'someone-else' }))).toMatchObject({ ok: false, reason: 'exchange' });
    expect(await signIn((n) => ({ ...good(n), nonce: 'x' + n }))).toMatchObject({ ok: false, reason: 'exchange' });
    expect(await signIn(good, true)).toMatchObject({ ok: false, reason: 'state' });
  });
});

describe('AI confirm buttons', () => {
  it('round-trips the plan id', () => {
    expect(parseCallbackData(callbackData.agent(true, 'AbC_12-xyz9'))).toEqual({ kind: 'agent', run: true, planId: 'AbC_12-xyz9' });
    expect(parseCallbackData(callbackData.agent(false, 'AbC_12-xyz9'))).toEqual({ kind: 'agent', run: false, planId: 'AbC_12-xyz9' });
    expect(parseCallbackData('ag:ok:bad id')).toBeNull();
  });
});
