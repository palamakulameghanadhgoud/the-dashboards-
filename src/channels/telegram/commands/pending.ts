import type { Composer } from 'grammy';
import { Permission } from '../../../auth/rbac.js';
import type { BotContext } from '../context.js';
import type { BotDeps } from '../deps.js';
import { requirePermission } from '../guards.js';
import { pendingTexts } from '../views.js';

export function registerPendingCommand(bot: Composer<BotContext>, deps: BotDeps): void {
  bot.command('pending', async (ctx) => {
    const actor = requirePermission(ctx, Permission.TaskViewAll);
    const groups = await deps.tasks.listPendingByPerson(actor);
    for (const text of pendingTexts(groups, new Date())) {
      await ctx.reply(text, { parse_mode: 'HTML' });
    }
  });
}
