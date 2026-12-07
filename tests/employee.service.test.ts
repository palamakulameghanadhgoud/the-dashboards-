import { describe, expect, it } from 'vitest';
import { buildHarness, employee } from './fakes.js';

const NEW_HIRE = employee('3001', 'Kiran Rao', 'employee', { telegramChatId: null, email: 'kiran.rao@klh.edu.in' });
const CHAT = 555_000_111n;

function codeFrom(subject: string): string {
  return /(\d{6})/.exec(subject)![1]!;
}

describe('telegram linking (emp ID + emailed code)', () => {
  it('emails a code to the address on file and links when the code is typed', async () => {
    const h = buildHarness({ seed: [NEW_HIRE] });
    const begin = await h.employees.beginLink(CHAT, '3001');
    expect(begin).toEqual({ kind: 'code_sent', maskedEmail: 'ki•••••••@klh.edu.in', delivered: true });
    expect(h.mails).toHaveLength(1);
    expect(h.mails[0]!.to).toBe('kiran.rao@klh.edu.in');
    const res = await h.employees.verifyCode(CHAT, codeFrom(h.mails[0]!.subject), 'telegram');
    expect(res.kind).toBe('linked');
    expect(h.employeeRepo.rows.get('3001')!.telegramChatId).toBe(CHAT);
    expect(h.auditEntries).toEqual([expect.objectContaining({ action: 'employee.telegram_linked', entityId: '3001' })]);
    expect((await h.employees.getActiveByChatId(CHAT))?.empId).toBe('3001');
  });

  it('rejects a wrong code and locks out after repeated failures', async () => {
    const h = buildHarness({ seed: [NEW_HIRE] });
    await h.employees.beginLink(CHAT, '3001');
    const right = codeFrom(h.mails[0]!.subject);
    const wrong = right === '000000' ? '111111' : '000000';
    expect(await h.employees.verifyCode(CHAT, wrong, 'telegram')).toEqual({ kind: 'verification_failed', attemptsLeft: 4 });
    let last;
    for (let i = 0; i < 4; i++) last = await h.employees.verifyCode(CHAT, wrong, 'telegram');
    expect(last).toEqual({ kind: 'locked' });
    expect(await h.employees.verifyCode(CHAT, right, 'telegram')).toEqual({ kind: 'locked' });
    expect(await h.employees.beginLink(CHAT, '3001')).toEqual({ kind: 'locked' });
    expect(h.employeeRepo.rows.get('3001')!.telegramChatId).toBeNull();
  });

  it('a code only works in the chat that asked for it', async () => {
    const h = buildHarness({ seed: [NEW_HIRE] });
    await h.employees.beginLink(CHAT, '3001');
    const res = await h.employees.verifyCode(999n, codeFrom(h.mails[0]!.subject), 'telegram');
    expect(res).toEqual({ kind: 'no_pending_request' });
  });

  it('explains unknown IDs and missing emails, and limits how many codes are sent', async () => {
    const h = buildHarness({ seed: [NEW_HIRE, employee('3002', 'No Mail', 'employee', { telegramChatId: null })] });
    expect(await h.employees.beginLink(CHAT, '0000')).toEqual({ kind: 'not_found' });
    expect(await h.employees.beginLink(CHAT, '3002')).toEqual({ kind: 'no_email' });
    for (let i = 0; i < 3; i++) expect((await h.employees.beginLink(CHAT, '3001')).kind).toBe('code_sent');
    expect(await h.employees.beginLink(CHAT, '3001')).toEqual({ kind: 'rate_limited' });
    expect(h.mails).toHaveLength(3);
  });

  it('refuses an emp id already linked to another chat', async () => {
    const h = buildHarness({ seed: [{ ...NEW_HIRE, telegramChatId: 1n }] });
    expect(await h.employees.beginLink(CHAT, '3001')).toEqual({ kind: 'emp_linked_elsewhere' });
    expect(h.mails).toHaveLength(0);
  });
});
