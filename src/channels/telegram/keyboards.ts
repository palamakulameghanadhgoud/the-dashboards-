import type { Employee, Task } from '@prisma/client';
import { InlineKeyboard, Keyboard } from 'grammy';
import type { InlineKeyboardButton, InlineKeyboardMarkup } from 'grammy/types';
import { taskActionButtons } from '../../modules/notifications/templates.js';
import type { OutboundButton } from '../../modules/notifications/types.js';
import { callbackData, parseCallbackData } from '../../utils/callback-data.js';
import { truncate } from '../../utils/format.js';

export function toInlineKeyboard(rows: OutboundButton[][]): InlineKeyboard {
  return InlineKeyboard.from(rows.map((row) => row.map((b) => InlineKeyboard.text(b.text, b.data))));
}

export function contactRequestKeyboard(): Keyboard {
  return new Keyboard().requestContact('📱 Share my phone number').resized().oneTime();
}

export function confirmAssignKeyboard(draftId: string): InlineKeyboard {
  return new InlineKeyboard()
    .text('✅ Confirm', callbackData.assignConfirm(draftId))
    .text('✖️ Cancel', callbackData.assignCancel(draftId));
}

export function pickAssigneeKeyboard(draftId: string, candidates: Employee[]): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const c of candidates) {
    const label = truncate(`${c.name} · ${c.empId}${c.department ? ` · ${c.department}` : ''}`, 60);
    kb.text(label, callbackData.assignPick(draftId, c.empId)).row();
  }
  return kb.text('✖️ Cancel', callbackData.assignCancel(draftId));
}

export function compactTaskButtons(task: Pick<Task, 'id' | 'status'>): OutboundButton[] {
  const [row] = taskActionButtons(task);
  if (!row) return [];
  return row.map((b) => ({ text: `#${task.id} ${b.text.split(' ')[0]}`, data: b.data }));
}

function buttonTask(button: InlineKeyboardButton): { taskId: number; ext: boolean } | null {
  if (!('callback_data' in button) || !button.callback_data) return null;
  const parsed = parseCallbackData(button.callback_data);
  if (parsed?.kind === 'task') return { taskId: parsed.taskId, ext: false };
  if (parsed?.kind === 'ext_request') return { taskId: parsed.taskId, ext: true };
  return null;
}

export function replaceTaskButtons(
  markup: InlineKeyboardMarkup | undefined,
  task: Pick<Task, 'id' | 'status'>,
): InlineKeyboard {
  const rows: InlineKeyboardButton[][] = [];
  const [actions, ext] = taskActionButtons(task);
  for (const row of markup?.inline_keyboard ?? []) {
    const hit = row.map(buttonTask).find((b) => b?.taskId === task.id);
    if (!hit) {
      rows.push(row);
      continue;
    }
    const compact = row[0]?.text.startsWith('#') ?? false;
    const next = hit.ext ? (ext ?? []) : compact ? compactTaskButtons(task) : (actions ?? []);
    if (next.length > 0) rows.push(next.map((b) => InlineKeyboard.text(b.text, b.data)));
  }
  return InlineKeyboard.from(rows);
}
