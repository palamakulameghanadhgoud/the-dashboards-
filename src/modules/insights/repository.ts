import { Prisma, type AuditLog, type Employee, type Task, type TaskStatus } from '@prisma/client';
import type { Db } from '../../db/prisma.js';
import { OPEN_STATUSES } from '../tasks/types.js';

export type TaskRow = Task & { assignee: Employee; assigner: Employee; creator: Employee };
export type AuditRow = AuditLog & { actor: Employee | null };

export interface TaskQuery {
  statuses?: TaskStatus[];
  overdueBefore?: Date;
  priority?: Task['priority'];
  department?: string;
  assigneeEmpId?: string;
  search?: string;
  limit: number;
}

export interface CountRow {
  key: string;
  total: number;
  open: number;
  done: number;
  overdue: number;
  onTime: number;
  doneWithDue: number;
}

const taskInclude = { assignee: true, assigner: true, creator: true } satisfies Prisma.TaskInclude;
const openSql = Prisma.sql`('open','ack','in_progress','blocked')`;

function toCounts(rows: Record<string, unknown>[]): CountRow[] {
  return rows.map((r) => ({
    key: String(r.key),
    total: Number(r.total),
    open: Number(r.open),
    done: Number(r.done),
    overdue: Number(r.overdue),
    onTime: Number(r.on_time),
    doneWithDue: Number(r.done_with_due),
  }));
}

