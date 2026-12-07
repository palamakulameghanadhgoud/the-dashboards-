import { createBot } from '../src/channels/telegram/bot.js';
import { createTelegramAudioFetcher } from '../src/channels/telegram/files.js';
import { createTelegramSender } from '../src/channels/telegram/sender.js';
import { loadEnv } from '../src/config/env.js';
import { createContainer } from '../src/container.js';
import { createLogger } from '../src/utils/logger.js';

const JOBS = ['principal-brief', 'pa-morning', 'pa-evening', 'staff-morning', 'staff-evening', 'ai-followups'] as const;
type Job = (typeof JOBS)[number];

async function main(): Promise<void> {
  const job = process.argv[2] as Job | undefined;
  if (!job || !JOBS.includes(job)) {
    process.stderr.write(`Usage: npm run job -- <${JOBS.join('|')}>\nSends now, even if already sent today or on a holiday.\n`);
    process.exit(2);
  }
  const env = loadEnv();
  const logger = createLogger(env.LOG_LEVEL, env.NODE_ENV === 'development');
  const bot = createBot(env.TELEGRAM_BOT_TOKEN);
  const c = createContainer({
    env,
    logger,
    sender: createTelegramSender(bot.api),
    audio: createTelegramAudioFetcher(bot.api, env.TELEGRAM_BOT_TOKEN),
  });
  try {
    const r = c.reminders;
    const result =
      job === 'ai-followups'
        ? await c.followups.run()
        : job === 'principal-brief'
        ? await r.principalBrief(true)
        : job === 'pa-morning'
          ? await r.paMorning(true)
          : job === 'pa-evening'
            ? await r.paEvening(true)
            : await r.staffReminders(job === 'staff-morning' ? 'morning' : 'evening', true);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    await c.close();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.exit(1);
});
