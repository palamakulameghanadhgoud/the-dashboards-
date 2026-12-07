import { createBot } from './channels/telegram/bot.js';
import { createTelegramAudioFetcher } from './channels/telegram/files.js';
import { createTelegramSender } from './channels/telegram/sender.js';
import { loadEnv } from './config/env.js';
import { createContainer } from './container.js';
import { startIntakeWorker } from './jobs/intake-queue.js';
import { startScheduler } from './jobs/scheduler.js';
import { createLogger } from './utils/logger.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger(env.LOG_LEVEL, env.NODE_ENV === 'development');
  const bot = createBot(env.TELEGRAM_BOT_TOKEN);
  const container = createContainer({
    env,
    logger,
    sender: createTelegramSender(bot.api),
    audio: createTelegramAudioFetcher(bot.api, env.TELEGRAM_BOT_TOKEN),
  });

  const scheduler = await startScheduler(container.bullConnection, container.reminders, container.followups, logger);
  const intakeWorker = startIntakeWorker(container.bullConnection, container.intake, logger, container.meetings);
  await container.intake.recoverStale();
  await container.meetings.recoverStale();

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'worker shutting down');
    await intakeWorker.close();
    await scheduler.close();
    await container.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  process.stderr.write(`Fatal: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.exit(1);
});
