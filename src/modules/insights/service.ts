import { DateTime } from 'luxon';
import { assertCan, Permission, type Actor } from '../../auth/rbac.js';
import { IST_ZONE } from '../../config/timezone.js';
import type {
  AssigneeStatDto,
  CalendarDayDto,
  DepartmentStatDto,
  DirectoryPersonDto,
  OverviewDto,
  ReportDto,
  SummaryDto,
  TaskDto,
  TaskFilterDto,
  TaskHistoryDto,
} from '../../dashboard/contract.js';
import { activityDto, personDto, taskDto, updateDto } from '../../dashboard/mappers.js';
import type { Db } from '../../db/prisma.js';
import { NotFoundError, ValidationError } from '../../utils/errors.js';
import { compactName, type EmployeeService } from '../employees/service.js';
import type { UpdatesService } from '../updates/service.js';
import { OPEN_STATUSES } from '../tasks/types.js';
import type { CountRow, InsightsRepository, TaskQuery } from './repository.js';

export interface InsightsServiceDeps {
  db: Db;
  repo: InsightsRepository;
  employees: EmployeeService;
  updates: UpdatesService;
  clock?: () => Date;
}

export type InsightsService = ReturnType<typeof createInsightsService>;

export interface TaskListFilter {
  status: TaskFilterDto;
  priority?: TaskQuery['priority'];
  department?: string;
  assigneeEmpId?: string;
  search?: string;
}

function departmentStat(r: CountRow): DepartmentStatDto {
  const denominator = r.open + r.done;
  return {
    department: r.key,
    total: r.total,
    open: r.open,
    done: r.done,
    overdue: r.overdue,
    completionRate: denominator === 0 ? 0 : Math.round((r.done / denominator) * 100),
  };
}

