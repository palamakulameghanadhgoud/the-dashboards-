import type { Composer } from 'grammy';
import { formatIst } from '../../../utils/dates.js';
import { parseCallbackData } from '../../../utils/callback-data.js';
import { escapeHtml } from '../../../utils/format.js';
import type { BotContext } from '../context.js';
import type { BotDeps } from '../deps.js';
import { requireActor } from '../guards.js';

export function registerExtensionCallbacks(bot: Composer<BotContext>, deps: BotDeps): void {
  bot.callbackQuery(/^ex:/, async (ctx) => {
    const payload = parseCallbackData(ctx.callbackQuery.data);
    const actor = requireActor(ctx);

    if (payload?.kind === 'ext_request') {
      const task = await deps.extensions.begin(actor, payload.taskId);
      await ctx.answerCallbackQuery();
      await ctx.reply(
        [
          `🗓️ <b>More time for task #${task.id}</b>`,
          `<b>${escapeHtml(task.title)}</b>`,
          task.dueAt ? `Current deadline: ${formatIst(task.dueAt)}` : 'No deadline set yet.',
          '',
          'Reply with the new date and the reason, e.g.',
          '<i>Friday 5pm because the lab data is not ready</i>',
          '',
          'Send /cancel to drop this.',
        ].join('\n'),
        { parse_mode: 'HTML' },
      );
      return;
    }

    if (payload?.kind === 'ext_decide') {
      const result = await deps.extensions.decide(actor, payload.requestId, payload.approve, null, 'telegram');
      const r = result.request;
      const verdict = r.status === 'approved' ? '✅ Approved' : '✖️ Rejected';
      const by = r.decider ? ` by ${escapeHtml(r.decider.name)}` : '';
      await ctx.answerCallbackQuery({
        text: result.kind === 'decided' ? `${verdict}. ${r.requester.name} has been told.` : `Already ${r.status}${r.decider ? ` by ${r.decider.name}` : ''}.`,
      });
      const original = ctx.callbackQuery.message && 'text' in ctx.callbackQuery.message ? ctx.callbackQuery.message.text : null;
      await ctx
        .editMessageText(`${escapeHtml(original ?? `Extension request #${r.id}`)}\n\n<b>${verdict}${by}</b>`, { parse_mode: 'HTML' })
        .catch((err: unknown) => deps.logger.debug({ err }, 'extension message unchanged'));
      return;
    }

    await ctx.answerCallbackQuery({ text: 'Unknown action.' });
  });
}

export async function handleExtensionText(ctx: BotContext, deps: BotDeps, text: string): Promise<boolean> {
  if (!ctx.actor) return false;
  const taskId = await deps.extensions.pendingTaskId(ctx.actor);
  if (taskId === null) return false;
  if (text.startsWith('/')) {
    await deps.extensions.cancelPending(ctx.actor);
    if (text === '/cancel') {
      await ctx.reply('OK, dropped the request for more time.');
      return true;
    }
    return false;
  }
  const result = await deps.extensions.submit(ctx.actor, taskId, text, 'telegram');
  if (result.kind === 'unparsed') {
    await ctx.reply('I could not find a date in that. Please reply like <i>next Monday 11am because …</i> or send /cancel.', {
      parse_mode: 'HTML',
    });
    return true;
  }
  await ctx.reply(
    `📨 Sent. You asked to move task #${taskId} to <b>${formatIst(result.request.newDueAt)}</b>. I will tell you once the office decides.`,
    { parse_mode: 'HTML' },
  );
  return true;
}
