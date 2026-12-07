import type { Composer } from 'grammy';
import { InlineKeyboard } from 'grammy';
import { Permission } from '../../../auth/rbac.js';
import { MAX_TASK_BUTTON_ROWS } from '../../../config/constants.js';
import type { BotContext } from '../context.js';
import type { BotDeps } from '../deps.js';
import { requirePermission } from '../guards.js';
import { compactTaskButtons } from '../keyboards.js';
import { myTasksText } from '../views.js';

export function registerMyTasksCommand(bot: Composer<BotContext>, deps: BotDeps): void {
  bot.command(['mytasks', 'tasks'], async (ctx) => {
    const actor = requirePermission(ctx, Permission.TaskViewOwn);
    const tasks = await deps.tasks.listMyOpenTasks(actor);
    const rows = tasks
      .slice(0, MAX_TASK_BUTTON_ROWS)
      .map((t) => compactTaskButtons(t).map((b) => InlineKeyboard.text(b.text, b.data)))
      .filter((r) => r.length > 0);
    await ctx.reply(myTasksText(tasks, new Date()), {
      parse_mode: 'HTML',
      ...(rows.length ? { reply_markup: InlineKeyboard.from(rows) } : {}),
    });
  });
}
