import { describe, expect, it } from 'vitest';
import type { Actor } from '../src/auth/rbac.js';
import type { ParsedAssignment } from '../src/modules/tasks/types.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../src/utils/errors.js';
import { buildHarness, PA, PRINCIPAL, PRIYA, RAVI_KUMAR, RAVI_TEJA, UNLINKED } from './fakes.js';

const asActor = (e: { empId: string; role: Actor['role']; active: boolean }): Actor => ({
  empId: e.empId,
  role: e.role,
  active: e.active,
});
const principal = asActor(PRINCIPAL);
const pa = asActor(PA);
const ravi = asActor(RAVI_KUMAR);
const priya = asActor(PRIYA);

function parsed(overrides: Partial<ParsedAssignment> = {}): ParsedAssignment {
  return {
    assignee: { empId: '2041', name: null },
    title: 'Prepare the NAAC report',
    description: null,
    dueAt: new Date('2026-12-11T11:30:00.000Z'),
    priority: 'high',
    ...overrides,
  };
}

async function assign(h: ReturnType<typeof buildHarness>, actor: Actor, p = parsed()) {
  const prep = await h.tasks.prepareAssignment(actor, p, 'source text', 'telegram');
  if (prep.kind !== 'confirm') throw new Error(`expected confirm, got ${prep.kind}`);
  const res = await h.tasks.confirmAssignment(actor, prep.draft.id, 'telegram');
  if (res.kind !== 'created') throw new Error(`expected created, got ${res.kind}`);
  return res;
}

