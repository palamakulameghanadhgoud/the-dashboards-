import type { Composer } from 'grammy';
import { Permission } from '../../../auth/rbac.js';
import { escapeHtml } from '../../../utils/format.js';
import type { BotContext } from '../context.js';
import type { BotDeps } from '../deps.js';
import { requirePermission } from '../guards.js';
import { confirmAssignKeyboard, pickAssigneeKeyboard } from '../keyboards.js';
import { draftCard, pickAssigneeText } from '../views.js';

export async function handleAssignText(ctx: BotContext, deps: BotDeps, rawText: string): Promise<void> {
  const actor = requirePermission(ctx, Permission.TaskAssign);
  const text = rawText.trim();

  await ctx.replyWithChatAction('typing');
  const parsed = await deps.intent.parseAssignment(text);
  if (!parsed.ok) {
    await ctx.reply(parsed.message);
    return;
  }

  const result = await deps.tasks.prepareAssignment(actor, parsed.value, text, 'telegram');
  switch (result.kind) {
    case 'assignee_not_found':
      await ctx.reply(
        `I couldn't find an active employee matching <b>${escapeHtml(result.query)}</b>. Check the ID or name and try again.`,
        { parse_mode: 'HTML' },
      );
      return;
    case 'pick':
      await ctx.reply(pickAssigneeText(result.draft), {
        parse_mode: 'HTML',
        reply_markup: pickAssigneeKeyboard(result.draft.id, result.candidates),
      });
      return;
    case 'confirm':
      await ctx.reply(draftCard(result.draft, result.assignee), {
        parse_mode: 'HTML',
        reply_markup: confirmAssignKeyboard(result.draft.id),
      });
  }
}

export function registerAssignCommand(bot: Composer<BotContext>, deps: BotDeps): void {
  bot.command('assign', (ctx) => handleAssignText(ctx, deps, ctx.match));
}
