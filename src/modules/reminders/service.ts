import type { Employee } from '@prisma/client';
import { DateTime } from 'luxon';
import { IST_ZONE } from '../../config/timezone.js';
import type { Db } from '../../db/prisma.js';
import type { KeyValueStore } from '../../db/redis.js';
import { formatIst } from '../../utils/dates.js';
import { escapeHtml } from '../../utils/format.js';
import type { Logger } from '../../utils/logger.js';
import type { EmployeeService } from '../employees/service.js';
import type { NotificationService } from '../notifications/service.js';
import { NotificationType, type OutboundButton } from '../notifications/types.js';
import { callbackData } from '../../utils/callback-data.js';
import type { ReminderRepository, TaskWithAssignee } from './repository.js';

const SENT_TTL_SECONDS = 3 * 24 * 3600;
const LIST_LIMIT = 8;

export interface ReminderServiceDeps {
  db: Db;
  repo: ReminderRepository;
  employees: EmployeeService;
  notifications: NotificationService;
  kv: KeyValueStore;
  dashboardUrl: string;
  logger: Logger;
  clock?: () => Date;
}

export type ReminderKind = 'principal_brief' | 'pa_morning' | 'pa_evening' | 'staff_morning' | 'staff_evening';

export interface RunSummary {
  kind: ReminderKind;
  skipped?: 'holiday' | 'sunday';
  sent: number;
  notDelivered: number;
}

export type ReminderService = ReturnType<typeof createReminderService>;

const line = (t: TaskWithAssignee, withPerson: boolean) =>
  `• #${t.id} ${escapeHtml(t.title)}${withPerson ? ` — ${escapeHtml(t.assignee.name)} (${t.assignee.empId})` : ''}${t.dueAt ? ` · ${formatIst(t.dueAt)}` : ''}`;

