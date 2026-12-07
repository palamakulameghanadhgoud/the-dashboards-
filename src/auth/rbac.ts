import type { Role } from '@prisma/client';
import { ForbiddenError } from '../utils/errors.js';

export const Permission = {
  TaskAssign: 'task:assign',
  TaskViewOwn: 'task:view_own',
  TaskViewAll: 'task:view_all',
  TaskUpdateOwn: 'task:update_own',
  TaskUpdateAny: 'task:update_any',
  TaskReassign: 'task:reassign',
  ExtensionRequest: 'extension:request',
  ExtensionDecide: 'extension:decide',
  MeetingSchedule: 'meeting:schedule',
  MeetingRecord: 'meeting:record',
  MeetingMarkConfidential: 'meeting:mark_confidential',
  MomEdit: 'mom:edit',
  MomApprove: 'mom:approve',
  MomViewAll: 'mom:view_all',
  MomViewAttended: 'mom:view_attended',
  FollowupUpdateOwn: 'followup:update_own',
  OverdueChase: 'overdue:chase',
  BriefDaily: 'brief:daily',
  DashboardView: 'dashboard:view',
  ReportView: 'report:view',
  IntakeSubmit: 'intake:submit',
  IntakeReview: 'intake:review',
  TaskManage: 'task:manage',
  UpdatePost: 'update:post',
  StaffManage: 'staff:manage',
  ContactStaff: 'contact:staff',
  AgentUse: 'agent:use',
} as const;

export type Permission = (typeof Permission)[keyof typeof Permission];

const employeePermissions: Permission[] = [
  Permission.TaskViewOwn,
  Permission.TaskUpdateOwn,
  Permission.ExtensionRequest,
  Permission.MomViewAttended,
  Permission.FollowupUpdateOwn,
];

export const PA_ONLY_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  Permission.IntakeReview,
  Permission.TaskManage,
  Permission.UpdatePost,
]);

const matrix: Record<Role, ReadonlySet<Permission>> = {
  principal: new Set(Object.values(Permission).filter((p) => !PA_ONLY_PERMISSIONS.has(p))),
  pa: new Set<Permission>([
    ...employeePermissions,
    ...PA_ONLY_PERMISSIONS,
    Permission.DashboardView,
    Permission.ReportView,
    Permission.IntakeSubmit,
    Permission.StaffManage,
    Permission.ContactStaff,
    Permission.AgentUse,
    Permission.ExtensionDecide,
    Permission.TaskAssign,
    Permission.TaskViewAll,
    Permission.MeetingSchedule,
    Permission.MeetingRecord,
    Permission.MomEdit,
    Permission.OverdueChase,
  ]),
  employee: new Set(employeePermissions),
};

export interface Actor {
  empId: string;
  role: Role;
  active: boolean;
}

export function can(actor: Actor | null | undefined, permission: Permission): boolean {
  if (!actor || !actor.active) return false;
  return matrix[actor.role].has(permission);
}

export function assertCan(actor: Actor | null | undefined, permission: Permission): asserts actor is Actor {
  if (!can(actor, permission)) {
    throw new ForbiddenError(`${actor?.empId ?? 'anonymous'} lacks ${permission}`);
  }
}

export function canUpdateTask(actor: Actor | null | undefined, task: { assigneeEmpId: string }): boolean {
  if (can(actor, Permission.TaskUpdateAny)) return true;
  return can(actor, Permission.TaskUpdateOwn) && actor!.empId === task.assigneeEmpId;
}

export function assertCanUpdateTask(
  actor: Actor | null | undefined,
  task: { id: number; assigneeEmpId: string },
): asserts actor is Actor {
  if (!canUpdateTask(actor, task)) {
    throw new ForbiddenError(
      `${actor?.empId ?? 'anonymous'} cannot update task ${task.id}`,
      'Only the person this task is assigned to can update it.',
    );
  }
}

export function canViewTask(
  actor: Actor | null | undefined,
  task: { assigneeEmpId: string; assignedBy: string; createdBy: string },
): boolean {
  if (can(actor, Permission.TaskViewAll)) return true;
  if (!can(actor, Permission.TaskViewOwn)) return false;
  return [task.assigneeEmpId, task.assignedBy, task.createdBy].includes(actor!.empId);
}
