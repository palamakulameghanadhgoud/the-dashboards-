import type { Employee, OfficeUpdate } from '@prisma/client';
import { can, Permission, type Actor } from '../auth/rbac.js';
import { describeActivity } from '../modules/insights/activity.js';
import type { AuditRow, TaskRow } from '../modules/insights/repository.js';
import type { IntakeView, ProposalView } from '../modules/intake/types.js';
import type { ExtensionWithTask } from '../modules/tasks/extensions.js';
import { OPEN_STATUSES } from '../modules/tasks/types.js';
import type {
  ActivityDto,
  CapabilitiesDto,
  IntakeDto,
  MeDto,
  PersonDto,
  ProposalDto,
  TaskDto,
  UpdateDto,
  StaffDto,
  ExtensionDto,
  ContactPersonDto,
  CallDto,
} from './contract.js';
import { isHod } from '../modules/contacts/recipients.js';
import type { CallWithPerson } from '../modules/calls/service.js';

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

export function capabilities(actor: Actor): CapabilitiesDto {
  return {
    reviewIntake: can(actor, Permission.IntakeReview),
    submitIntake: can(actor, Permission.IntakeSubmit),
    manageTasks: can(actor, Permission.TaskManage),
    postUpdates: can(actor, Permission.UpdatePost),
    viewReports: can(actor, Permission.ReportView),
    manageStaff: can(actor, Permission.StaffManage),
    decideExtensions: can(actor, Permission.ExtensionDecide),
    editMinutes: can(actor, Permission.MomEdit),
    approveMinutes: can(actor, Permission.MomApprove),
    scheduleMeetings: can(actor, Permission.MeetingSchedule),
    contactStaff: can(actor, Permission.ContactStaff),
    useAgent: can(actor, Permission.AgentUse),
  };
}

export function meDto(e: Employee): MeDto {
  return {
    empId: e.empId,
    name: e.name,
    role: e.role,
    designation: e.designation,
    department: e.department,
    can: capabilities(e),
  };
}

export function personDto(e: Employee): PersonDto {
  return {
    empId: e.empId,
    name: e.name,
    department: e.department,
    designation: e.designation,
    role: e.role,
    telegramLinked: e.telegramChatId !== null,
    active: e.active,
  };
}

export function extensionDto(r: ExtensionWithTask, now: Date): ExtensionDto {
  return {
    id: r.id,
    status: r.status,
    newDueAt: r.newDueAt.toISOString(),
    reason: r.reason,
    createdAt: r.createdAt.toISOString(),
    decidedAt: iso(r.decidedAt),
    requester: personDto(r.requester),
    decider: r.decider ? personDto(r.decider) : null,
    task: taskDto(r.task, now),
  };
}

export function staffDto(e: Employee, actor: Actor): StaffDto {
  const editable =
    e.role === 'principal' ? actor.empId === e.empId : e.role === 'pa' ? actor.role === 'principal' || actor.empId === e.empId : true;
  return { ...personDto(e), phone: e.phone, email: e.email, salutation: e.salutation, editable };
}

export function contactPersonDto(e: Employee): ContactPersonDto {
  return { ...personDto(e), phone: e.phone, isHod: isHod(e) };
}

export function callDto(c: CallWithPerson): CallDto {
  return {
    id: c.id,
    batchId: c.batchId,
    person: personDto(c.employee),
    status: c.status,
    spokenText: c.spokenText,
    taskId: c.taskId,
    durationSec: c.durationSec,
    error: c.error,
    note: c.hangupCause,
    createdAt: c.createdAt.toISOString(),
  };
}

export function taskDto(t: TaskRow, now: Date): TaskDto {
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    status: t.status,
    priority: t.priority,
    dueAt: iso(t.dueAt),
    createdAt: t.createdAt.toISOString(),
    completedAt: iso(t.completedAt),
    overdue: OPEN_STATUSES.includes(t.status) && !!t.dueAt && t.dueAt.getTime() < now.getTime(),
    assignedVia: t.assignedVia,
    assignee: personDto(t.assignee),
    assignedBy: personDto(t.assigner),
    createdBy: personDto(t.creator),
  };
}

export function activityDto(row: AuditRow): ActivityDto {
  return {
    id: row.id,
    at: row.createdAt.toISOString(),
    actor: row.actor ? { empId: row.actor.empId, name: row.actor.name } : null,
    action: row.action,
    entity: row.entity,
    entityId: row.entityId,
    channel: row.channel,
    summary: describeActivity(row),
  };
}

export function updateDto(u: OfficeUpdate & { author: Employee }): UpdateDto {
  return {
    id: u.id,
    author: personDto(u.author),
    body: u.body,
    important: u.important,
    taskId: u.taskId,
    createdAt: u.createdAt.toISOString(),
  };
}

export function proposalDto(v: ProposalView): ProposalDto {
  const p = v.proposal;
  return {
    id: p.id,
    intakeId: p.intakeId,
    seq: p.seq,
    title: p.title,
    description: p.description,
    mentionedName: p.mentionedName,
    mentionedEmpId: p.mentionedEmpId,
    departmentHint: p.departmentHint,
    duePhrase: p.duePhrase,
    dueAt: iso(p.dueAt),
    priority: p.priority,
    status: p.status,
    matchKind: p.matchKind,
    candidates: v.candidates.map((c) => ({
      ...personDto(c.employee),
      exactName: c.exactName,
      departmentMatch: c.departmentMatch,
      previousChoices: c.alias?.count ?? 0,
      lastChosenAt: iso(c.alias?.lastConfirmedAt),
    })),
    assignee: v.assignee ? personDto(v.assignee) : null,
    taskId: p.taskId,
    rejectReason: p.rejectReason,
    reviewedBy: v.reviewer ? personDto(v.reviewer) : null,
    reviewedAt: iso(p.reviewedAt),
  };
}

export function intakeDto(v: IntakeView): IntakeDto {
  const i = v.intake;
  return {
    id: i.id,
    source: i.source,
    status: i.status,
    from: personDto(v.from),
    rawText: i.rawText,
    transcript: i.transcript,
    summary: i.summary,
    hasAudio: !!i.telegramFileId,
    audioDurationSec: i.audioDurationSec,
    error: i.error,
    createdAt: i.createdAt.toISOString(),
    processedAt: iso(i.processedAt),
    proposals: v.proposals.map(proposalDto),
  };
}
