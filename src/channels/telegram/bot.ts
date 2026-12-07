import { Bot, GrammyError, HttpError, type BotError, type NextFunction } from 'grammy';
import { AppError } from '../../utils/errors.js';
import type { Logger } from '../../utils/logger.js';
import { registerAssignCallbacks } from './callbacks/assign.js';
import { registerExtensionCallbacks, handleExtensionText } from './callbacks/extension.js';
import { registerTaskCallbacks } from './callbacks/task.js';
import { registerAssignCommand } from './commands/assign.js';
import { registerAgentHandlers } from './commands/ai.js';
import { registerHelpCommand } from './commands/help.js';
import { registerIntakeHandlers } from './commands/intake.js';
import { registerMeetingHandlers } from './commands/meetings.js';
import { registerMyTasksCommand } from './commands/mytasks.js';
import { registerPendingCommand } from './commands/pending.js';
import { registerStartCommand, registerUnlinkedTextFallback } from './commands/start.js';
import type { BotContext } from './context.js';
import type { BotDeps } from './deps.js';

const GENERIC_ERROR = 'Sorry, something went wrong. Please try again in a moment.';

export const BOT_COMMANDS = [
  { command: 'start', description: 'Link your account' },
  { command: 'mytasks', description: 'Your open tasks' },
  { command: 'assign', description: 'Assign a task (Principal / PA)' },
  { command: 'pending', description: 'All pending tasks by person (Principal / PA)' },
  { command: 'minutes', description: 'Record a meeting and get AI minutes (Principal / PA)' },
  { command: 'done', description: 'Finish recording a meeting' },
  { command: 'cancel', description: 'Stop the current recording or request' },
  { command: 'ai', description: 'Tell the AI what to do, e.g. /ai call all CSE HoDs about NAAC (Principal / PA)' },
  { command: 'dashboard', description: 'Sign-in link for the web dashboard (Principal / PA)' },
  { command: 'help', description: 'What I can do' },
];

export function createBot(token: string): Bot<BotContext> {
  return new Bot<BotContext>(token);
}

function errorHandler(logger: Logger) {
  return async (err: BotError<BotContext>) => {
    const { ctx, error } = err;
    const known = error instanceof AppError;
    if (known) {
      logger.info({ updateId: ctx.update.update_id, msg: error.message }, 'handled app error');
    } else if (error instanceof GrammyError || error instanceof HttpError) {
      logger.error({ err: error, updateId: ctx.update.update_id }, 'telegram api error');
    } else {
      logger.error({ err: error, updateId: ctx.update.update_id }, 'unhandled bot error');
    }
    const text = known ? error.userMessage : GENERIC_ERROR;
    try {
      if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text, show_alert: true });
      else if (ctx.chat) await ctx.reply(text);
    } catch (replyErr) {
      logger.warn({ err: replyErr }, 'failed to report error to user');
    }
  };
}

export function configureBot(bot: Bot<BotContext>, deps: BotDeps): void {
  const guarded = bot.errorBoundary(errorHandler(deps.logger));

  guarded.use(async (ctx, next: NextFunction) => {
    if (ctx.chat && ctx.chat.type !== 'private') {
      if (ctx.message?.text?.startsWith('/'))
        await ctx.reply('Please message me directly in a private chat.');
      return;
    }
    const chatId = ctx.chat?.id ?? ctx.from?.id;
    ctx.actor = chatId === undefined ? null : await deps.employees.getActiveByChatId(BigInt(chatId));
    await next();
  });

  guarded.on('message:text', async (ctx, next) => {
    if (await handleExtensionText(ctx, deps, ctx.message.text.trim())) return;
    await next();
  });

  registerMeetingHandlers(guarded, deps);
  registerStartCommand(guarded, deps);
  registerHelpCommand(guarded);
  registerAssignCommand(guarded, deps);
  registerMyTasksCommand(guarded, deps);
  registerPendingCommand(guarded, deps);
  registerIntakeHandlers(guarded, deps);
  registerAssignCallbacks(guarded, deps);
  registerTaskCallbacks(guarded, deps);
  registerExtensionCallbacks(guarded, deps);
  registerAgentHandlers(guarded, deps);
  registerUnlinkedTextFallback(guarded, deps);

  guarded.on('callback_query:data', (ctx) =>
    ctx.answerCallbackQuery({ text: 'This button is no longer valid.' }),
  );

  bot.catch(errorHandler(deps.logger));
}
