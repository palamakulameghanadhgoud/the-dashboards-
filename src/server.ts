import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Worker } from 'bullmq';
import express, { type ErrorRequestHandler } from 'express';
import { webhookCallback } from 'grammy';
import { configureBot, createBot, BOT_COMMANDS } from './channels/telegram/bot.js';
import { createTelegramAudioFetcher } from './channels/telegram/files.js';
import { createTelegramSender } from './channels/telegram/sender.js';
import { alexaHandler } from './channels/alexa/skill.js';
import { loadEnv } from './config/env.js';
import { createContainer } from './container.js';
import { createApiRouter } from './http/api.js';
import { createVoiceRouter } from './http/voice.js';
import { startIntakeWorker } from './jobs/intake-queue.js';
import { startScheduler } from './jobs/scheduler.js';
import { createLogger } from './utils/logger.js';

const WEBHOOK_PATH = '/telegram/webhook';

function findWebRoot(): string | null {
  for (const rel of ['../web', '../dist/web']) {
    const dir = fileURLToPath(new URL(rel, import.meta.url));
    if (existsSync(`${dir}/index.html`) && existsSync(`${dir}/assets`)) return dir;
  }
  return null;
}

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
  configureBot(bot, container);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    next();
  });

  app.get('/healthz', async (_req, res) => {
    try {
      await container.prisma.$queryRaw`SELECT 1`;
      await container.redis.ping();
      res.json({ status: 'ok' });
    } catch (err) {
      logger.error({ err }, 'health check failed');
      res.status(503).json({ status: 'unavailable' });
    }
  });

  if (env.TELEGRAM_MODE === 'webhook') {
    app.post(
      WEBHOOK_PATH,
      express.json({ limit: '1mb' }),
      webhookCallback(bot, 'express', { secretToken: env.TELEGRAM_WEBHOOK_SECRET, onTimeout: 'return' }),
    );
  }

  app.post('/alexa', express.json({ limit: '256kb' }), alexaHandler);
  app.use('/voice', createVoiceRouter(container.calls, logger));

  app.use(
    '/api',
    createApiRouter({
      auth: container.dashboardAuth,
      insights: container.insights,
      review: container.review,
      intake: container.intake,
      tasks: container.tasks,
      updates: container.updates,
      staff: container.staff,
      extensions: container.extensions,
      meetings: container.meetings,
      employees: container.employees,
      contacts: container.contacts,
      calls: container.calls,
      agent: container.agent,
      staffImport: container.staffImport,
      googleAuth: container.googleAuth,
      allowedDomains: env.ALLOWED_EMAIL_DOMAINS,
      logger,
      secureCookies: container.dashboardUrl.startsWith('https://'),
    }),
  );

  const webRoot = findWebRoot();
  if (webRoot) {
    app.use(express.static(webRoot, { index: false, maxAge: '1h', immutable: false }));
    app.get(/^\/(?!api\/|telegram\/|alexa|voice\/).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile('index.html', { root: webRoot });
    });
  } else {
    logger.warn('dashboard build not found; run `npm run build:web` to serve the dashboard');
  }

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });
  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    logger.error({ err }, 'http error');
    res.status(500).json({ error: 'internal_error' });
  };
  app.use(onError);

  await bot.init();
  container.botInfo.username = bot.botInfo.username ?? null;
  await bot.api.setMyCommands(BOT_COMMANDS);

  let intakeWorker: Worker | null = null;
  if (env.INTAKE_WORKER_INLINE) {
    intakeWorker = startIntakeWorker(container.bullConnection, container.intake, logger, container.meetings);
    const recovered = (await container.intake.recoverStale()) + (await container.meetings.recoverStale());
    await container.calls.recoverStale();
    if (recovered > 0) logger.info({ recovered }, 're-queued unfinished intake messages');
  }

  const scheduler = env.JOBS_INLINE ? await startScheduler(container.bullConnection, container.reminders, container.followups, logger) : null;

  const server = app.listen(env.PORT, () =>
    logger.info(
      { port: env.PORT, mode: env.TELEGRAM_MODE, dashboard: webRoot ? container.dashboardUrl : null },
      'api listening',
    ),
  );

  if (env.TELEGRAM_MODE === 'webhook') {
    await bot.api.setWebhook(`${env.PUBLIC_BASE_URL}${WEBHOOK_PATH}`, {
      secret_token: env.TELEGRAM_WEBHOOK_SECRET,
      allowed_updates: ['message', 'callback_query'],
    });
    logger.info('telegram webhook registered');
  } else {
    await bot.api.deleteWebhook();
    void bot.start({
      allowed_updates: ['message', 'callback_query'],
      onStart: (info) => logger.info({ username: info.username }, 'telegram long polling started'),
    });
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');
    if (bot.isRunning()) await bot.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (intakeWorker) await intakeWorker.close();
    if (scheduler) await scheduler.close();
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
