import { describe, expect, it } from 'vitest';
import { buildHarness, employee } from './fakes.js';

const NEW_HIRE = employee('3001', 'Kiran Rao', 'employee', { telegramChatId: null, phone: '9876543210' });
const CHAT = 555_000_111n;
const USER_ID = 555_000_111;

describe('telegram linking (/start)', () => {
  it('links when the shared contact is the user’s own and the phone matches', async () => {
    const h = buildHarness({ seed: [NEW_HIRE] });
    expect(await h.employees.beginLink(CHAT, '3001')).toEqual({ kind: 'await_contact' });
    const res = await h.employees.completeLink(
      CHAT,
      USER_ID,
      { phoneNumber: '+91 98765 43210', contactUserId: USER_ID },
      'telegram',
    );
    expect(res.kind).toBe('linked');
    expect(h.employeeRepo.rows.get('3001')!.telegramChatId).toBe(CHAT);
    expect(h.auditEntries).toEqual([
      expect.objectContaining({ action: 'employee.telegram_linked', entityId: '3001' }),
    ]);
    expect((await h.employees.getActiveByChatId(CHAT))?.empId).toBe('3001');
  });

  it('rejects someone else’s contact card', async () => {
    const h = buildHarness({ seed: [NEW_HIRE] });
    await h.employees.beginLink(CHAT, '3001');
    const res = await h.employees.completeLink(
      CHAT,
      USER_ID,
      { phoneNumber: '9876543210', contactUserId: 42 },
      'telegram',
    );
    expect(res).toEqual({ kind: 'not_own_contact' });
  });

  it('counts failed verifications and locks out', async () => {
    const h = buildHarness({ seed: [NEW_HIRE] });
    let last;
    for (let i = 0; i < 5; i++) {
      await h.employees.beginLink(CHAT, '3001');
      last = await h.employees.completeLink(
        CHAT,
        USER_ID,
        { phoneNumber: '9000000000', contactUserId: USER_ID },
        'telegram',
      );
    }
    expect(last).toEqual({ kind: 'locked' });
    expect(await h.employees.beginLink(CHAT, '3001')).toEqual({ kind: 'locked' });
    expect(h.employeeRepo.rows.get('3001')!.telegramChatId).toBeNull();
  });

  it('gives the same answer for unknown emp ids (no enumeration)', async () => {
    const h = buildHarness({ seed: [NEW_HIRE] });
    expect(await h.employees.beginLink(CHAT, '0000')).toEqual({ kind: 'await_contact' });
    const res = await h.employees.completeLink(
      CHAT,
      USER_ID,
      { phoneNumber: '9876543210', contactUserId: USER_ID },
      'telegram',
    );
    expect(res).toEqual({ kind: 'verification_failed', attemptsLeft: 4 });
  });

  it('refuses an emp id already linked to another chat', async () => {
    const h = buildHarness({ seed: [{ ...NEW_HIRE, telegramChatId: 1n }] });
    await h.employees.beginLink(CHAT, '3001');
    const res = await h.employees.completeLink(
      CHAT,
      USER_ID,
      { phoneNumber: '9876543210', contactUserId: USER_ID },
      'telegram',
    );
    expect(res).toEqual({ kind: 'emp_linked_elsewhere' });
  });
});
