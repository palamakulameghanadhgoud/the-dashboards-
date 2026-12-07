import type { Channel, Employee, Priority, Task, TaskStatus } from '@prisma/client';
import type { AssigneeRef } from '../employees/types.js';
import type { DeliveryResult } from '../notifications/types.js';

export type { Task };

export const TASK_ACTIONS = ['ack', 'help', 'done'] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];

export const ACTION_TARGET: Record<TaskAction, TaskStatus> = {
  ack: 'ack',
  help: 'blocked',
  done: 'done',
};

export const CLOSED_STATUSES: readonly TaskStatus[] = ['done', 'cancelled'];
export const OPEN_STATUSES: TaskStatus[] = ['open', 'ack', 'in_progress', 'blocked'];

export interface ParsedAssignment {
  assignee: AssigneeRef;
  title: string;
  description: string | null;
  dueAt: Date | null;
  priority: Priority;
}

export interface AssignDraft {
  id: string;
  actorEmpId: string;
  assigneeEmpId: string | null;
  candidateEmpIds: string[];
  title: string;
  description: string | null;
  dueAt: string | null;
  priority: Priority;
  sourceText: string;
  channel: Channel;
}

export type PrepareResult =
  | { kind: 'confirm'; draft: AssignDraft; assignee: Employee }
  | { kind: 'pick'; draft: AssignDraft; candidates: Employee[] }
  | { kind: 'assignee_not_found'; query: string };

export type ConfirmResult =
  | { kind: 'created'; task: Task; assignee: Employee; delivery: DeliveryResult }
  | { kind: 'already_created'; taskId: number }
  | { kind: 'in_progress' }
  | { kind: 'expired' };

export type StatusChangeResult =
  | { kind: 'changed'; task: Task; previous: TaskStatus }
  | { kind: 'unchanged'; task: Task; reason: 'same_status' | 'closed' | 'invalid_transition' };

export type TaskWithAssignee = Task & { assignee: Employee };

export interface PendingGroup {
  assignee: Employee;
  tasks: Task[];
}
