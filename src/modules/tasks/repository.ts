import type { Prisma, Priority, Task, TaskStatus } from '@prisma/client';
import type { Db } from '../../db/prisma.js';
import { OPEN_STATUSES, type TaskWithAssignee } from './types.js';

export interface TaskRepository {
  create(db: Db, data: Prisma.TaskUncheckedCreateInput): Promise<Task>;
  findById(db: Db, id: number): Promise<Task | null>;
  transitionStatus(db: Db, id: number, from: TaskStatus, to: TaskStatus, at: Date): Promise<Task | null>;
  addUpdate(
    db: Db,
    data: { taskId: number; empId: string; status: TaskStatus; note: string | null },
  ): Promise<void>;
  updateOpenFields(
    db: Db,
    id: number,
    data: { title?: string; description?: string | null; priority?: Priority; dueAt?: Date | null },
  ): Promise<Task | null>;
  reassign(db: Db, id: number, fromEmpId: string, toEmpId: string): Promise<Task | null>;
  listOpenForAssignee(db: Db, empId: string, limit: number): Promise<Task[]>;
  listAllOpen(db: Db, limit: number): Promise<TaskWithAssignee[]>;
}

export const taskRepository: TaskRepository = {
  create: (db, data) => db.task.create({ data }),

  findById: (db, id) => db.task.findUnique({ where: { id } }),

  async transitionStatus(db, id, from, to, at) {
    const { count } = await db.task.updateMany({
      where: { id, status: from },
      data: { status: to, completedAt: to === 'done' ? at : null },
    });
    return count === 1 ? db.task.findUnique({ where: { id } }) : null;
  },

  async updateOpenFields(db, id, data) {
    const { count } = await db.task.updateMany({ where: { id, status: { in: OPEN_STATUSES } }, data });
    return count === 1 ? db.task.findUnique({ where: { id } }) : null;
  },

  async reassign(db, id, fromEmpId, toEmpId) {
    const { count } = await db.task.updateMany({
      where: { id, assigneeEmpId: fromEmpId, status: { in: OPEN_STATUSES } },
      data: { assigneeEmpId: toEmpId, status: 'open' },
    });
    return count === 1 ? db.task.findUnique({ where: { id } }) : null;
  },

  async addUpdate(db, data) {
    await db.taskUpdate.create({ data });
  },

  listOpenForAssignee: (db, empId, limit) =>
    db.task.findMany({
      where: { assigneeEmpId: empId, status: { in: OPEN_STATUSES } },
      orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
      take: limit,
    }),

  listAllOpen: (db, limit) =>
    db.task.findMany({
      where: { status: { in: OPEN_STATUSES } },
      include: { assignee: true },
      orderBy: [{ assignee: { name: 'asc' } }, { dueAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
      take: limit,
    }),
};
