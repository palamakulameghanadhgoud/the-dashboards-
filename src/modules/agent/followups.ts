import type { Employee } from '@prisma/client';
import { DateTime } from 'luxon';
import type { LlmClient } from '../../ai/llm.js';
import { IST_ZONE } from '../../config/timezone.js';
import type { Db } from '../../db/prisma.js';
import type { KeyValueStore } from '../../db/redis.js';
import { escapeHtml } from '../../utils/format.js';
import type { Logger } from '../../utils/logger.js';
import type { CallService } from '../calls/service.js';
import { taskSpokenLine } from '../calls/service.js';
import type { EmployeeService } from '../employees/service.js';
import type { NotificationService } from '../notifications/service.js';
import { taskNudgeMessage } from '../notifications/templates.js';
import { NotificationType } from '../notifications/types.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_NUDGES_PER_RUN = 200;

export interface FollowupAgentDeps {
  db: Db;
  kv: KeyValueStore;
  employees: EmployeeService;
  notifications: NotificationService;
  calls: CallService;
  llm: LlmClient;
  llmConfigured: boolean;
  enabled: boolean;
  callAfterDays: number;
  logger: Logger;
  clock?: () => Date;
}

export interface FollowupRunSummary {
  skipped?: 'disabled' | 'sunday' | 'holiday';
  nudged: number;
  notOnTelegram: number;
  called: number;
}

/**
 * Background agent: twice a day it chases overdue and unacknowledged tasks on Telegram,
 * optionally phones people whose work is badly overdue, and tells the PA what it did.
 */
export function createFollowupAgent(deps: FollowupAgentDeps) {
  const { db, kv, employees, notifications, calls, llm, logger } = deps;
  const clock = deps.clock ?? (() => new Date());

  async function aiNote(lines: string[]): Promise<string | null> {
    if (!deps.llmConfigured || lines.length === 0) return null;
    try {
      const out = (await llm.completeJson({
        system:
          "You write one or two short sentences for the PA of a college Principal's office: which departments or people need attention most, based on the overdue list. Plain, factual, no greetings.",
        user: lines.slice(0, 60).join('\n'),
        schema: { type: 'object', additionalProperties: false, required: ['note'], properties: { note: { type: 'string' } } },
        maxTokens: 400,
      })) as { note?: unknown };
      return typeof out.note === 'string' && out.note.trim() ? out.note.trim().slice(0, 500) : null;
    } catch (err) {
      logger.warn({ err }, 'follow-up agent note failed');
      return null;
    }
  }

  return {
    async run(): Promise<FollowupRunSummary> {
      const summary: FollowupRunSummary = { nudged: 0, notOnTelegram: 0, called: 0 };
      if (!deps.enabled) return { ...summary, skipped: 'disabled' };
      const now = clock();
      const local = DateTime.fromJSDate(now, { zone: IST_ZONE });
      if (local.weekday === 7) return { ...summary, skipped: 'sunday' };
      const day = local.toISODate()!;
      if (await db.holiday.findUnique({ where: { date: new Date(`${day}T00:00:00Z`) } })) return { ...summary, skipped: 'holiday' };

      const [pas, principal] = await Promise.all([employees.listActiveByRole('pa'), employees.getPrincipal()]);
      const office: Employee | undefined = pas[0] ?? principal ?? undefined;
      if (!office) return summary;

      const due = await db.task.findMany({
        where: {
          status: { in: ['open', 'ack', 'in_progress'] },
          OR: [{ dueAt: { lt: now } }, { status: 'open', createdAt: { lt: new Date(now.getTime() - DAY_MS) } }],
        },
        include: { assignee: true },
        orderBy: { dueAt: { sort: 'asc', nulls: 'last' } },
        take: MAX_NUDGES_PER_RUN,
      });

      const report: string[] = [];
      const toCall = new Map<string, { employee: Employee; taskId: number; title: string }>();
      for (const t of due) {
        if (!t.assignee.active) continue;
        if (!(await kv.setIfAbsent(`agent:nudged:${t.id}:${day}`, '1', DAY_MS / 1000))) continue;
        const overdueDays = t.dueAt ? Math.floor((now.getTime() - t.dueAt.getTime()) / DAY_MS) : 0;
        const note = t.dueAt && t.dueAt < now ? 'This task is past its deadline. Please update the status or ask for more time.' : 'Please acknowledge this task.';
        const r = await notifications.sendToEmployee(t.assignee, NotificationType.AgentFollowup, taskNudgeMessage(t, office, note, now), { taskId: t.id, auto: true });
        if (r.delivered) summary.nudged++;
        else summary.notOnTelegram++;
        report.push(`#${t.id} ${t.title} | ${t.assignee.name} (${t.assignee.department ?? '-'}) | ${t.dueAt ? `${overdueDays} day(s) overdue` : 'not acknowledged'}`);
        if (deps.callAfterDays > 0 && overdueDays >= deps.callAfterDays && calls.live && !toCall.has(t.assigneeEmpId)) {
          toCall.set(t.assigneeEmpId, { employee: t.assignee, taskId: t.id, title: t.title });
        }
      }

      for (const c of toCall.values()) {
        try {
          await calls.place(office, { empIds: [c.employee.empId], spokenLine: taskSpokenLine(c.title), taskId: c.taskId, alsoTelegram: false });
          summary.called++;
        } catch (err) {
          logger.warn({ err, empId: c.employee.empId }, 'follow-up agent call failed');
        }
      }

      if (report.length > 0) {
        const note = await aiNote(report);
        const text = [
          '🤖 <b>AI follow-up done</b>',
          `Reminded ${summary.nudged} on Telegram${summary.notOnTelegram ? `; ${summary.notOnTelegram} could not be reached (not on Telegram)` : ''}${summary.called ? `; phoned ${summary.called}` : ''}.`,
          note ? `\n${escapeHtml(note)}` : null,
        ]
          .filter((l): l is string => l !== null)
          .join('\n');
        for (const pa of pas) await notifications.sendToEmployee(pa, NotificationType.AgentSummary, { text }, { ...summary });
      }
      await db.auditLog.create({ data: { actorEmpId: null, action: 'agent.followups', entity: 'agent', entityId: day, after: { ...summary }, channel: 'system' } });
      return summary;
    },
  };
}

export type FollowupAgent = ReturnType<typeof createFollowupAgent>;
