import type { Employee, Task, TaskStatus } from '@prisma/client';
import { callbackData } from '../../utils/callback-data.js';
import { formatIst } from '../../utils/dates.js';
import { escapeHtml } from '../../utils/format.js';
import type { OutboundButton, OutboundMessage } from './types.js';

export const STATUS_LABEL: Record<TaskStatus, string> = {
  open: 'Open',
  ack: 'Acknowledged',
  in_progress: 'In progress',
  blocked: 'Needs help',
  done: 'Done',
  cancelled: 'Cancelled',
};

const PRIORITY_BADGE = { low: 'Low', medium: 'Medium', high: 'High', critical: '🔴 Critical' } as const;

export function dueLabel(dueAt: Date | null): string {
  return dueAt ? formatIst(dueAt) : 'No deadline';
}

export function taskActionButtons(task: Pick<Task, 'id' | 'status'>): OutboundButton[][] {
  if (task.status === 'done' || task.status === 'cancelled') return [];
  const row: OutboundButton[] = [];
  if (task.status === 'open') row.push({ text: '👍 Acknowledge', data: callbackData.task('ack', task.id) });
  if (task.status !== 'blocked') row.push({ text: '🆘 Need help', data: callbackData.task('help', task.id) });
  row.push({ text: '✅ Done', data: callbackData.task('done', task.id) });
  return [row, [{ text: '🗓️ Need more time', data: callbackData.extRequest(task.id) }]];
}

export interface TaskContext {
  meeting?: { title: string; series: string; at: string };
  sharedWith?: string[];
}

export function taskAssignedMessage(task: Task, assigner: Employee, issuer: Employee, context: TaskContext = {}): OutboundMessage {
  const from =
    issuer.empId === assigner.empId
      ? escapeHtml(assigner.name)
      : `${escapeHtml(assigner.name)} (via ${escapeHtml(issuer.name)})`;
  const lines = [
    context.meeting ? `📌 <b>New task #${task.id} from a meeting</b>` : `📌 <b>New task #${task.id}</b>`,
    `<b>${escapeHtml(task.title)}</b>`,
    task.description && !context.meeting ? escapeHtml(task.description) : null,
    context.meeting
      ? [
          '',
          `🗓️ Meeting: <b>${escapeHtml(context.meeting.title)}</b>`,
          context.meeting.series !== context.meeting.title ? `Series: ${escapeHtml(context.meeting.series)}` : null,
          `Held on: ${escapeHtml(context.meeting.at)}`,
        ]
          .filter((l) => l !== null)
          .join('\n')
      : null,
    context.sharedWith?.length ? `👥 Together with: ${context.sharedWith.map(escapeHtml).join(', ')}` : null,
    '',
    `From: ${from}`,
    `Due: ${dueLabel(task.dueAt)}`,
    `Priority: ${PRIORITY_BADGE[task.priority]}`,
  ].filter((l): l is string => l !== null);
  return { text: lines.join('\n'), buttons: taskActionButtons(task) };
}

export function taskStatusChangedMessage(
  task: Task,
  assignee: Employee,
  status: TaskStatus,
  note: string | null,
): OutboundMessage {
  const icon = status === 'done' ? '✅' : status === 'blocked' ? '🆘' : '👍';
  const lines = [
    `${icon} <b>Task #${task.id}: ${STATUS_LABEL[status]}</b>`,
    escapeHtml(task.title),
    `By: ${escapeHtml(assignee.name)} (${escapeHtml(assignee.empId)})`,
    note ? `Note: ${escapeHtml(note)}` : null,
  ].filter((l): l is string => l !== null);
  return { text: lines.join('\n') };
}

const MAX_LISTED_ITEMS = 10;

