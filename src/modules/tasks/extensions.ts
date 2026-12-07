import type { Channel, Employee, ExtensionRequest, Task } from '@prisma/client';
import { assertCan, Permission, type Actor } from '../../auth/rbac.js';
import type { Db, TxRunner } from '../../db/prisma.js';
import type { KeyValueStore } from '../../db/redis.js';
import { callbackData } from '../../utils/callback-data.js';
import { formatIst, resolveDuePhrase } from '../../utils/dates.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../utils/errors.js';
import { escapeHtml } from '../../utils/format.js';
import type { AuditService } from '../audit/service.js';
import type { EmployeeService } from '../employees/service.js';
import type { NotificationService } from '../notifications/service.js';
import { dueLabel } from '../notifications/templates.js';
import { NotificationType } from '../notifications/types.js';
import type { TaskRow } from '../insights/repository.js';
import type { TaskRepository } from './repository.js';
import { CLOSED_STATUSES } from './types.js';

const PENDING_TTL_SECONDS = 600;
const pendingKey = (empId: string) => `ext:pending:${empId}`;

export interface ExtensionServiceDeps {
  db: Db;
  tx: TxRunner;
  tasks: TaskRepository;
  employees: EmployeeService;
  audit: AuditService;
  notifications: NotificationService;
  kv: KeyValueStore;
  defaultDueHour: number;
  dashboardUrl: string;
  clock?: () => Date;
}

const TASK_INCLUDE = { assignee: true, assigner: true, creator: true } as const;

export type ExtensionWithTask = ExtensionRequest & { task: TaskRow; requester: Employee; decider: Employee | null };

export type DecideResult =
  | { kind: 'decided'; request: ExtensionWithTask }
  | { kind: 'already_decided'; request: ExtensionWithTask };

export type ExtensionService = ReturnType<typeof createExtensionService>;

