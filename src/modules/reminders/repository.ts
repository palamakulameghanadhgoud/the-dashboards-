import type { Employee, Task } from '@prisma/client';
import type { Db } from '../../db/prisma.js';
import { OPEN_STATUSES } from '../tasks/types.js';

export type TaskWithAssignee = Task & { assignee: Employee };

export const reminderRepository = {
  isHoliday: async (db: Db, isoDate: string) =>
    (await db.holiday.findUnique({ where: { date: new Date(`${isoDate}T00:00:00Z`) } })) !== null,

  openTasks: (db: Db): Promise<TaskWithAssignee[]> =>
    db.task.findMany({
      where: { status: { in: OPEN_STATUSES } },
      include: { assignee: true },
      orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
    }),

  completedBetween: (db: Db, from: Date, to: Date): Promise<TaskWithAssignee[]> =>
    db.task.findMany({
      where: { status: 'done', completedAt: { gte: from, lt: to } },
      include: { assignee: true },
      orderBy: { completedAt: 'asc' },
    }),

  createdBetween: (db: Db, from: Date, to: Date) => db.task.count({ where: { createdAt: { gte: from, lt: to } } }),

  pendingProposals: (db: Db) => db.taskProposal.count({ where: { status: 'pending' } }),

  pendingExtensions: (db: Db) => db.extensionRequest.count({ where: { status: 'pending' } }),

  meetingCounts: async (db: Db) => {
    const [drafts, awaiting] = await Promise.all([
      db.meeting.count({ where: { status: 'draft', approvalRequestedAt: null } }),
      db.meeting.count({ where: { status: 'draft', approvalRequestedAt: { not: null } } }),
    ]);
    return { drafts, awaiting };
  },

  meetingsBetween: (db: Db, from: Date, to: Date) =>
    db.meeting.findMany({
      where: { scheduledAt: { gte: from, lt: to }, status: { in: ['scheduled', 'recording'] } },
      include: { series: true },
      orderBy: { scheduledAt: 'asc' },
    }),

  prefs: async (db: Db, empIds: string[]) =>
    new Map((await db.notificationPref.findMany({ where: { empId: { in: empIds } } })).map((p) => [p.empId, p])),
};

export type ReminderRepository = typeof reminderRepository;
