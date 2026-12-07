import type { Employee, MatchKind, Prisma, TaskProposal } from '@prisma/client';
import { MAX_TASK_TITLE_LENGTH } from '../../config/constants.js';
import { assertCan, Permission, type Actor } from '../../auth/rbac.js';
import type { Db, TxRunner } from '../../db/prisma.js';
import { ConflictError, NotFoundError, ValidationError } from '../../utils/errors.js';
import type { AuditService } from '../audit/service.js';
import { compactName, departmentMatches, type EmployeeService } from '../employees/service.js';
import type { NotificationService } from '../notifications/service.js';
import { taskAssignedMessage } from '../notifications/templates.js';
import { NotificationType } from '../notifications/types.js';
import type { TaskRepository } from '../tasks/repository.js';
import { aliasKey, type AliasRepository } from './aliases.js';
import type { IntakeRepository, IntakeWithRelations } from './repository.js';
import type {
  AssignProposalResult,
  CandidateView,
  IntakeFilter,
  IntakeView,
  ManualProposalInput,
  ProposalEdit,
  ProposalView,
} from './types.js';

export interface ReviewServiceDeps {
  db: Db;
  tx: TxRunner;
  repo: IntakeRepository;
  aliases: AliasRepository;
  tasks: TaskRepository;
  employees: EmployeeService;
  audit: AuditService;
  notifications: NotificationService;
  clock?: () => Date;
}

export type ReviewService = ReturnType<typeof createReviewService>;

const MAX_DESCRIPTION = 2000;

function cleanTitle(title: string | undefined): string | undefined {
  if (title === undefined) return undefined;
  const t = title.trim();
  if (!t) throw new ValidationError('empty title', 'The task needs a title.');
  return t.slice(0, MAX_TASK_TITLE_LENGTH);
}

function cleanDescription(description: string | null | undefined): string | null | undefined {
  if (description === undefined) return undefined;
  const d = description?.trim();
  return d ? d.slice(0, MAX_DESCRIPTION) : null;
}

function matchKindFor(count: number): MatchKind {
  return count === 0 ? 'none' : count === 1 ? 'single' : 'multiple';
}

