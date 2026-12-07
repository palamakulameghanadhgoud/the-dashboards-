import type { Composer } from 'grammy';
import { Permission } from '../../../auth/rbac.js';
import { dueLabel } from '../../../modules/notifications/templates.js';
import type { ConfirmResult } from '../../../modules/tasks/types.js';
import { parseCallbackData } from '../../../utils/callback-data.js';
import { escapeHtml } from '../../../utils/format.js';
import type { BotContext } from '../context.js';
import type { BotDeps } from '../deps.js';
import { requireActor, requirePermission } from '../guards.js';
import { confirmAssignKeyboard } from '../keyboards.js';
import { draftCard } from '../views.js';

const EXPIRED_TEXT = '⌛ This request has expired. Please send /assign again.';

function createdText(result: Extract<ConfirmResult, { kind: 'created' }>): string {
  const { task, assignee, delivery } = result;
  return [
    `✅ <b>Task #${task.id} created</b>`,
    `<b>To:</b> ${escapeHtml(assignee.name)} (${escapeHtml(assignee.empId)})`,
    `<b>Task:</b> ${escapeHtml(task.title)}`,
    `<b>Due:</b> ${dueLabel(task.dueAt)}`,
    delivery.delivered
      ? '📨 Sent to the employee.'
      : delivery.reason === 'not_linked'
        ? '⚠️ Saved, but the employee has not started the bot yet, so they were not notified.'
        : '⚠️ Saved, but the message could not be delivered. It will be included in their reminders.',
  ].join('\n');
}

export function registerAssignCallbacks(bot: Composer<BotContext>, deps: BotDeps): void {
  bot.callbackQuery(/^as:/, async (ctx) => {
    const payload = parseCallbackData(ctx.callbackQuery.data);
    if (!payload || (payload.kind !== 'assign_cancel' && payload.kind !== 'assign_confirm' && payload.kind !== 'assign_pick')) {
      await ctx.answerCallbackQuery({ text: 'Unknown action.' });
      return;
    }

    if (payload.kind === 'assign_cancel') {
      const actor = requireActor(ctx);
      const outcome = await deps.tasks.cancelAssignment(actor, payload.draftId);
      await ctx.answerCallbackQuery();
      await ctx.editMessageText(
        outcome === 'cancelled' ? '✖️ Cancelled. No task was created.' : EXPIRED_TEXT,
      );
      return;
    }

    const actor = requirePermission(ctx, Permission.TaskAssign);

    if (payload.kind === 'assign_pick') {
      const result = await deps.tasks.pickAssignee(actor, payload.draftId, payload.empId);
      await ctx.answerCallbackQuery();
      if (result.kind === 'expired') {
        await ctx.editMessageText(EXPIRED_TEXT);
        return;
      }
      await ctx.editMessageText(draftCard(result.draft, result.assignee), {
        parse_mode: 'HTML',
        reply_markup: confirmAssignKeyboard(result.draft.id),
      });
      return;
    }

    const result = await deps.tasks.confirmAssignment(actor, payload.draftId, 'telegram');
    switch (result.kind) {
      case 'created':
        await ctx.answerCallbackQuery({ text: `Task #${result.task.id} created` });
        await ctx.editMessageText(createdText(result), { parse_mode: 'HTML' });
        return;
      case 'already_created':
        await ctx.answerCallbackQuery({ text: `Task #${result.taskId} was already created.` });
        await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => undefined);
        return;
      case 'in_progress':
        await ctx.answerCallbackQuery({ text: 'Already being created…' });
        return;
      case 'expired':
        await ctx.answerCallbackQuery();
        await ctx.editMessageText(EXPIRED_TEXT);
    }
  });
}