export function createInsightsService({ db, repo, employees, updates, clock = () => new Date() }: InsightsServiceDeps) {
  async function summary(now: Date): Promise<SummaryDto> {
    const local = DateTime.fromJSDate(now, { zone: IST_ZONE });
    const dayStart = local.startOf('day').toJSDate();
    const dayEnd = local.endOf('day').toJSDate();
    const weekStart = local.startOf('week').toJSDate();
    const [byStatus, overdue, dueToday, highPriorityOpen, completedThisWeek, proposals, intake, momDrafts, momAwaiting, pendingExtensions] = await Promise.all([
      repo.statusCounts(db),
      repo.countTasks(db, { status: { in: OPEN_STATUSES }, dueAt: { lt: now } }),
      repo.countTasks(db, { status: { in: OPEN_STATUSES }, dueAt: { gte: dayStart, lte: dayEnd } }),
      repo.countTasks(db, { status: { in: OPEN_STATUSES }, priority: { in: ['high', 'critical'] } }),
      repo.countTasks(db, { status: 'done', completedAt: { gte: weekStart } }),
      repo.proposalCounts(db),
      repo.intakeCounts(db),
      db.meeting.count({ where: { status: 'draft', approvalRequestedAt: null } }),
      db.meeting.count({ where: { status: 'draft', approvalRequestedAt: { not: null } } }),
      db.extensionRequest.count({ where: { status: 'pending' } }),
    ]);
    const n = (s: Parameters<typeof byStatus.get>[0]) => byStatus.get(s) ?? 0;
    return {
      open: OPEN_STATUSES.reduce((sum, s) => sum + n(s), 0),
      inProgress: n('ack') + n('in_progress'),
      blocked: n('blocked'),
      overdue,
      dueToday,
      highPriorityOpen,
      completedThisWeek,
      completedTotal: n('done'),
      total: [...byStatus.values()].reduce((a, b) => a + b, 0) - n('cancelled'),
      awaitingReview: [...proposals.values()].reduce((a, b) => a + b, 0),
      ambiguous: proposals.get('multiple') ?? 0,
      noMatch: proposals.get('none') ?? 0,
      intakeFailed: intake.get('failed') ?? 0,
      intakeProcessing: (intake.get('received') ?? 0) + (intake.get('processing') ?? 0),
      momDrafts,
      momAwaitingApproval: momAwaiting,
      pendingExtensions,
    };
  }

  return {
    async overview(actor: Actor): Promise<OverviewDto> {
      assertCan(actor, Permission.DashboardView);
      const now = clock();
      const [s, departments, upcoming, attention, recentUpdates, activity] = await Promise.all([
        summary(now),
        repo.byDepartment(db, now),
        repo.upcoming(db, now, 8),
        repo.attention(db, now, 10),
        updates.recent(actor, 6),
        repo.recentActivity(db, 15),
      ]);
      return {
        summary: s,
        departments: departments.map(departmentStat),
        upcoming: upcoming.map((t) => taskDto(t, now)),
        attention: attention.map((t) => taskDto(t, now)),
        updates: recentUpdates.map(updateDto),
        activity: activity.map(activityDto),
      };
    },

    async listTasks(actor: Actor, filter: TaskListFilter): Promise<TaskDto[]> {
      assertCan(actor, Permission.TaskViewAll);
      const now = clock();
      const statuses: TaskQuery['statuses'] =
        filter.status === 'all'
          ? undefined
          : filter.status === 'open' || filter.status === 'overdue'
            ? OPEN_STATUSES
            : [filter.status];
      const rows = await repo.listTasks(db, {
        statuses,
        overdueBefore: filter.status === 'overdue' ? now : undefined,
        priority: filter.priority,
        department: filter.department,
        assigneeEmpId: filter.assigneeEmpId,
        search: filter.search,
        limit: 300,
      });
      return rows.map((t) => taskDto(t, now));
    },

    async taskDetail(actor: Actor, taskId: number): Promise<TaskHistoryDto> {
      assertCan(actor, Permission.TaskViewAll);
      const now = clock();
      const task = await repo.findTask(db, taskId);
      if (!task) throw new NotFoundError('task', taskId);
      const [history, proposal] = await Promise.all([repo.taskHistory(db, taskId), repo.proposalForTask(db, taskId)]);
      const origin = proposal ? await repo.proposalHistory(db, proposal.id, proposal.intakeId) : [];
      const merged = [...origin, ...history].sort((a, b) => a.id - b.id);
      return {
        task: taskDto(task, now),
        history: merged.map(activityDto),
        source: proposal
          ? {
              intakeId: proposal.intakeId,
              proposalId: proposal.id,
              mentionedName: proposal.mentionedName,
              transcript: proposal.intake.transcript ?? proposal.intake.rawText,
            }
          : null,
      };
    },

    async calendar(actor: Actor, month: string): Promise<CalendarDayDto[]> {
      assertCan(actor, Permission.DashboardView);
      const start = DateTime.fromISO(`${month}-01`, { zone: IST_ZONE });
      if (!/^\d{4}-\d{2}$/.test(month) || !start.isValid) {
        throw new ValidationError('bad month', 'Month must look like 2026-12.');
      }
      const now = clock();
      const rows = await repo.dueBetween(db, start.toJSDate(), start.plus({ months: 1 }).toJSDate());
      const days = new Map<string, CalendarDayDto>();
      for (const r of rows) {
        if (!r.dueAt) continue;
        const key = DateTime.fromJSDate(r.dueAt, { zone: IST_ZONE }).toISODate()!;
        const day = days.get(key) ?? { date: key, due: 0, overdue: 0, done: 0 };
        if (r.status === 'done') day.done += 1;
        else if (r.dueAt.getTime() < now.getTime()) day.overdue += 1;
        else day.due += 1;
        days.set(key, day);
      }
      return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
    },

    async report(actor: Actor): Promise<ReportDto> {
      assertCan(actor, Permission.ReportView);
      const now = clock();
      const [s, departments, assignees] = await Promise.all([
        summary(now),
        repo.byDepartment(db, now),
        repo.byAssignee(db, now),
      ]);
      const people = new Map((await employees.getByIds(assignees.map((a) => a.key))).map((e) => [e.empId, e]));
      const stats: AssigneeStatDto[] = [];
      for (const a of assignees) {
        const e = people.get(a.key);
        if (!e) continue;
        stats.push({
          assignee: personDto(e),
          total: a.total,
          open: a.open,
          done: a.done,
          overdue: a.overdue,
          onTimeRate: a.doneWithDue === 0 ? null : Math.round((a.onTime / a.doneWithDue) * 100),
        });
      }
      return { summary: s, departments: departments.map(departmentStat), assignees: stats };
    },

    async exportTasks(actor: Actor): Promise<TaskDto[]> {
      assertCan(actor, Permission.ReportView);
      const now = clock();
      return (await repo.listTasks(db, { limit: 5000 })).map((t) => taskDto(t, now));
    },

    async directory(actor: Actor, query: string): Promise<DirectoryPersonDto[]> {
      assertCan(actor, Permission.DashboardView);
      const [people, all, openCounts] = await Promise.all([
        employees.searchDirectory(query, 200),
        employees.listActive(),
        repo.openCountsByAssignee(db),
      ]);
      const sameName = new Map<string, number>();
      for (const e of all) sameName.set(compactName(e.name), (sameName.get(compactName(e.name)) ?? 0) + 1);
      return people.map((e) => ({
        ...personDto(e),
        openTasks: openCounts.get(e.empId) ?? 0,
        sameNameCount: (sameName.get(compactName(e.name)) ?? 1) - 1,
      }));
    },

    async person(actor: Actor, empId: string) {
      assertCan(actor, Permission.DashboardView);
      return employees.getById(empId);
    },

    async departments(actor: Actor): Promise<string[]> {
      assertCan(actor, Permission.DashboardView);
      return repo.departments(db);
    },
  };
}