export function createReviewService(deps: ReviewServiceDeps) {
  const { db, tx, repo, aliases, tasks, employees, audit, notifications } = deps;
  const clock = deps.clock ?? (() => new Date());

  function assertFuture(dueAt: Date | null | undefined): void {
    if (dueAt && dueAt.getTime() <= clock().getTime()) {
      throw new ValidationError('due date in past', 'That deadline is already in the past.');
    }
  }

  async function candidateViews(
    proposal: TaskProposal,
    people: Map<string, Employee>,
  ): Promise<CandidateView[]> {
    const remembered = proposal.mentionedName
      ? await aliases.lookup(db, aliasKey(proposal.mentionedName))
      : new Map();
    const wanted = proposal.mentionedName ? compactName(proposal.mentionedName) : null;
    return proposal.candidateEmpIds
      .map((id) => people.get(id))
      .filter((e): e is Employee => !!e)
      .map((employee) => ({
        employee,
        exactName: wanted !== null && compactName(employee.name) === wanted,
        departmentMatch: departmentMatches(employee.department, proposal.departmentHint),
        alias: remembered.get(employee.empId) ?? null,
      }));
  }

  async function toViews(rows: IntakeWithRelations[]): Promise<IntakeView[]> {
    const ids = new Set<string>();
    for (const r of rows) for (const p of r.proposals) p.candidateEmpIds.forEach((id) => ids.add(id));
    const people = new Map((await employees.getByIds([...ids])).map((e) => [e.empId, e]));
    const out: IntakeView[] = [];
    for (const r of rows) {
      const proposals: ProposalView[] = [];
      for (const { assignee, reviewer, ...proposal } of r.proposals) {
        proposals.push({
          proposal,
          candidates: await candidateViews(proposal, people),
          assignee,
          reviewer,
        });
      }
      const { from, proposals: _p, ...intake } = r;
      out.push({ intake, from, proposals });
    }
    return out;
  }

  async function requirePending(proposalId: number): Promise<TaskProposal> {
    const proposal = await repo.findProposal(db, proposalId);
    if (!proposal) throw new NotFoundError('item', proposalId);
    if (proposal.status !== 'pending') {
      throw new ConflictError(`proposal ${proposalId} is ${proposal.status}`);
    }
    return proposal;
  }

  return {
    async list(actor: Actor, filter: IntakeFilter, limit = 50): Promise<IntakeView[]> {
      assertCan(actor, Permission.IntakeReview);
      return toViews(await repo.list(db, filter, limit));
    },

    async get(actor: Actor, intakeId: number): Promise<IntakeView> {
      assertCan(actor, Permission.IntakeReview);
      const row = await repo.findWithRelations(db, intakeId);
      if (!row) throw new NotFoundError('message', intakeId);
      const [view] = await toViews([row]);
      return view!;
    },

    async editProposal(actor: Actor, proposalId: number, edit: ProposalEdit): Promise<TaskProposal> {
      assertCan(actor, Permission.IntakeReview);
      const before = await requirePending(proposalId);
      assertFuture(edit.dueAt);
      const data: Prisma.TaskProposalUncheckedUpdateManyInput = {
        title: cleanTitle(edit.title),
        description: cleanDescription(edit.description),
        priority: edit.priority,
        dueAt: edit.dueAt,
      };
      const updated = await tx(async (t) => {
        if (!(await repo.updatePendingProposal(t, proposalId, data))) {
          throw new ConflictError(`proposal ${proposalId} changed`);
        }
        await audit.record(t, {
          actorEmpId: actor.empId,
          action: 'proposal.edited',
          entity: 'proposal',
          entityId: proposalId,
          before: { title: before.title, description: before.description, priority: before.priority, dueAt: before.dueAt },
          after: data,
          channel: 'dashboard',
        });
        return repo.findProposal(t, proposalId);
      });
      return updated!;
    },

    async addManualProposal(actor: Actor, intakeId: number, input: ManualProposalInput): Promise<TaskProposal> {
      assertCan(actor, Permission.IntakeReview);
      const intake = await repo.findById(db, intakeId);
      if (!intake) throw new NotFoundError('message', intakeId);
      assertFuture(input.dueAt);
      const title = cleanTitle(input.title)!;
      const mentionedName = input.mentionedName?.trim() || null;
      const candidates = mentionedName
        ? await employees.findCandidates({ empId: null, name: mentionedName }, null)
        : [];
      const candidateEmpIds = candidates.map((c) => c.employee.empId);
      return tx(async (t) => {
        const created = await repo.createProposal(t, {
          intakeId,
          seq: await repo.nextSeq(t, intakeId),
          title,
          description: cleanDescription(input.description) ?? null,
          mentionedName,
          priority: input.priority ?? 'medium',
          dueAt: input.dueAt ?? null,
          matchKind: matchKindFor(candidateEmpIds.length),
          candidateEmpIds,
        });
        await audit.record(t, {
          actorEmpId: actor.empId,
          action: 'proposal.added',
          entity: 'proposal',
          entityId: created.id,
          after: created,
          channel: 'dashboard',
        });
        return created;
      });
    },

    async reject(actor: Actor, proposalId: number, reason: string | null): Promise<TaskProposal> {
      assertCan(actor, Permission.IntakeReview);
      await requirePending(proposalId);
      const note = reason?.trim().slice(0, 500) || null;
      return tx(async (t) => {
        const ok = await repo.updatePendingProposal(t, proposalId, {
          status: 'rejected',
          rejectReason: note,
          reviewedBy: actor.empId,
          reviewedAt: clock(),
        });
        if (!ok) throw new ConflictError(`proposal ${proposalId} changed`);
        await audit.record(t, {
          actorEmpId: actor.empId,
          action: 'proposal.rejected',
          entity: 'proposal',
          entityId: proposalId,
          after: { reason: note },
          channel: 'dashboard',
        });
        return (await repo.findProposal(t, proposalId))!;
      });
    },

    async assign(
      actor: Actor,
      proposalId: number,
      input: ProposalEdit & { assigneeEmpId: string },
    ): Promise<AssignProposalResult> {
      assertCan(actor, Permission.IntakeReview);
      const proposal = await repo.findProposal(db, proposalId);
      if (!proposal) throw new NotFoundError('item', proposalId);
      if (proposal.status !== 'pending') return { kind: 'already_reviewed', proposal };

      const title = cleanTitle(input.title) ?? proposal.title;
      const description = cleanDescription(input.description);
      const dueAt = input.dueAt === undefined ? proposal.dueAt : input.dueAt;
      const priority = input.priority ?? proposal.priority;
      if (dueAt && dueAt.getTime() <= clock().getTime()) {
        throw new ValidationError('due date in past', 'That deadline is already in the past. Pick a new one.');
      }

      const assignee = await employees.getById(input.assigneeEmpId.trim());
      if (!assignee?.active) {
        throw new ValidationError('assignee inactive', 'That person is not an active employee.');
      }
      const principal = await employees.getPrincipal();
      if (!principal) throw new ValidationError('no principal', 'No active Principal is configured.');
      const issuer = await employees.getById(actor.empId);
      if (!issuer) throw new ValidationError('issuer missing', 'Your account is not active.');
      const fromCandidates = proposal.candidateEmpIds.includes(assignee.empId);
      const now = clock();

      let task;
      try {
        task = await tx(async (t) => {
          const created = await tasks.create(t, {
            title,
            description: description === undefined ? proposal.description : description,
            assignedBy: principal.empId,
            assignedVia: 'pa',
            createdBy: actor.empId,
            assigneeEmpId: assignee.empId,
            dueAt,
            priority,
          });
          await tasks.addUpdate(t, {
            taskId: created.id,
            empId: actor.empId,
            status: 'open',
            note: `created from Principal message #${proposal.intakeId}`,
          });
          const ok = await repo.markProposalAssigned(t, proposalId, {
            assigneeEmpId: assignee.empId,
            taskId: created.id,
            reviewedBy: actor.empId,
            reviewedAt: now,
            title,
            priority,
            dueAt,
          });
          if (!ok) throw new ConflictError(`proposal ${proposalId} already reviewed`);
          if (proposal.mentionedName) {
            await aliases.confirm(t, aliasKey(proposal.mentionedName), assignee.empId, actor.empId, now);
          }
          await audit.record(t, {
            actorEmpId: actor.empId,
            action: 'proposal.assigned',
            entity: 'proposal',
            entityId: proposalId,
            before: {
              mentionedName: proposal.mentionedName,
              matchKind: proposal.matchKind,
              candidates: proposal.candidateEmpIds,
            },
            after: { assigneeEmpId: assignee.empId, taskId: created.id, fromCandidates },
            channel: 'dashboard',
          });
          await audit.record(t, {
            actorEmpId: actor.empId,
            action: 'task.created',
            entity: 'task',
            entityId: created.id,
            after: { ...created, source: { intakeId: proposal.intakeId, proposalId } },
            channel: 'dashboard',
          });
          return created;
        });
      } catch (err) {
        if (err instanceof ConflictError) {
          const latest = await repo.findProposal(db, proposalId);
          if (latest && latest.status !== 'pending') return { kind: 'already_reviewed', proposal: latest };
        }
        throw err;
      }

      const delivery = await notifications.sendToEmployee(
        assignee,
        NotificationType.TaskAssigned,
        taskAssignedMessage(task, principal, issuer),
        { taskId: task.id, proposalId },
      );
      return { kind: 'assigned', task, assignee, delivery, intakeId: proposal.intakeId };
    },
  };
}
