import type { Composer } from 'grammy';
import type { BotContext } from '../context.js';
import { helpText } from '../views.js';

export function registerHelpCommand(bot: Composer<BotContext>): void {
  bot.command('help', async (ctx) => {
    await ctx.reply(helpText(ctx.actor), { parse_mode: 'HTML' });
  });
}