function list(tasks: TaskWithAssignee[], withPerson: boolean): string[] {
  const out = tasks.slice(0, LIST_LIMIT).map((t) => line(t, withPerson));
  if (tasks.length > LIST_LIMIT) out.push(`…and ${tasks.length - LIST_LIMIT} more`);
  return out;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function createReminderService(deps: ReminderServiceDeps) {
  const { db, repo, employees, notifications, kv, dashboardUrl, logger } = deps;
  const clock = deps.clock ?? (() => new Date());

  function day(now: Date) {
    const local = DateTime.fromJSDate(now, { zone: IST_ZONE });
    const start = local.startOf('day');
    return {
      iso: start.toISODate()!,
      label: local.toFormat('cccc, d LLL'),
      start: start.toJSDate(),
      end: start.plus({ days: 1 }).toJSDate(),
      tomorrowEnd: start.plus({ days: 2 }).toJSDate(),
      isSunday: local.weekday === 7,
    };
  }

  async function send(
    kind: ReminderKind,
    dateIso: string,
    to: Employee,
    text: string,
    buttons: OutboundButton[][] | undefined,
    force: boolean,
    summary: RunSummary,
  ): Promise<void> {
    const key = `reminder:${kind}:${dateIso}:${to.empId}`;
    if (!force && !(await kv.setIfAbsent(key, '1', SENT_TTL_SECONDS))) return;
    const r = await notifications.sendToEmployee(to, kind.startsWith('staff') ? NotificationType.ReminderDue : NotificationType.DailyBrief, { text, buttons }, { kind, date: dateIso });
    if (r.delivered) summary.sent += 1;
    else summary.notDelivered += 1;
  }

  async function gate(kind: ReminderKind, now: Date, force: boolean): Promise<RunSummary | null> {
    if (force) return null;
    const d = day(now);
    if (d.isSunday) return { kind, skipped: 'sunday', sent: 0, notDelivered: 0 };
    if (await repo.isHoliday(db, d.iso)) return { kind, skipped: 'holiday', sent: 0, notDelivered: 0 };
    return null;
  }

  async function snapshot(now: Date) {
    const d = day(now);
    const open = await repo.openTasks(db);
    return {
      d,
      open,
      overdue: open.filter((t) => t.dueAt && t.dueAt < now),
      dueToday: open.filter((t) => t.dueAt && t.dueAt >= now && t.dueAt < d.end),
      dueTomorrow: open.filter((t) => t.dueAt && t.dueAt >= d.end && t.dueAt < d.tomorrowEnd),
      blocked: open.filter((t) => t.status === 'blocked'),
      unacked: open.filter((t) => t.status === 'open' && now.getTime() - t.createdAt.getTime() > 24 * 3600 * 1000),
    };
  }

  return {
    async principalBrief(force = false): Promise<RunSummary> {
      const now = clock();
      const gated = await gate('principal_brief', now, force);
      if (gated) return gated;
      const summary: RunSummary = { kind: 'principal_brief', sent: 0, notDelivered: 0 };
      const principal = await employees.getPrincipal();
      if (!principal) return summary;
      const s = await snapshot(now);
      const yesterday = DateTime.fromJSDate(s.d.start).minus({ days: 1 }).toJSDate();
      const [doneYesterday, meetings, todaysMeetings, extensions] = await Promise.all([
        repo.completedBetween(db, yesterday, s.d.start),
        repo.meetingCounts(db),
        repo.meetingsBetween(db, now, s.d.end),
        repo.pendingExtensions(db),
      ]);
      const text = [
        `☀️ <b>Good morning — ${s.d.label}</b>`,
        `${plural(s.open.length, 'open task')} · <b>${s.overdue.length} overdue</b> · ${s.dueToday.length} due today · ${doneYesterday.length} completed yesterday`,
        s.overdue.length ? ['', '<b>⏰ Overdue</b>', ...list(s.overdue, true)].join('\n') : null,
        s.blocked.length ? ['', '<b>🆘 Asked for help</b>', ...list(s.blocked, true)].join('\n') : null,
        s.dueToday.length ? ['', '<b>📅 Due today</b>', ...list(s.dueToday, true)].join('\n') : null,
        todaysMeetings.length
          ? ['', '<b>🗓️ Meetings today</b>', ...todaysMeetings.map((m) => `• ${DateTime.fromJSDate(m.scheduledAt, { zone: IST_ZONE }).toFormat('h:mm a')} ${escapeHtml(m.title ?? m.series.name)}`)].join('\n')
          : null,
        meetings.awaiting ? `\n📝 ${plural(meetings.awaiting, 'set')} of minutes waiting for your approval.` : null,
        extensions ? `🗓️ ${plural(extensions, 'request')} for more time waiting.` : null,
        '',
        `Dashboard: ${dashboardUrl}`,
      ]
        .filter((l) => l !== null)
        .join('\n');
      await send('principal_brief', s.d.iso, principal, text, undefined, force, summary);
      return summary;
    },

    async paMorning(force = false): Promise<RunSummary> {
      const now = clock();
      const gated = await gate('pa_morning', now, force);
      if (gated) return gated;
      const summary: RunSummary = { kind: 'pa_morning', sent: 0, notDelivered: 0 };
      const pas = await employees.listActiveByRole('pa');
      if (pas.length === 0) return summary;
      const s = await snapshot(now);
      const [proposals, extensions, meetings] = await Promise.all([
        repo.pendingProposals(db),
        repo.pendingExtensions(db),
        repo.meetingCounts(db),
      ]);
      const todo = [
        proposals ? `• ${plural(proposals, 'item')} to verify in the inbox` : null,
        extensions ? `• ${plural(extensions, 'request')} for more time` : null,
        meetings.drafts ? `• ${plural(meetings.drafts, 'minutes draft')} to review` : null,
        s.unacked.length ? `• ${plural(s.unacked.length, 'task')} not acknowledged for over a day` : null,
      ].filter((l) => l !== null);
      const text = [
        `☀️ <b>Good morning — ${s.d.label}</b>`,
        `${s.overdue.length} overdue · ${s.dueToday.length} due today · ${s.blocked.length} asked for help`,
        todo.length ? ['', '<b>Your to-do</b>', ...todo].join('\n') : null,
        s.overdue.length ? ['', '<b>⏰ Overdue — chase today</b>', ...list(s.overdue, true)].join('\n') : null,
        s.dueToday.length ? ['', '<b>📅 Due today</b>', ...list(s.dueToday, true)].join('\n') : null,
        '',
        `Follow-ups: ${dashboardUrl}/follow-ups`,
      ]
        .filter((l) => l !== null)
        .join('\n');
      for (const pa of pas) await send('pa_morning', s.d.iso, pa, text, undefined, force, summary);
      return summary;
    },

    async paEvening(force = false): Promise<RunSummary> {
      const now = clock();
      const gated = await gate('pa_evening', now, force);
      if (gated) return gated;
      const summary: RunSummary = { kind: 'pa_evening', sent: 0, notDelivered: 0 };
      const pas = await employees.listActiveByRole('pa');
      if (pas.length === 0) return summary;
      const s = await snapshot(now);
      const [doneToday, createdToday, proposals] = await Promise.all([
        repo.completedBetween(db, s.d.start, s.d.end),
        repo.createdBetween(db, s.d.start, s.d.end),
        repo.pendingProposals(db),
      ]);
      const text = [
        `🌙 <b>End of day — ${s.d.label}</b>`,
        `${createdToday} new · ${doneToday.length} completed · ${s.overdue.length} still overdue · ${s.dueTomorrow.length} due tomorrow`,
        doneToday.length ? ['', '<b>✅ Completed today</b>', ...list(doneToday, true)].join('\n') : null,
        s.overdue.length ? ['', '<b>⏰ Still overdue</b>', ...list(s.overdue, true)].join('\n') : null,
        s.dueTomorrow.length ? ['', '<b>📅 Due tomorrow</b>', ...list(s.dueTomorrow, true)].join('\n') : null,
        proposals ? `\n📥 ${plural(proposals, 'item')} still waiting to be verified.` : null,
        '',
        `Dashboard: ${dashboardUrl}`,
      ]
        .filter((l) => l !== null)
        .join('\n');
      for (const pa of pas) await send('pa_evening', s.d.iso, pa, text, undefined, force, summary);
      return summary;
    },

    async staffReminders(when: 'morning' | 'evening', force = false): Promise<RunSummary> {
      const kind: ReminderKind = when === 'morning' ? 'staff_morning' : 'staff_evening';
      const now = clock();
      const gated = await gate(kind, now, force);
      if (gated) return gated;
      const summary: RunSummary = { kind, sent: 0, notDelivered: 0 };
      const s = await snapshot(now);
      const byPerson = new Map<string, TaskWithAssignee[]>();
      for (const t of s.open) {
        if (t.assignee.role !== 'employee' || !t.assignee.active) continue;
        const relevant =
          when === 'morning'
            ? t.dueAt !== null && t.dueAt < s.d.end
            : t.dueAt !== null && t.dueAt >= s.d.end && t.dueAt < s.d.tomorrowEnd;
        if (!relevant) continue;
        byPerson.set(t.assigneeEmpId, [...(byPerson.get(t.assigneeEmpId) ?? []), t]);
      }
      const prefs = await repo.prefs(db, [...byPerson.keys()]);
      for (const [, tasks] of byPerson) {
        const person = tasks[0]!.assignee;
        const pref = prefs.get(person.empId);
        if (pref?.mutedUntil && pref.mutedUntil > now) continue;
        if (when === 'evening' && pref && !pref.eveningReminder) continue;
        const overdue = tasks.filter((t) => t.dueAt! < now);
        const today = tasks.filter((t) => t.dueAt! >= now);
        const text =
          when === 'morning'
            ? [
                `☀️ <b>Good morning, ${escapeHtml(person.name)}</b>`,
                overdue.length ? ['', '<b>⏰ Past the deadline</b>', ...list(overdue, false)].join('\n') : null,
                today.length ? ['', '<b>📅 Due today</b>', ...list(today, false)].join('\n') : null,
                '',
                'Tap a button below to update, or “Need more time” on the task message if you need an extension.',
              ]
                .filter((l) => l !== null)
                .join('\n')
            : [`🔔 <b>Reminder — due tomorrow</b>`, ...list(tasks, false), '', 'Need more time? Tap “Need more time” on the task.'].join('\n');
        const buttons = tasks.slice(0, 5).map((t) => [
          { text: `#${t.id} ✅ Done`, data: callbackData.task('done', t.id) },
          { text: `#${t.id} 🗓️ More time`, data: callbackData.extRequest(t.id) },
        ]);
        await send(kind, s.d.iso, person, text, buttons, force, summary);
      }
      logger.info(summary, 'staff reminders sent');
      return summary;
    },
  };
}