export function intakeAckMessage(items: { title: string; mentionedName: string | null }[]): OutboundMessage {
  if (items.length === 0) {
    return {
      text: "📝 I couldn't find a clear task in that message. It has still gone to the PA, who will follow up.",
    };
  }
  const lines = [
    `✅ <b>Noted ${items.length} action item${items.length === 1 ? '' : 's'}</b> for the PA to verify and assign:`,
    ...items
      .slice(0, MAX_LISTED_ITEMS)
      .map(
        (it, i) =>
          `${i + 1}. ${escapeHtml(it.title)}${it.mentionedName ? ` → <i>${escapeHtml(it.mentionedName)}</i>` : ''}`,
      ),
  ];
  if (items.length > MAX_LISTED_ITEMS) lines.push(`…and ${items.length - MAX_LISTED_ITEMS} more`);
  return { text: lines.join('\n') };
}

export function intakeForReviewMessage(
  from: Employee,
  source: 'voice' | 'text',
  counts: { total: number; multiple: number; none: number },
  reviewUrl: string,
): OutboundMessage {
  const needsPick =
    counts.multiple > 0
      ? `\n🔎 ${counts.multiple} need${counts.multiple === 1 ? 's' : ''} you to pick the right person (same name).`
      : '';
  const noMatch = counts.none > 0 ? `\n❓ ${counts.none} without a matching person.` : '';
  return {
    text: [
      `📥 <b>New ${source === 'voice' ? 'voice note' : 'message'} from ${escapeHtml(from.name)}</b>`,
      `${counts.total} action item${counts.total === 1 ? '' : 's'} awaiting your verification.${needsPick}${noMatch}`,
      '',
      `Review: ${escapeHtml(reviewUrl)}`,
    ].join('\n'),
  };
}

export function intakeFailedMessage(from: Employee, reason: string, reviewUrl: string): OutboundMessage {
  return {
    text: [
      `⚠️ <b>Couldn't process a message from ${escapeHtml(from.name)}</b>`,
      escapeHtml(reason),
      '',
      `Open it in the dashboard to listen, retry or add tasks by hand: ${escapeHtml(reviewUrl)}`,
    ].join('\n'),
  };
}

export function taskUpdatedMessage(task: Task, changes: string[]): OutboundMessage {
  return {
    text: [`🗓️ <b>Task #${task.id} updated</b>`, escapeHtml(task.title), ...changes.map(escapeHtml)].join('\n'),
    buttons: taskActionButtons(task),
  };
}

export function taskReassignedAwayMessage(task: Task): OutboundMessage {
  return {
    text: `↪️ <b>Task #${task.id}</b> (${escapeHtml(task.title)}) has been reassigned by the Principal's office. No further action is needed from you.`,
  };
}

export function taskCancelledMessage(task: Task, reason: string | null): OutboundMessage {
  return {
    text: [
      `🚫 <b>Task #${task.id} cancelled</b>`,
      escapeHtml(task.title),
      reason ? `Reason: ${escapeHtml(reason)}` : null,
    ]
      .filter((l): l is string => l !== null)
      .join('\n'),
  };
}

export function taskNudgeMessage(task: Task, from: Employee, note: string | null, now: Date): OutboundMessage {
  const overdue = task.dueAt && task.dueAt.getTime() < now.getTime();
  return {
    text: [
      `⏰ <b>Reminder: task #${task.id}</b>${overdue ? ' (overdue)' : ''}`,
      `<b>${escapeHtml(task.title)}</b>`,
      `Due: ${dueLabel(task.dueAt)} · Status: ${STATUS_LABEL[task.status]}`,
      note ? `Note from ${escapeHtml(from.name)}: ${escapeHtml(note)}` : `From: ${escapeHtml(from.name)}`,
    ].join('\n'),
    buttons: taskActionButtons(task),
  };
}

export function officeUpdateMessage(author: Employee, body: string, url: string): OutboundMessage {
  return {
    text: `📣 <b>Update from ${escapeHtml(author.name)}</b>\n${escapeHtml(body)}\n\n${escapeHtml(url)}`,
  };
}
