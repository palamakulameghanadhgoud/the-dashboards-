import type { Channel, Employee, Priority, Task } from '@prisma/client';
import { MAX_TASK_TITLE_LENGTH, MAX_TASKS_IN_LIST, NUDGE_COOLDOWN_SECONDS } from '../../config/constants.js';
import type { KeyValueStore } from '../../db/redis.js';
import { formatIst } from '../../utils/dates.js';
import type { Db, TxRunner } from '../../db/prisma.js';
import { assertCan, assertCanUpdateTask, Permission, type Actor } from '../../auth/rbac.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../utils/errors.js';
import type { AuditService } from '../audit/service.js';
import type { EmployeeService } from '../employees/service.js';
import type { NotificationService } from '../notifications/service.js';
import type { DeliveryResult, OutboundMessage } from '../notifications/types.js';
import {
  taskAssignedMessage,
  taskCancelledMessage,
  taskNudgeMessage,
  taskReassignedAwayMessage,
  taskStatusChangedMessage,
  taskUpdatedMessage,
} from '../notifications/templates.js';
import { NotificationType } from '../notifications/types.js';
import type { AssignDraftStore } from './draft-store.js';
import type { TaskRepository } from './repository.js';
import {
  ACTION_TARGET,
  CLOSED_STATUSES,
  type AssignDraft,
  type ConfirmResult,
  type ParsedAssignment,
  type PendingGroup,
  type PrepareResult,
  type StatusChangeResult,
  type TaskAction,
} from './types.js';

export interface TaskServiceDeps {
  db: Db;
  tx: TxRunner;
  repo: TaskRepository;
  employees: EmployeeService;
  audit: AuditService;
  notifications: NotificationService;
  drafts: AssignDraftStore;
  kv: KeyValueStore;
  clock?: () => Date;
}

export interface DirectTaskInput {
  title: string;
  description: string | null;
  assigneeEmpId: string;
  priority: Priority;
  dueAt: Date | null;
  requestId: string;
  sharedWith?: string[];
}

export type DirectTaskResult =
  | { kind: 'created'; task: Task; assignee: Employee; delivery: DeliveryResult }
  | { kind: 'already_created'; taskId: number };

export interface TaskEdit {
  title?: string;
  description?: string | null;
  priority?: Priority;
  dueAt?: Date | null;
}

export type TaskService = ReturnType<typeof createTaskService>;

function assertDraftOwner(actor: Actor, draft: AssignDraft): void {
  if (draft.actorEmpId !== actor.empId) {
    throw new ForbiddenError(
      `${actor.empId} does not own draft ${draft.id}`,
      'This request belongs to someone else.',
    );
  }
}

