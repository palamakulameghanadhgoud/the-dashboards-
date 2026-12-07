import type { Composer } from 'grammy';
import { can, Permission } from '../../../auth/rbac.js';
import { callbackData, parseCallbackData } from '../../../utils/callback-data.js';
import { escapeHtml } from '../../../utils/format.js';
import type { BotContext } from '../context.js';
import type { BotDeps } from '../deps.js';
import { toInlineKeyboard } from '../keyboards.js';

const USAGE =
  'Tell me what to do in plain words, for example:\n' +
  '<code>/ai call all HoDs about the NAAC meeting at 3 pm</code>\n' +
  '<code>/ai message CSE department: submit attendance by Friday</code>\n' +
  '<code>/ai who is overdue in ECE?</code>';

export function registerAgentHandlers(bot: Composer<BotContext>, deps: BotDeps): void {
  bot.command('ai', async (ctx) => {
    if (!can(ctx.actor, Permission.AgentUse)) {
      await ctx.reply('Only the Principal and the PA can use the AI assistant.');
      return;
    }
    const text = ctx.match.trim();
    if (!text) {
      await ctx.reply(USAGE, { parse_mode: 'HTML' });
      return;
    }
    await ctx.replyWithChatAction('typing');
    const plan = await deps.agent.plan(ctx.actor!, text);
    const lines = [`🤖 ${escapeHtml(plan.reply)}`];
    for (const a of plan.actions) {
      lines.push('', `<b>${a.index + 1}. ${escapeHtml(a.title)}</b>`, escapeHtml(a.detail));
      if (a.warning) lines.push(`⚠️ ${escapeHtml(a.warning)}`);
    }
    if (!plan.planId) {
      await ctx.reply(lines.join('\n'), { parse_mode: 'HTML' });
      return;
    }
    await ctx.reply(lines.join('\n'), {
      parse_mode: 'HTML',
      reply_markup: toInlineKeyboard([
        [
          { text: '✅ Do it', data: callbackData.agent(true, plan.planId) },
          { text: '✖ Cancel', data: callbackData.agent(false, plan.planId) },
        ],
      ]),
    });
  });

  bot.on('callback_query:data', async (ctx, next) => {
    const payload = parseCallbackData(ctx.callbackQuery.data);
    if (payload?.kind !== 'agent') return next();
    if (!can(ctx.actor, Permission.AgentUse)) {
      await ctx.answerCallbackQuery({ text: 'Not allowed.' });
      return;
    }
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => undefined);
    if (!payload.run) {
      await deps.agent.discard(ctx.actor!, payload.planId);
      await ctx.answerCallbackQuery({ text: 'Cancelled.' });
      await ctx.reply('✖ Cancelled. Nothing was sent.');
      return;
    }
    await ctx.answerCallbackQuery({ text: 'Working on it…' });
    const results = await deps.agent.run(ctx.actor!, payload.planId, null, 'telegram');
    await ctx.reply(
      ['✅ <b>Done</b>', ...results.map((r) => `${r.ok ? '•' : '⚠️'} ${r.index + 1}. ${escapeHtml(r.summary)}`)].join('\n'),
      { parse_mode: 'HTML' },
    );
  });
}