export function createExtensionService(deps: ExtensionServiceDeps) {
  const { db, tx, tasks, employees, audit, notifications, kv, defaultDueHour, dashboardUrl } = deps;
  const clock = deps.clock ?? (() => new Date());

  const load = (id: number) =>
    db.extensionRequest.findUnique({ where: { id }, include: { task: { include: TASK_INCLUDE }, requester: true, decider: true } });

  async function requireOwnOpenTask(actor: Actor, taskId: number): Promise<Task> {
    assertCan(actor, Permission.ExtensionRequest);
    const task = await tasks.findById(db, taskId);
    if (!task) throw new NotFoundError('task', taskId);
    if (task.assigneeEmpId !== actor.empId) {
      throw new ForbiddenError('not assignee', 'Only the person this task is assigned to can ask for more time.');
    }
    if (CLOSED_STATUSES.includes(task.status)) throw new ValidationError('closed', 'This task is already closed.');
    return task;
  }

  async function deciders(): Promise<Employee[]> {
    const [pas, principal] = await Promise.all([employees.listActiveByRole('pa'), employees.getPrincipal()]);
    return [...pas, ...(principal ? [principal] : [])];
  }

  function splitReason(text: string, now: Date): { dueAt: Date | null; reason: string | null } {
    const parts = text.split(/\s*(?:\n|\.\s|;|\bbecause\b|\breason\b:?|\bas\b)\s*/i);
    const dueAt = resolveDuePhrase(parts[0] ?? text, now, defaultDueHour) ?? resolveDuePhrase(text, now, defaultDueHour);
    const rest = text.slice((parts[0] ?? '').length).replace(/^[\s.;:,-]*(because|reason:?|as)?\s*/i, '').trim();
    return { dueAt, reason: rest || null };
  }

  return {
    async begin(actor: Actor, taskId: number): Promise<Task> {
      const task = await requireOwnOpenTask(actor, taskId);
      const existing = await db.extensionRequest.findFirst({ where: { taskId, status: 'pending' } });
      if (existing) {
        throw new ConflictError('pending exists', 'You already asked for more time on this task. Please wait for a decision.');
      }
      await kv.set(pendingKey(actor.empId), String(taskId), PENDING_TTL_SECONDS);
      return task;
    },

    async pendingTaskId(actor: Actor): Promise<number | null> {
      const v = await kv.get(pendingKey(actor.empId));
      return v ? Number(v) : null;
    },

    cancelPending: (actor: Actor) => kv.del(pendingKey(actor.empId)),

    async submit(
      actor: Actor,
      taskId: number,
      text: string,
      channel: Channel,
    ): Promise<{ kind: 'created'; request: ExtensionWithTask } | { kind: 'unparsed' }> {
      const task = await requireOwnOpenTask(actor, taskId);
      const now = clock();
      const { dueAt, reason } = splitReason(text.trim(), now);
      if (!dueAt) return { kind: 'unparsed' };
      if (dueAt <= now) throw new ValidationError('past date', 'That date is in the past. Please give a future date.');
      if (task.dueAt && dueAt <= task.dueAt) {
        throw new ValidationError('not later', `The new date must be after the current deadline (${formatIst(task.dueAt)}).`);
      }
      const created = await tx(async (t) => {
        const dup = await t.extensionRequest.findFirst({ where: { taskId, status: 'pending' } });
        if (dup) throw new ConflictError('pending exists', 'You already asked for more time on this task.');
        const r = await t.extensionRequest.create({
          data: { taskId, requestedBy: actor.empId, newDueAt: dueAt, reason: reason?.slice(0, 500) ?? null },
        });
        await audit.record(t, {
          actorEmpId: actor.empId,
          action: 'extension.requested',
          entity: 'task',
          entityId: taskId,
          before: { dueAt: task.dueAt?.toISOString() ?? null },
          after: { requestId: r.id, newDueAt: dueAt.toISOString(), reason },
          channel,
        });
        return r;
      });
      await kv.del(pendingKey(actor.empId));
      const request = (await load(created.id))!;

      const text_ = [
        `🗓️ <b>More time requested</b> — task #${task.id}`,
        `<b>${escapeHtml(task.title)}</b>`,
        `By: ${escapeHtml(request.requester.name)} (${request.requester.empId}${request.requester.department ? `, ${escapeHtml(request.requester.department)}` : ''})`,
        `Current deadline: ${dueLabel(task.dueAt)}`,
        `Asked for: <b>${formatIst(dueAt)}</b>`,
        reason ? `Reason: ${escapeHtml(reason)}` : null,
        '',
        `Or decide on the dashboard: ${dashboardUrl}/follow-ups`,
      ]
        .filter((l) => l !== null)
        .join('\n');
      const buttons = [
        [
          { text: '✅ Approve', data: callbackData.extDecide(true, created.id) },
          { text: '✖️ Reject', data: callbackData.extDecide(false, created.id) },
        ],
      ];
      for (const d of await deciders()) {
        if (d.empId === actor.empId) continue;
        await notifications.sendToEmployee(d, NotificationType.ExtensionRequested, { text: text_, buttons }, { requestId: created.id, taskId });
      }
      return { kind: 'created', request };
    },

    async decide(actor: Actor, requestId: number, approve: boolean, note: string | null, channel: Channel): Promise<DecideResult> {
      assertCan(actor, Permission.ExtensionDecide);
      const current = await load(requestId);
      if (!current) throw new NotFoundError('extension request', requestId);
      if (current.status !== 'pending') return { kind: 'already_decided', request: current };

      const won = await tx(async (t) => {
        const { count } = await t.extensionRequest.updateMany({
          where: { id: requestId, status: 'pending' },
          data: { status: approve ? 'approved' : 'rejected', decidedBy: actor.empId, decidedAt: clock() },
        });
        if (count !== 1) return false;
        if (approve) {
          await tasks.updateOpenFields(t, current.taskId, { dueAt: current.newDueAt });
          await tasks.addUpdate(t, {
            taskId: current.taskId,
            empId: actor.empId,
            status: current.task.status,
            note: `Deadline extended to ${formatIst(current.newDueAt)}${note ? ` — ${note}` : ''}`,
          });
        }
        await audit.record(t, {
          actorEmpId: actor.empId,
          action: approve ? 'extension.approved' : 'extension.rejected',
          entity: 'task',
          entityId: current.taskId,
          before: { dueAt: current.task.dueAt?.toISOString() ?? null },
          after: { requestId, newDueAt: approve ? current.newDueAt.toISOString() : current.task.dueAt?.toISOString() ?? null, note },
          channel,
        });
        return true;
      });
      const request = (await load(requestId))!;
      if (!won) return { kind: 'already_decided', request };

      const message = approve
        ? `✅ Your request for more time on task #${request.taskId} was approved.\n<b>${escapeHtml(request.task.title)}</b>\nNew deadline: <b>${formatIst(request.newDueAt)}</b>${note ? `\nNote: ${escapeHtml(note)}` : ''}`
        : `✖️ Your request for more time on task #${request.taskId} was not approved.\n<b>${escapeHtml(request.task.title)}</b>\nDeadline stays: ${dueLabel(request.task.dueAt)}${note ? `\nNote: ${escapeHtml(note)}` : ''}`;
      await notifications.sendToEmployee(request.requester, NotificationType.ExtensionDecided, { text: message }, { requestId, approve });
      return { kind: 'decided', request };
    },

    list(actor: Actor, status: 'pending' | 'all'): Promise<ExtensionWithTask[]> {
      assertCan(actor, Permission.ExtensionDecide);
      return db.extensionRequest.findMany({
        where: status === 'pending' ? { status: 'pending' } : {},
        include: { task: { include: TASK_INCLUDE }, requester: true, decider: true },
        orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
        take: 200,
      });
    },
  };
}