export function createTaskService(deps: TaskServiceDeps) {
  const { db, tx, repo, employees, audit, notifications, drafts, kv } = deps;
  const clock = deps.clock ?? (() => new Date());

  async function requireActiveEmployee(empId: string): Promise<Employee> {
    const emp = await employees.getById(empId);
    if (!emp || !emp.active) {
      throw new ValidationError(`employee ${empId} inactive or missing`, `Employee ${empId} is not active.`);
    }
    return emp;
  }

  async function resolveAssigner(actor: Actor, channel: Channel) {
    if (actor.role === 'pa') {
      const principal = await employees.getPrincipal();
      if (!principal) throw new ValidationError('no active principal', 'No active Principal is configured.');
      return { assignedBy: principal, assignedVia: 'pa' as const };
    }
    const self = await requireActiveEmployee(actor.empId);
    return { assignedBy: self, assignedVia: channel === 'alexa' ? ('alexa' as const) : ('direct' as const) };
  }

  async function notifyStatusChange(task: Task, actor: Actor, note: string | null): Promise<void> {
    const recipients = new Set<string>([task.createdBy]);
    if (task.status === 'done' || task.status === 'blocked') recipients.add(task.assignedBy);
    recipients.delete(actor.empId);
    if (recipients.size === 0) return;

    const [assignee, targets] = await Promise.all([
      employees.getById(task.assigneeEmpId),
      employees.getByIds([...recipients]),
    ]);
    if (!assignee) return;
    const message = taskStatusChangedMessage(task, assignee, task.status, note);
    await Promise.all(
      targets.map((r) =>
        notifications.sendToEmployee(r, NotificationType.TaskStatusChanged, message, {
          taskId: task.id,
          status: task.status,
        }),
      ),
    );
  }

  async function requireOpenTask(taskId: number): Promise<Task> {
    const task = await repo.findById(db, taskId);
    if (!task) throw new NotFoundError('task', taskId);
    if (CLOSED_STATUSES.includes(task.status)) {
      throw new ValidationError(`task ${taskId} closed`, 'This task is already closed.');
    }
    return task;
  }

  return {
    async catchUpMessages(employee: Employee, limit = 10): Promise<{ total: number; messages: OutboundMessage[] }> {
      const open = await db.task.findMany({
        where: { assigneeEmpId: employee.empId, status: { in: ['open', 'ack', 'in_progress', 'blocked'] } },
        include: { assigner: true, creator: true, followup: { include: { meeting: { include: { series: true } } } } },
        orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
      });
      const messages = open.slice(0, limit).map((t) => {
        const m = t.followup?.meeting;
        return taskAssignedMessage(t, t.assigner, t.creator, {
          meeting: m ? { title: m.title ?? m.series.name, series: m.series.name, at: formatIst(m.scheduledAt) } : undefined,
        });
      });
      return { total: open.length, messages };
    },

    async createDirect(actor: Actor, input: DirectTaskInput, channel: Channel): Promise<DirectTaskResult> {
      assertCan(actor, Permission.TaskAssign);
      const title = input.title.trim().slice(0, MAX_TASK_TITLE_LENGTH);
      if (!title) throw new ValidationError('empty title', 'The task needs a title.');
      if (input.dueAt && input.dueAt.getTime() <= clock().getTime()) {
        throw new ValidationError('due date in past', 'That deadline is already in the past.');
      }
      const key = `taskcreate:${actor.empId}:${input.requestId}`;
      if (!(await kv.setIfAbsent(key, 'pending', 24 * 60 * 60))) {
        const existing = Number(await kv.get(key));
        if (Number.isInteger(existing) && existing > 0) return { kind: 'already_created', taskId: existing };
        throw new ConflictError('create in progress', 'This task is already being created.');
      }
      try {
        const assignee = await requireActiveEmployee(input.assigneeEmpId);
        const issuer = await requireActiveEmployee(actor.empId);
        const { assignedBy, assignedVia } = await resolveAssigner(actor, channel);
        const task = await tx(async (t) => {
          const created = await repo.create(t, {
            title,
            description: input.description?.trim() || null,
            assignedBy: assignedBy.empId,
            assignedVia,
            createdBy: actor.empId,
            assigneeEmpId: assignee.empId,
            dueAt: input.dueAt,
            priority: input.priority,
          });
          await repo.addUpdate(t, { taskId: created.id, empId: actor.empId, status: 'open', note: 'created' });
          await audit.record(t, {
            actorEmpId: actor.empId,
            action: 'task.created',
            entity: 'task',
            entityId: created.id,
            after: created,
            channel,
          });
          return created;
        });
        await kv.set(key, String(task.id), 24 * 60 * 60);
        const delivery = await notifications.sendToEmployee(
          assignee,
          NotificationType.TaskAssigned,
          taskAssignedMessage(task, assignedBy, issuer, { sharedWith: input.sharedWith }),
          { taskId: task.id },
        );
        return { kind: 'created', task, assignee, delivery };
      } catch (err) {
        if ((await kv.get(key)) === 'pending') await kv.del(key);
        throw err;
      }
    },

    async updateDetails(actor: Actor, taskId: number, edit: TaskEdit): Promise<Task> {
      assertCan(actor, Permission.TaskManage);
      const task = await requireOpenTask(taskId);
      const data: TaskEdit = {};
      if (edit.title !== undefined) {
        const t = edit.title.trim();
        if (!t) throw new ValidationError('empty title', 'The task needs a title.');
        if (t !== task.title) data.title = t.slice(0, MAX_TASK_TITLE_LENGTH);
      }
      if (edit.description !== undefined) {
        const d = edit.description?.trim() || null;
        if (d !== task.description) data.description = d;
      }
      if (edit.priority !== undefined && edit.priority !== task.priority) data.priority = edit.priority;
      if (edit.dueAt !== undefined && edit.dueAt?.getTime() !== task.dueAt?.getTime()) {
        if (edit.dueAt && edit.dueAt.getTime() <= clock().getTime()) {
          throw new ValidationError('due date in past', 'That deadline is already in the past.');
        }
        data.dueAt = edit.dueAt;
      }
      if (Object.keys(data).length === 0) return task;

      const updated = await tx(async (t) => {
        const next = await repo.updateOpenFields(t, taskId, data);
        if (!next) throw new ConflictError(`task ${taskId} closed meanwhile`);
        const before = Object.fromEntries(Object.keys(data).map((k) => [k, task[k as keyof TaskEdit]]));
        await audit.record(t, {
          actorEmpId: actor.empId,
          action: 'task.updated',
          entity: 'task',
          entityId: taskId,
          before,
          after: data,
          channel: 'dashboard',
        });
        return next;
      });

      const changes: string[] = [];
      if (data.dueAt !== undefined) changes.push(`New deadline: ${data.dueAt ? formatIst(data.dueAt) : 'none'}`);
      if (data.priority !== undefined) changes.push(`Priority: ${data.priority}`);
      if (data.title !== undefined || data.description !== undefined) changes.push('Details were updated.');
      const assignee = await employees.getById(updated.assigneeEmpId);
      if (assignee) {
        await notifications.sendToEmployee(assignee, NotificationType.TaskUpdated, taskUpdatedMessage(updated, changes), {
          taskId,
        });
      }
      return updated;
    },

    async reassign(actor: Actor, taskId: number, toEmpId: string, note: string | null): Promise<Task> {
      assertCan(actor, Permission.TaskManage);
      const task = await requireOpenTask(taskId);
      if (task.assigneeEmpId === toEmpId) return task;
      const next = await requireActiveEmployee(toEmpId);
      const previous = await employees.getById(task.assigneeEmpId);
      const cleanNote = note?.trim().slice(0, 500) || null;

      const updated = await tx(async (t) => {
        const row = await repo.reassign(t, taskId, task.assigneeEmpId, next.empId);
        if (!row) throw new ConflictError(`task ${taskId} changed meanwhile`);
        await repo.addUpdate(t, { taskId, empId: actor.empId, status: 'open', note: `reassigned to ${next.empId}` });
        await audit.record(t, {
          actorEmpId: actor.empId,
          action: 'task.reassigned',
          entity: 'task',
          entityId: taskId,
          before: { assigneeEmpId: task.assigneeEmpId, status: task.status },
          after: { assigneeEmpId: next.empId, status: 'open', note: cleanNote },
          channel: 'dashboard',
        });
        return row;
      });

      const [assigner, issuer] = await Promise.all([
        employees.getById(updated.assignedBy),
        employees.getById(actor.empId),
      ]);
      if (assigner && issuer) {
        await notifications.sendToEmployee(
          next,
          NotificationType.TaskAssigned,
          taskAssignedMessage(updated, assigner, issuer),
          { taskId, reassigned: true },
        );
      }
      if (previous) {
        await notifications.sendToEmployee(
          previous,
          NotificationType.TaskReassigned,
          taskReassignedAwayMessage(updated),
          { taskId },
        );
      }
      return updated;
    },

    async cancel(actor: Actor, taskId: number, reason: string | null): Promise<Task> {
      assertCan(actor, Permission.TaskManage);
      const task = await requireOpenTask(taskId);
      const cleanReason = reason?.trim().slice(0, 500) || null;
      const updated = await tx(async (t) => {
        const next = await repo.transitionStatus(t, taskId, task.status, 'cancelled', clock());
        if (!next) throw new ConflictError(`task ${taskId} changed meanwhile`);
        await repo.addUpdate(t, { taskId, empId: actor.empId, status: 'cancelled', note: cleanReason });
        await audit.record(t, {
          actorEmpId: actor.empId,
          action: 'task.cancelled',
          entity: 'task',
          entityId: taskId,
          before: { status: task.status },
          after: { status: 'cancelled', reason: cleanReason },
          channel: 'dashboard',
        });
        return next;
      });
      const assignee = await employees.getById(updated.assigneeEmpId);
      if (assignee) {
        await notifications.sendToEmployee(
          assignee,
          NotificationType.TaskCancelled,
          taskCancelledMessage(updated, cleanReason),
          { taskId },
        );
      }
      return updated;
    },

    async nudge(
      actor: Actor,
      taskId: number,
      note: string | null,
    ): Promise<{ delivered: boolean; reason?: 'not_linked' | 'send_failed' | 'cooldown' }> {
      assertCan(actor, Permission.OverdueChase);
      const task = await requireOpenTask(taskId);
      if (!(await kv.setIfAbsent(`nudge:${taskId}`, actor.empId, NUDGE_COOLDOWN_SECONDS))) {
        return { delivered: false, reason: 'cooldown' };
      }
      const [assignee, sender] = await Promise.all([
        employees.getById(task.assigneeEmpId),
        employees.getById(actor.empId),
      ]);
      if (!assignee || !sender) throw new NotFoundError('employee', task.assigneeEmpId);
      const cleanNote = note?.trim().slice(0, 500) || null;
      const delivery = await notifications.sendToEmployee(
        assignee,
        NotificationType.TaskNudge,
        taskNudgeMessage(task, sender, cleanNote, clock()),
        { taskId },
      );
      if (!delivery.delivered) await kv.del(`nudge:${taskId}`);
      await audit.record(db, {
        actorEmpId: actor.empId,
        action: 'task.nudged',
        entity: 'task',
        entityId: taskId,
        after: { note: cleanNote, delivered: delivery.delivered },
        channel: 'dashboard',
      });
      return delivery.delivered ? { delivered: true } : { delivered: false, reason: delivery.reason };
    },

    async prepareAssignment(
      actor: Actor,
      parsed: ParsedAssignment,
      sourceText: string,
      channel: Channel,
    ): Promise<PrepareResult> {
      assertCan(actor, Permission.TaskAssign);
      if (parsed.dueAt && parsed.dueAt.getTime() <= clock().getTime()) {
        throw new ValidationError('due date in the past', 'That deadline is already in the past.');
      }

      const resolution = await employees.resolveAssignee(parsed.assignee);
      if (resolution.kind === 'not_found') return { kind: 'assignee_not_found', query: resolution.query };

      const draft: AssignDraft = {
        id: drafts.newId(),
        actorEmpId: actor.empId,
        assigneeEmpId: resolution.kind === 'found' ? resolution.employee.empId : null,
        candidateEmpIds: resolution.kind === 'ambiguous' ? resolution.candidates.map((c) => c.empId) : [],
        title: parsed.title,
        description: parsed.description,
        dueAt: parsed.dueAt?.toISOString() ?? null,
        priority: parsed.priority,
        sourceText,
        channel,
      };
      await drafts.save(draft);

      return resolution.kind === 'found'
        ? { kind: 'confirm', draft, assignee: resolution.employee }
        : { kind: 'pick', draft, candidates: resolution.candidates };
    },

    async pickAssignee(
      actor: Actor,
      draftId: string,
      empId: string,
    ): Promise<{ kind: 'confirm'; draft: AssignDraft; assignee: Employee } | { kind: 'expired' }> {
      assertCan(actor, Permission.TaskAssign);
      const draft = await drafts.get(draftId);
      if (!draft) return { kind: 'expired' };
      assertDraftOwner(actor, draft);
      if (!draft.candidateEmpIds.includes(empId) && draft.assigneeEmpId !== empId) {
        throw new ValidationError(`emp ${empId} not a candidate`, 'That person is not one of the options.');
      }
      const assignee = await requireActiveEmployee(empId);
      const updated: AssignDraft = { ...draft, assigneeEmpId: empId, candidateEmpIds: [] };
      await drafts.save(updated);
      return { kind: 'confirm', draft: updated, assignee };
    },

    async cancelAssignment(actor: Actor, draftId: string): Promise<'cancelled' | 'expired'> {
      const draft = await drafts.get(draftId);
      if (!draft) return 'expired';
      assertDraftOwner(actor, draft);
      await drafts.remove(draftId);
      return 'cancelled';
    },

    async confirmAssignment(actor: Actor, draftId: string, channel: Channel): Promise<ConfirmResult> {
      assertCan(actor, Permission.TaskAssign);
      const existingTaskId = await drafts.getCreatedTaskId(draftId);
      if (existingTaskId !== null) return { kind: 'already_created', taskId: existingTaskId };

      const peek = await drafts.get(draftId);
      if (!peek) return { kind: 'expired' };
      assertDraftOwner(actor, peek);
      if (!peek.assigneeEmpId) {
        throw new ValidationError('draft has no assignee', 'Pick who this task is for first.');
      }

      if (!(await drafts.claim(draftId))) {
        const raced = await drafts.getCreatedTaskId(draftId);
        return raced !== null ? { kind: 'already_created', taskId: raced } : { kind: 'in_progress' };
      }
      const draft = await drafts.take(draftId);
      if (!draft || !draft.assigneeEmpId) {
        await drafts.release(draftId);
        const raced = await drafts.getCreatedTaskId(draftId);
        return raced !== null ? { kind: 'already_created', taskId: raced } : { kind: 'expired' };
      }

      try {
        const assignee = await requireActiveEmployee(draft.assigneeEmpId);
        const issuer = await requireActiveEmployee(actor.empId);
        const { assignedBy, assignedVia } = await resolveAssigner(actor, channel);

        const task = await tx(async (t) => {
          const created = await repo.create(t, {
            title: draft.title,
            description: draft.description,
            assignedBy: assignedBy.empId,
            assignedVia,
            createdBy: actor.empId,
            assigneeEmpId: assignee.empId,
            dueAt: draft.dueAt ? new Date(draft.dueAt) : null,
            priority: draft.priority,
          });
          await repo.addUpdate(t, {
            taskId: created.id,
            empId: actor.empId,
            status: 'open',
            note: 'created',
          });
          await audit.record(t, {
            actorEmpId: actor.empId,
            action: 'task.created',
            entity: 'task',
            entityId: created.id,
            after: { ...created, sourceText: draft.sourceText },
            channel,
          });
          return created;
        });
        await drafts.markCreated(draftId, task.id);

        const delivery = await notifications.sendToEmployee(
          assignee,
          NotificationType.TaskAssigned,
          taskAssignedMessage(task, assignedBy, issuer),
          { taskId: task.id },
        );
        return { kind: 'created', task, assignee, delivery };
      } catch (err) {
        if ((await drafts.getCreatedTaskId(draftId)) === null) await drafts.save(draft);
        await drafts.release(draftId);
        throw err;
      }
    },

    async changeStatus(
      actor: Actor,
      taskId: number,
      action: TaskAction,
      channel: Channel,
      note: string | null = null,
    ): Promise<StatusChangeResult> {
      const task = await repo.findById(db, taskId);
      if (!task) throw new NotFoundError('task', taskId);
      assertCanUpdateTask(actor, task);

      const target = ACTION_TARGET[action];
      if (CLOSED_STATUSES.includes(task.status)) return { kind: 'unchanged', task, reason: 'closed' };
      if (task.status === target) return { kind: 'unchanged', task, reason: 'same_status' };
      if (action === 'ack' && task.status !== 'open')
        return { kind: 'unchanged', task, reason: 'invalid_transition' };

      const updated = await tx(async (t) => {
        const next = await repo.transitionStatus(t, task.id, task.status, target, clock());
        if (!next) return null;
        await repo.addUpdate(t, { taskId: task.id, empId: actor.empId, status: target, note });
        await audit.record(t, {
          actorEmpId: actor.empId,
          action: 'task.status_changed',
          entity: 'task',
          entityId: task.id,
          before: { status: task.status },
          after: { status: target, note },
          channel,
        });
        return next;
      });

      if (!updated) {
        const current = (await repo.findById(db, taskId)) ?? task;
        return { kind: 'unchanged', task: current, reason: 'same_status' };
      }

      await notifyStatusChange(updated, actor, note);
      return { kind: 'changed', task: updated, previous: task.status };
    },

    async listMyOpenTasks(actor: Actor): Promise<Task[]> {
      assertCan(actor, Permission.TaskViewOwn);
      return repo.listOpenForAssignee(db, actor.empId, MAX_TASKS_IN_LIST);
    },

    async listPendingByPerson(actor: Actor, limit = 200): Promise<PendingGroup[]> {
      assertCan(actor, Permission.TaskViewAll);
      const tasks = await repo.listAllOpen(db, limit);
      const groups = new Map<string, PendingGroup>();
      for (const { assignee, ...task } of tasks) {
        const group = groups.get(assignee.empId) ?? { assignee, tasks: [] };
        group.tasks.push(task);
        groups.set(assignee.empId, group);
      }
      return [...groups.values()];
    },
  };
}
