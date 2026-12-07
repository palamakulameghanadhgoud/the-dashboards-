import type { Employee, Role, Task } from '@prisma/client';
import { dueLabel, STATUS_LABEL } from '../../modules/notifications/templates.js';
import type { AssignDraft, PendingGroup } from '../../modules/tasks/types.js';
import { escapeHtml } from '../../utils/format.js';

const TELEGRAM_TEXT_LIMIT = 4000;

const ROLE_LABEL: Record<Role, string> = { principal: 'Principal', pa: 'PA', employee: 'Employee' };

export function helpText(actor: Employee | null): string {
  if (!actor) {
    return [
      '<b>Campus Assistant</b>',
      'Your Telegram account is not linked yet.',
      'Send /start and follow the steps to link it with your employee ID.',
    ].join('\n');
  }
  const lines = [
    `<b>Campus Assistant</b> · ${escapeHtml(actor.name)} (${ROLE_LABEL[actor.role]})`,
    '',
    '/mytasks – your open tasks with action buttons',
    '/help – this message',
  ];
  if (actor.role === 'principal') {
    lines.push(
      '🎙️ Send a <b>voice note</b> or type your instructions. I transcribe them, split them into tasks and the PA verifies who each one is for before assigning.',
      '/assign &lt;instruction&gt; – assign one task yourself, directly',
      '/pending – all open tasks grouped by person',
      '/ai &lt;what to do&gt; – the AI calls, messages, assigns or reminds people (you confirm first)',
      '/dashboard – sign-in link for the web dashboard',
    );
  }
  if (actor.role === 'pa') {
    lines.push(
      'Assign a task by just typing it, e.g. <i>Give Dr Ravi Kumar the NAAC report due Friday</i> (or use /assign &lt;instruction&gt;)',
      'Voice notes you send are added to the review inbox.',
      '/ai &lt;what to do&gt; – e.g. <i>/ai call all HoDs about the 3 pm meeting</i> (you confirm first)',
      '/pending – all open tasks grouped by person',
      '/dashboard – sign-in link for the web dashboard (review inbox)',
    );
  }
  return lines.join('\n');
}

export function linkedWelcome(emp: Employee): string {
  return `✅ Linked. Welcome, <b>${escapeHtml(emp.name)}</b> (${escapeHtml(emp.empId)} · ${ROLE_LABEL[emp.role]}).\nYou will receive your tasks here. Send /help to see what you can do.`;
}

export function draftCard(draft: AssignDraft, assignee: Employee): string {
  return [
    '📝 <b>Confirm new task</b>',
    '',
    `<b>To:</b> ${escapeHtml(assignee.name)} (${escapeHtml(assignee.empId)}${assignee.department ? ` · ${escapeHtml(assignee.department)}` : ''})`,
    `<b>Task:</b> ${escapeHtml(draft.title)}`,
    draft.description ? `<b>Details:</b> ${escapeHtml(draft.description)}` : null,
    `<b>Due:</b> ${dueLabel(draft.dueAt ? new Date(draft.dueAt) : null)}`,
    `<b>Priority:</b> ${draft.priority}`,
    assignee.telegramChatId
      ? null
      : '\n⚠️ This employee has not started the bot yet, so they will not get a message.',
  ]
    .filter((l): l is string => l !== null)
    .join('\n');
}

export function pickAssigneeText(draft: AssignDraft): string {
  return `🔎 More than one person matches. Who should do <b>${escapeHtml(draft.title)}</b>?`;
}

function taskLine(task: Task, now: Date): string {
  const overdue = task.dueAt && task.dueAt.getTime() < now.getTime() ? ' ⚠️ <b>overdue</b>' : '';
  return `#${task.id} · ${escapeHtml(task.title)}\n   ${dueLabel(task.dueAt)} · ${STATUS_LABEL[task.status]}${overdue}`;
}

export function myTasksText(tasks: Task[], now: Date): string {
  if (tasks.length === 0) return '🎉 You have no open tasks.';
  return [`📋 <b>Your open tasks (${tasks.length})</b>`, '', ...tasks.map((t) => taskLine(t, now))].join(
    '\n',
  );
}

export function pendingTexts(groups: PendingGroup[], now: Date): string[] {
  if (groups.length === 0) return ['🎉 No pending tasks.'];
  const total = groups.reduce((n, g) => n + g.tasks.length, 0);
  const blocks = groups.map((g) =>
    [
      `<b>${escapeHtml(g.assignee.name)}</b> (${escapeHtml(g.assignee.empId)}) – ${g.tasks.length}`,
      ...g.tasks.map((t) => taskLine(t, now)),
    ].join('\n'),
  );
  return chunk([`📊 <b>Pending tasks: ${total}</b>`, ...blocks], '\n\n', TELEGRAM_TEXT_LIMIT);
}

export function chunk(parts: string[], sep: string, limit: number): string[] {
  const out: string[] = [];
  let current = '';
  for (const part of parts) {
    const piece = part.length > limit ? `${part.slice(0, limit - 1)}…` : part;
    if (current && current.length + sep.length + piece.length > limit) {
      out.push(current);
      current = piece;
    } else {
      current = current ? `${current}${sep}${piece}` : piece;
    }
  }
  if (current) out.push(current);
  return out;
}
