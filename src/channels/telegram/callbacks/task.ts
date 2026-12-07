import type { Composer } from 'grammy';
import { STATUS_LABEL } from '../../../modules/notifications/templates.js';
import { parseCallbackData } from '../../../utils/callback-data.js';
import type { BotContext } from '../context.js';
import type { BotDeps } from '../deps.js';
import { requireActor } from '../guards.js';
import { replaceTaskButtons } from '../keyboards.js';

const UNCHANGED_TEXT = {
  closed: 'This task is already closed.',
  same_status: 'Already recorded.',
  invalid_transition: 'This task is already acknowledged.',
} as const;

export function registerTaskCallbacks(bot: Composer<BotContext>, deps: BotDeps): void {
  bot.callbackQuery(/^tk:/, async (ctx) => {
    const payload = parseCallbackData(ctx.callbackQuery.data);
    if (payload?.kind !== 'task') {
      await ctx.answerCallbackQuery({ text: 'Unknown action.' });
      return;
    }
    const actor = requireActor(ctx);
    const result = await deps.tasks.changeStatus(actor, payload.taskId, payload.action, 'telegram');

    await ctx.answerCallbackQuery({
      text:
        result.kind === 'changed'
          ? `Task #${result.task.id}: ${STATUS_LABEL[result.task.status]}`
          : UNCHANGED_TEXT[result.reason],
    });

    const markup = replaceTaskButtons(ctx.callbackQuery.message?.reply_markup, result.task);
    await ctx.editMessageReplyMarkup({ reply_markup: markup }).catch((err: unknown) => {
      deps.logger.debug({ err }, 'reply markup unchanged');
    });
  });
}