describe('task assignment', () => {
  it('principal assigns by emp id: creates task, audits, DMs assignee with buttons', async () => {
    const h = buildHarness();
    const prep = await h.tasks.prepareAssignment(
      principal,
      parsed(),
      'Give 2041 the NAAC report',
      'telegram',
    );
    expect(prep.kind).toBe('confirm');
    expect(h.taskRepo.rows).toHaveLength(0);

    const res = await h.tasks.confirmAssignment(
      principal,
      prep.kind === 'confirm' ? prep.draft.id : '',
      'telegram',
    );
    expect(res.kind).toBe('created');
    const task = h.taskRepo.rows[0]!;
    expect(task).toMatchObject({
      assignedBy: '1001',
      assignedVia: 'direct',
      createdBy: '1001',
      assigneeEmpId: '2041',
      status: 'open',
      priority: 'high',
    });
    expect(h.auditEntries).toEqual([
      expect.objectContaining({
        action: 'task.created',
        entity: 'task',
        entityId: task.id,
        actorEmpId: '1001',
      }),
    ]);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.chatId).toBe(RAVI_KUMAR.telegramChatId);
    expect(h.sent[0]!.message.text).toContain('NAAC report');
    expect(h.sent[0]!.message.buttons?.[0]?.map((b) => b.data)).toEqual([
      `tk:ack:${task.id}`,
      `tk:help:${task.id}`,
      `tk:done:${task.id}`,
    ]);
    expect(h.notificationLog).toEqual([expect.objectContaining({ empId: '2041', type: 'task.assigned' })]);
  });

  it('PA assigns on behalf of the principal', async () => {
    const h = buildHarness();
    const res = await assign(h, pa);
    expect(res.task).toMatchObject({ assignedBy: '1001', assignedVia: 'pa', createdBy: '1002' });
    expect(h.sent[0]!.message.text).toContain('via Sunita Lakshmi');
  });

  it('employees cannot assign', async () => {
    const h = buildHarness();
    await expect(h.tasks.prepareAssignment(ravi, parsed(), 'x', 'telegram')).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('confirm is idempotent: a second click does not create a duplicate', async () => {
    const h = buildHarness();
    const prep = await h.tasks.prepareAssignment(principal, parsed(), 'x', 'telegram');
    const id = prep.kind === 'confirm' ? prep.draft.id : '';
    const [a, b] = await Promise.all([
      h.tasks.confirmAssignment(principal, id, 'telegram'),
      h.tasks.confirmAssignment(principal, id, 'telegram'),
    ]);
    const third = await h.tasks.confirmAssignment(principal, id, 'telegram');
    expect([a.kind, b.kind].sort()).toEqual(['created', 'in_progress']);
    expect(third).toEqual({ kind: 'already_created', taskId: 1 });
    expect(h.taskRepo.rows).toHaveLength(1);
    expect(h.sent).toHaveLength(1);
  });

  it('only the drafting actor can confirm or cancel', async () => {
    const h = buildHarness();
    const prep = await h.tasks.prepareAssignment(principal, parsed(), 'x', 'telegram');
    const id = prep.kind === 'confirm' ? prep.draft.id : '';
    await expect(h.tasks.confirmAssignment(pa, id, 'telegram')).rejects.toBeInstanceOf(ForbiddenError);
    await expect(h.tasks.cancelAssignment(pa, id)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await h.tasks.cancelAssignment(principal, id)).toBe('cancelled');
    expect(await h.tasks.confirmAssignment(principal, id, 'telegram')).toEqual({ kind: 'expired' });
    expect(h.taskRepo.rows).toHaveLength(0);
  });

  it('ambiguous names ask the assigner to pick', async () => {
    const h = buildHarness();
    const prep = await h.tasks.prepareAssignment(
      principal,
      parsed({ assignee: { empId: null, name: 'Ravi' } }),
      'x',
      'telegram',
    );
    expect(prep.kind).toBe('pick');
    if (prep.kind !== 'pick') return;
    expect(prep.candidates.map((c) => c.empId).sort()).toEqual(['2041', '2044']);

    await expect(h.tasks.confirmAssignment(principal, prep.draft.id, 'telegram')).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(h.tasks.pickAssignee(principal, prep.draft.id, '2042')).rejects.toBeInstanceOf(
      ValidationError,
    );

    const picked = await h.tasks.pickAssignee(principal, prep.draft.id, RAVI_TEJA.empId);
    expect(picked.kind).toBe('confirm');
    const res = await h.tasks.confirmAssignment(principal, prep.draft.id, 'telegram');
    expect(res.kind === 'created' && res.task.assigneeEmpId).toBe('2044');
  });

  it('a unique name match resolves directly', async () => {
    const h = buildHarness();
    const prep = await h.tasks.prepareAssignment(
      principal,
      parsed({ assignee: { empId: null, name: 'priya' } }),
      'x',
      'telegram',
    );
    expect(prep.kind === 'confirm' && prep.assignee.empId).toBe('2042');
  });

  it('matches names written without spaces or with honorifics', async () => {
    const h = buildHarness();
    for (const name of ['Dr Ravikumar', 'ravikumar', 'Dr. Ravi Kumar']) {
      const prep = await h.tasks.prepareAssignment(
        principal,
        parsed({ assignee: { empId: null, name } }),
        'x',
        'telegram',
      );
      expect(prep.kind === 'confirm' && prep.assignee.empId).toBe('2041');
    }
  });

  it('reports unknown and inactive assignees', async () => {
    const h = buildHarness();
    expect(
      await h.tasks.prepareAssignment(
        principal,
        parsed({ assignee: { empId: '7777', name: null } }),
        'x',
        'telegram',
      ),
    ).toEqual({ kind: 'assignee_not_found', query: '7777' });
    expect(
      await h.tasks.prepareAssignment(
        principal,
        parsed({ assignee: { empId: '2099', name: null } }),
        'x',
        'telegram',
      ),
    ).toMatchObject({ kind: 'assignee_not_found' });
  });

  it('rejects past deadlines', async () => {
    const h = buildHarness();
    await expect(
      h.tasks.prepareAssignment(
        principal,
        parsed({ dueAt: new Date('2026-12-01T00:00:00Z') }),
        'x',
        'telegram',
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('still creates the task when the assignee has not started the bot', async () => {
    const h = buildHarness();
    const res = await assign(h, principal, parsed({ assignee: { empId: UNLINKED.empId, name: null } }));
    expect(res.delivery).toEqual({ delivered: false, reason: 'not_linked' });
    expect(h.taskRepo.rows).toHaveLength(1);
    expect(h.sent).toHaveLength(0);
  });
});

describe('task status changes', () => {
  it('assignee acknowledges; issuer is notified; repeat click is a no-op', async () => {
    const h = buildHarness();
    const { task } = await assign(h, pa);
    h.sent.length = 0;

    const first = await h.tasks.changeStatus(ravi, task.id, 'ack', 'telegram');
    expect(first).toMatchObject({ kind: 'changed', previous: 'open', task: { status: 'ack' } });
    expect(h.sent.map((s) => s.chatId)).toEqual([PA.telegramChatId]);
    expect(h.auditEntries.at(-1)).toMatchObject({
      action: 'task.status_changed',
      before: { status: 'open' },
      after: { status: 'ack' },
    });
    expect(h.taskRepo.updates.at(-1)).toMatchObject({ empId: '2041', status: 'ack' });

    const again = await h.tasks.changeStatus(ravi, task.id, 'ack', 'telegram');
    expect(again).toMatchObject({ kind: 'unchanged', reason: 'same_status' });
    expect(h.sent).toHaveLength(1);
  });

  it('done notifies both the issuing PA and the principal, then the task is closed', async () => {
    const h = buildHarness();
    const { task } = await assign(h, pa);
    h.sent.length = 0;

    const done = await h.tasks.changeStatus(ravi, task.id, 'done', 'telegram');
    expect(done).toMatchObject({ kind: 'changed', task: { status: 'done' } });
    expect(done.task.completedAt).toEqual(h.now);
    expect(h.sent.map((s) => s.chatId).sort()).toEqual([PA.telegramChatId, PRINCIPAL.telegramChatId].sort());

    expect(await h.tasks.changeStatus(ravi, task.id, 'help', 'telegram')).toMatchObject({
      kind: 'unchanged',
      reason: 'closed',
    });
  });

  it('need help marks the task blocked', async () => {
    const h = buildHarness();
    const { task } = await assign(h, principal);
    const res = await h.tasks.changeStatus(ravi, task.id, 'help', 'telegram');
    expect(res.task.status).toBe('blocked');
    expect(await h.tasks.changeStatus(ravi, task.id, 'ack', 'telegram')).toMatchObject({
      kind: 'unchanged',
      reason: 'invalid_transition',
    });
  });

  it('other employees and the PA cannot update someone else’s task', async () => {
    const h = buildHarness();
    const { task } = await assign(h, principal);
    await expect(h.tasks.changeStatus(priya, task.id, 'done', 'telegram')).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(h.tasks.changeStatus(pa, task.id, 'done', 'telegram')).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(h.taskRepo.rows[0]!.status).toBe('open');
  });

  it('unknown task ids raise NotFoundError', async () => {
    const h = buildHarness();
    await expect(h.tasks.changeStatus(ravi, 999, 'ack', 'telegram')).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('task listings', () => {
  it('mytasks returns only the actor’s open tasks', async () => {
    const h = buildHarness();
    await assign(h, principal);
    await assign(h, principal, parsed({ assignee: { empId: '2042', name: null } }));
    const { task } = await assign(h, principal, parsed({ title: 'Second' }));
    await h.tasks.changeStatus(ravi, task.id, 'done', 'telegram');

    const mine = await h.tasks.listMyOpenTasks(ravi);
    expect(mine.map((t) => t.assigneeEmpId)).toEqual(['2041']);
  });

  it('pending groups by person and is restricted to principal and PA', async () => {
    const h = buildHarness();
    await assign(h, principal);
    await assign(h, principal, parsed({ assignee: { empId: '2042', name: null } }));
    await assign(h, pa, parsed({ title: 'Another' }));

    const groups = await h.tasks.listPendingByPerson(pa);
    expect(groups.map((g) => [g.assignee.empId, g.tasks.length])).toEqual([
      ['2041', 2],
      ['2042', 1],
    ]);
    await expect(h.tasks.listPendingByPerson(ravi)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