export const insightsRepository = {
  async statusCounts(db: Db): Promise<Map<TaskStatus, number>> {
    const rows = await db.task.groupBy({ by: ['status'], _count: { _all: true } });
    return new Map(rows.map((r) => [r.status, r._count._all]));
  },

  countTasks: (db: Db, where: Prisma.TaskWhereInput) => db.task.count({ where }),

  async proposalCounts(db: Db): Promise<Map<string, number>> {
    const rows = await db.taskProposal.groupBy({
      by: ['matchKind'],
      where: { status: 'pending' },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.matchKind, r._count._all]));
  },

  async intakeCounts(db: Db): Promise<Map<string, number>> {
    const rows = await db.intakeMessage.groupBy({ by: ['status'], _count: { _all: true } });
    return new Map(rows.map((r) => [r.status, r._count._all]));
  },

  async byDepartment(db: Db, now: Date): Promise<CountRow[]> {
    const rows = await db.$queryRaw<Record<string, unknown>[]>`
      SELECT COALESCE(NULLIF(e.department, ''), 'Unassigned') AS key,
             count(*) AS total,
             count(*) FILTER (WHERE t.status IN ${openSql}) AS open,
             count(*) FILTER (WHERE t.status = 'done') AS done,
             count(*) FILTER (WHERE t.status IN ${openSql} AND t.due_at < ${now}) AS overdue,
             count(*) FILTER (WHERE t.status = 'done' AND t.due_at IS NOT NULL AND t.completed_at <= t.due_at) AS on_time,
             count(*) FILTER (WHERE t.status = 'done' AND t.due_at IS NOT NULL) AS done_with_due
      FROM tasks t JOIN employees e ON e.emp_id = t.assignee_emp_id
      WHERE t.status <> 'cancelled'
      GROUP BY 1 ORDER BY 1`;
    return toCounts(rows);
  },

  async byAssignee(db: Db, now: Date): Promise<CountRow[]> {
    const rows = await db.$queryRaw<Record<string, unknown>[]>`
      SELECT t.assignee_emp_id AS key,
             count(*) AS total,
             count(*) FILTER (WHERE t.status IN ${openSql}) AS open,
             count(*) FILTER (WHERE t.status = 'done') AS done,
             count(*) FILTER (WHERE t.status IN ${openSql} AND t.due_at < ${now}) AS overdue,
             count(*) FILTER (WHERE t.status = 'done' AND t.due_at IS NOT NULL AND t.completed_at <= t.due_at) AS on_time,
             count(*) FILTER (WHERE t.status = 'done' AND t.due_at IS NOT NULL) AS done_with_due
      FROM tasks t
      WHERE t.status <> 'cancelled'
      GROUP BY 1 ORDER BY overdue DESC, open DESC`;
    return toCounts(rows);
  },

  async openCountsByAssignee(db: Db): Promise<Map<string, number>> {
    const rows = await db.task.groupBy({
      by: ['assigneeEmpId'],
      where: { status: { in: OPEN_STATUSES } },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.assigneeEmpId, r._count._all]));
  },

  listTasks(db: Db, q: TaskQuery): Promise<TaskRow[]> {
    const search = q.search?.trim();
    const idSearch = search && /^#?\d{1,9}$/.test(search) ? Number(search.replace('#', '')) : null;
    const where: Prisma.TaskWhereInput = {
      ...(q.statuses ? { status: { in: q.statuses } } : {}),
      ...(q.overdueBefore ? { dueAt: { lt: q.overdueBefore } } : {}),
      ...(q.priority ? { priority: q.priority } : {}),
      ...(q.assigneeEmpId ? { assigneeEmpId: q.assigneeEmpId } : {}),
      ...(q.department ? { assignee: { department: q.department } } : {}),
      ...(search
        ? {
            OR: [
              { title: { contains: search, mode: 'insensitive' } },
              { assignee: { name: { contains: search, mode: 'insensitive' } } },
              ...(idSearch !== null ? [{ id: idSearch }] : []),
            ],
          }
        : {}),
    };
    const closed = q.statuses?.every((s) => s === 'done' || s === 'cancelled');
    return db.task.findMany({
      where,
      include: taskInclude,
      orderBy: closed
        ? [{ completedAt: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }]
        : [{ dueAt: { sort: 'asc', nulls: 'last' } }, { id: 'desc' }],
      take: q.limit,
    });
  },

  findTask: (db: Db, id: number): Promise<TaskRow | null> =>
    db.task.findUnique({ where: { id }, include: taskInclude }),

  upcoming: (db: Db, now: Date, limit: number): Promise<TaskRow[]> =>
    db.task.findMany({
      where: { status: { in: OPEN_STATUSES }, dueAt: { gte: now } },
      include: taskInclude,
      orderBy: { dueAt: 'asc' },
      take: limit,
    }),

  attention: (db: Db, now: Date, limit: number): Promise<TaskRow[]> =>
    db.task.findMany({
      where: {
        status: { in: OPEN_STATUSES },
        OR: [{ status: 'blocked' }, { dueAt: { lt: now } }, { priority: { in: ['critical', 'high'] } }],
      },
      include: taskInclude,
      orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
      take: limit,
    }),

  dueBetween: (db: Db, from: Date, to: Date) =>
    db.task.findMany({
      where: { status: { not: 'cancelled' }, dueAt: { gte: from, lt: to } },
      select: { dueAt: true, status: true },
    }),

  recentActivity: (db: Db, limit: number): Promise<AuditRow[]> =>
    db.auditLog.findMany({ include: { actor: true }, orderBy: { id: 'desc' }, take: limit }),

  taskHistory: (db: Db, taskId: number): Promise<AuditRow[]> =>
    db.auditLog.findMany({
      where: { entity: 'task', entityId: String(taskId) },
      include: { actor: true },
      orderBy: { id: 'asc' },
    }),

  proposalForTask: (db: Db, taskId: number) =>
    db.taskProposal.findUnique({ where: { taskId }, include: { intake: true } }),

  proposalHistory: (db: Db, proposalId: number, intakeId: number): Promise<AuditRow[]> =>
    db.auditLog.findMany({
      where: {
        OR: [
          { entity: 'proposal', entityId: String(proposalId) },
          { entity: 'intake', entityId: String(intakeId) },
        ],
      },
      include: { actor: true },
      orderBy: { id: 'asc' },
    }),

  departments: async (db: Db): Promise<string[]> => {
    const rows = await db.employee.findMany({
      where: { active: true, department: { not: null } },
      distinct: ['department'],
      select: { department: true },
      orderBy: { department: 'asc' },
    });
    return rows.map((r) => r.department!).filter(Boolean);
  },
};

export type InsightsRepository = typeof insightsRepository;
