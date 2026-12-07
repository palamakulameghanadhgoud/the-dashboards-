import { describe, expect, it } from 'vitest';
import {
  assertCan,
  assertCanUpdateTask,
  can,
  canUpdateTask,
  canViewTask,
  Permission,
  PA_ONLY_PERMISSIONS,
  type Actor,
} from '../src/auth/rbac.js';
import { ForbiddenError } from '../src/utils/errors.js';

const principal: Actor = { empId: '1001', role: 'principal', active: true };
const pa: Actor = { empId: '1002', role: 'pa', active: true };
const employee: Actor = { empId: '2041', role: 'employee', active: true };
const inactivePrincipal: Actor = { ...principal, active: false };

describe('rbac matrix', () => {
  it('grants the principal every permission except the PA-only workflow ones', () => {
    for (const p of Object.values(Permission)) {
      expect(can(principal, p)).toBe(!PA_ONLY_PERMISSIONS.has(p));
    }
    expect(can(principal, Permission.IntakeReview)).toBe(false);
    expect(can(principal, Permission.TaskManage)).toBe(false);
    expect(can(principal, Permission.DashboardView)).toBe(true);
    expect(can(principal, Permission.IntakeSubmit)).toBe(true);
  });

  it.each([
    [Permission.TaskAssign, true],
    [Permission.TaskViewAll, true],
    [Permission.MeetingSchedule, true],
    [Permission.MeetingRecord, true],
    [Permission.MomEdit, true],
    [Permission.OverdueChase, true],
    [Permission.MomApprove, false],
    [Permission.ExtensionDecide, true],
    [Permission.StaffManage, true],
    [Permission.TaskReassign, false],
    [Permission.MeetingMarkConfidential, false],
    [Permission.TaskUpdateAny, false],
    [Permission.IntakeReview, true],
    [Permission.TaskManage, true],
    [Permission.UpdatePost, true],
    [Permission.DashboardView, true],
  ])('pa %s -> %s', (perm, expected) => {
    expect(can(pa, perm)).toBe(expected);
  });

  it.each([
    [Permission.TaskViewOwn, true],
    [Permission.TaskUpdateOwn, true],
    [Permission.ExtensionRequest, true],
    [Permission.MomViewAttended, true],
    [Permission.FollowupUpdateOwn, true],
    [Permission.TaskAssign, false],
    [Permission.TaskViewAll, false],
    [Permission.MomViewAll, false],
    [Permission.MeetingSchedule, false],
    [Permission.DashboardView, false],
    [Permission.IntakeReview, false],
  ])('employee %s -> %s', (perm, expected) => {
    expect(can(employee, perm)).toBe(expected);
  });

  it('denies inactive and anonymous actors', () => {
    expect(can(inactivePrincipal, Permission.TaskViewOwn)).toBe(false);
    expect(can(null, Permission.TaskViewOwn)).toBe(false);
    expect(can(undefined, Permission.TaskViewOwn)).toBe(false);
  });

  it('assertCan throws ForbiddenError', () => {
    expect(() => assertCan(employee, Permission.TaskAssign)).toThrow(ForbiddenError);
    expect(() => assertCan(null, Permission.TaskViewOwn)).toThrow(ForbiddenError);
    expect(() => assertCan(pa, Permission.TaskAssign)).not.toThrow();
  });
});

describe('task-level guards', () => {
  const task = { id: 7, assigneeEmpId: '2041', assignedBy: '1001', createdBy: '1002' };

  it('lets only the assignee or principal update a task', () => {
    expect(canUpdateTask(employee, task)).toBe(true);
    expect(canUpdateTask(principal, task)).toBe(true);
    expect(canUpdateTask(pa, task)).toBe(false);
    expect(canUpdateTask({ ...employee, empId: '2042' }, task)).toBe(false);
    expect(canUpdateTask({ ...employee, active: false }, task)).toBe(false);
    expect(() => assertCanUpdateTask({ ...employee, empId: '2042' }, task)).toThrow(ForbiddenError);
  });

  it('lets employees view only tasks they are involved in', () => {
    expect(canViewTask(employee, task)).toBe(true);
    expect(canViewTask({ ...employee, empId: '2042' }, task)).toBe(false);
    expect(canViewTask(pa, task)).toBe(true);
    expect(canViewTask(principal, task)).toBe(true);
  });
});
