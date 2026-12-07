import { describe, expect, it } from 'vitest';
import { createMinutesWriter, MinutesError } from '../src/ai/minutes.js';
import { replaceTaskButtons } from '../src/channels/telegram/keyboards.js';
import { createStaffService } from '../src/modules/employees/staff.js';
import { createAuditService } from '../src/modules/audit/service.js';
import { taskActionButtons } from '../src/modules/notifications/templates.js';
import type { LlmClient } from '../src/ai/llm.js';
import type { Db, TxRunner } from '../src/db/prisma.js';
import { callbackData, parseCallbackData } from '../src/utils/callback-data.js';
import { memoryEmployeeRepo, PA, PRINCIPAL, RAVI_KUMAR, silentLogger } from './fakes.js';

describe('new callback data', () => {
  it('round-trips extension and meeting callbacks', () => {
    expect(parseCallbackData(callbackData.extRequest(42))).toEqual({ kind: 'ext_request', taskId: 42 });
    expect(parseCallbackData(callbackData.extDecide(true, 7))).toEqual({ kind: 'ext_decide', approve: true, requestId: 7 });
    expect(parseCallbackData(callbackData.extDecide(false, 7))).toEqual({ kind: 'ext_decide', approve: false, requestId: 7 });
    expect(parseCallbackData(callbackData.meetingCapture(9))).toEqual({ kind: 'meeting_capture', meetingId: 9 });
    expect(parseCallbackData(callbackData.meetingNew())).toEqual({ kind: 'meeting_new' });
    expect(parseCallbackData('ex:ok:1;x')).toBeNull();
  });
});

describe('task buttons with “Need more time”', () => {
  it('offers more time on open tasks and removes it once done', () => {
    const open = taskActionButtons({ id: 5, status: 'open' });
    expect(open[1]?.[0]?.data).toBe(callbackData.extRequest(5));
    const markup = { inline_keyboard: open.map((r) => r.map((b) => ({ text: b.text, callback_data: b.data }))) };
    const after = replaceTaskButtons(markup, { id: 5, status: 'done' });
    expect(after.inline_keyboard).toEqual([]);
  });
});

function fakeLlm(output: unknown): LlmClient {
  return { completeJson: async () => output };
}

describe('minutes writer', () => {
  const meetingAt = new Date('2026-12-07T05:30:00.000Z');
  const base = {
    title: 'HoDs review',
    agenda: null,
    meetingAt,
    attendees: [{ empId: '2041', name: 'Ravi Kumar', department: 'CSE', designation: null }],
    carriedForward: [],
    transcript: 'Ravi to submit the NAAC file by Friday.',
    notes: null,
  };

  it('refuses when there is nothing to summarise', async () => {
    const w = createMinutesWriter({ llm: fakeLlm({}), logger: silentLogger, defaultDueHour: 17 });
    await expect(w.write({ ...base, transcript: null, notes: '  ' })).rejects.toBeInstanceOf(MinutesError);
  });

  it('drops invented employee IDs and resolves deadlines against the meeting date', async () => {
    const w = createMinutesWriter({
      llm: fakeLlm({
        crux: 'NAAC review.',
        key_points: ['NAAC file status'],
        decisions: [],
        action_items: [
          { title: 'Submit NAAC file', owner_name: 'Ravi', owner_emp_id: '2041', department_hint: null, due_phrase: 'by Friday', due_date: '2026-12-11', due_time: null, priority: null },
          { title: 'Book the hall', owner_name: 'Suresh', owner_emp_id: '9999', department_hint: null, due_phrase: null, due_date: null, due_time: null, priority: 'high' },
        ],
        open_questions: [],
        next_agenda: ['Check NAAC file'],
      }),
      logger: silentLogger,
      defaultDueHour: 17,
    });
    const out = await w.write(base);
    expect(out.actionItems[0]?.ownerEmpId).toBe('2041');
    expect(out.actionItems[0]?.dueAt?.toISOString()).toBe('2026-12-11T11:30:00.000Z');
    expect(out.actionItems[1]?.ownerEmpId).toBeNull();
    expect(out.actionItems[1]?.priority).toBe('high');
  });
});

describe('staff management rules', () => {
  const db = { notificationPref: { create: async () => undefined } } as unknown as Db;
  const tx: TxRunner = (fn) => fn(db);
  const audit = createAuditService({ insert: async () => undefined });
  const build = () => createStaffService({ db, tx, repo: memoryEmployeeRepo([PRINCIPAL, PA, RAVI_KUMAR]), audit, allowedDomains: ['klh.edu.in', 'kluniversity.in'] });

  it('lets the PA edit staff phone numbers but not the Principal', async () => {
    const staff = build();
    const updated = await staff.update(PA, RAVI_KUMAR.empId, { phone: '+91 98765 43210' });
    expect(updated.phone).toBe('9876543210');
    await expect(staff.update(PA, PRINCIPAL.empId, { phone: '9999999999' })).rejects.toThrow();
  });

  it('only lets the Principal create a PA and rejects bad phone numbers', async () => {
    const staff = build();
    const input = { empId: '3001', name: 'New PA', department: null, designation: null, role: 'pa' as const, phone: '9123456789' };
    await expect(staff.create(PA, input)).rejects.toThrow();
    await expect(staff.create(PRINCIPAL, { ...input, phone: '123' })).rejects.toThrow();
    const created = await staff.create(PRINCIPAL, input);
    expect(created.role).toBe('pa');
  });

  it('never lets anyone deactivate themselves', async () => {
    const staff = build();
    await expect(staff.update(PA, PA.empId, { active: false })).rejects.toThrow();
  });
});
