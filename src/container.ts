import type { PrismaClient } from '@prisma/client';
import type { Redis } from 'ioredis';
import type { Queue } from 'bullmq';
import { createActionItemExtractor } from './ai/action-items.js';
import { createIntentParser, type IntentParser } from './ai/intent.js';
import { createLlmClient } from './ai/llm.js';
import { createSttClient } from './ai/stt.js';
import { dashboardBaseUrl, type Env } from './config/env.js';
import { createIntakeQueue } from './jobs/intake-queue.js';
import { createDashboardAuth, type DashboardAuth } from './modules/auth/dashboard-auth.js';
import { aliasRepository } from './modules/intake/aliases.js';
import { intakeRepository } from './modules/intake/repository.js';
import { createReviewService, type ReviewService } from './modules/intake/review.js';
import { createIntakeService, type IntakeService } from './modules/intake/service.js';
import type { AudioFetcher } from './modules/intake/types.js';
import { insightsRepository } from './modules/insights/repository.js';
import { createInsightsService, type InsightsService } from './modules/insights/service.js';
import { createUpdatesService, type UpdatesService } from './modules/updates/service.js';
import { createPrisma, createTxRunner } from './db/prisma.js';
import { createRedis, redisKeyValueStore } from './db/redis.js';
import { auditRepository } from './modules/audit/repository.js';
import { createAuditService } from './modules/audit/service.js';
import { employeeRepository } from './modules/employees/repository.js';
import { createEmployeeService, type EmployeeService } from './modules/employees/service.js';
import { createStaffService, type StaffService } from './modules/employees/staff.js';
import { notificationRepository } from './modules/notifications/repository.js';
import { createNotificationService } from './modules/notifications/service.js';
import type { MessageSender } from './modules/notifications/types.js';
import { createAssignDraftStore } from './modules/tasks/draft-store.js';
import { taskRepository } from './modules/tasks/repository.js';
import { reminderRepository } from './modules/reminders/repository.js';
import { createReminderService, type ReminderService } from './modules/reminders/service.js';
import { createMinutesWriter } from './ai/minutes.js';
import { createFileAudioStore } from './modules/meetings/audio-store.js';
import { createMeetingService, type MeetingService } from './modules/meetings/service.js';
import { createExtensionService, type ExtensionService } from './modules/tasks/extensions.js';
import { createTaskService, type TaskService } from './modules/tasks/service.js';
import type { Logger } from './utils/logger.js';

export interface Container {
  env: Env;
  logger: Logger;
  prisma: PrismaClient;
  redis: Redis;
  employees: EmployeeService;
  tasks: TaskService;
  intent: IntentParser;
  intake: IntakeService;
  review: ReviewService;
  insights: InsightsService;
  updates: UpdatesService;
  staff: StaffService;
  extensions: ExtensionService;
  reminders: ReminderService;
  meetings: MeetingService;
  dashboardAuth: DashboardAuth;
  dashboardUrl: string;
  bullConnection: Redis;
  intakeQueue: Queue;
  close(): Promise<void>;
}

export function createContainer({
  env,
  logger,
  sender,
  audio,
}: {
  env: Env;
  logger: Logger;
  sender: MessageSender;
  audio: AudioFetcher;
}): Container {
  const prisma = createPrisma();
  const redis = createRedis(env.REDIS_URL);
  redis.on('error', (err) => logger.error({ err }, 'redis error'));
  const bullConnection = createRedis(env.REDIS_URL, { forBullMq: true });
  bullConnection.on('error', (err) => logger.error({ err }, 'queue redis error'));
  const dashboardUrl = dashboardBaseUrl(env);

  const tx = createTxRunner(prisma);
  const kv = redisKeyValueStore(redis);
  const audit = createAuditService(auditRepository);
  const employees = createEmployeeService({ db: prisma, tx, repo: employeeRepository, audit, kv });
  const notifications = createNotificationService({
    db: prisma,
    repo: notificationRepository,
    sender,
    logger,
  });
  const tasks = createTaskService({
    db: prisma,
    tx,
    repo: taskRepository,
    employees,
    audit,
    notifications,
    drafts: createAssignDraftStore(kv),
    kv,
  });
  const llm = createLlmClient(
    {
      apiKey: env.ANTHROPIC_API_KEY,
      model: env.LLM_MODEL,
      timeoutMs: env.LLM_TIMEOUT_MS,
    },
    logger,
  );
  const intent = createIntentParser({ llm, logger, defaultDueHour: env.DEFAULT_DUE_HOUR });
  const intakeQueue = createIntakeQueue(bullConnection);
  const sttClient = env.GROQ_API_KEY
    ? createSttClient({ apiKey: env.GROQ_API_KEY, baseURL: env.GROQ_BASE_URL, model: env.STT_MODEL })
    : null;
  const intake = createIntakeService({
    db: prisma,
    tx,
    repo: intakeRepository,
    aliases: aliasRepository,
    employees,
    audit,
    notifications,
    extractor: createActionItemExtractor({ llm, logger, defaultDueHour: env.DEFAULT_DUE_HOUR }),
    stt: sttClient,
    audio,
    queue: intakeQueue.port,
    reviewUrl: `${dashboardUrl}/inbox`,
    logger,
  });
  const review = createReviewService({
    db: prisma,
    tx,
    repo: intakeRepository,
    aliases: aliasRepository,
    tasks: taskRepository,
    employees,
    audit,
    notifications,
  });
  const updates = createUpdatesService({ db: prisma, tx, employees, audit, notifications, dashboardUrl });
  const insights = createInsightsService({ db: prisma, repo: insightsRepository, employees, updates });
  const extensions = createExtensionService({
    db: prisma,
    tx,
    tasks: taskRepository,
    employees,
    audit,
    notifications,
    kv,
    defaultDueHour: env.DEFAULT_DUE_HOUR,
    dashboardUrl,
  });
  const minutesLlm = createLlmClient(
    { apiKey: env.ANTHROPIC_API_KEY, model: env.LLM_MODEL, timeoutMs: Math.max(env.LLM_TIMEOUT_MS, env.MINUTES_TIMEOUT_MS) },
    logger,
  );
  const meetings = createMeetingService({
    db: prisma,
    tx,
    employees,
    tasks: taskRepository,
    aliases: aliasRepository,
    audit,
    notifications,
    kv,
    writer: createMinutesWriter({ llm: minutesLlm, logger, defaultDueHour: env.DEFAULT_DUE_HOUR }),
    stt: sttClient,
    telegramAudio: audio,
    store: createFileAudioStore(env.MEDIA_DIR),
    queue: intakeQueue.meetings,
    dashboardUrl,
    logger,
  });
  const reminders = createReminderService({
    db: prisma,
    repo: reminderRepository,
    employees,
    notifications,
    kv,
    dashboardUrl,
    logger,
  });
  const staff = createStaffService({ db: prisma, tx, repo: employeeRepository, audit });
  const dashboardAuth = createDashboardAuth({ db: prisma, kv, employees, audit, dashboardUrl });

  return {
    env,
    logger,
    prisma,
    redis,
    employees,
    tasks,
    intent,
    intake,
    review,
    insights,
    updates,
    staff,
    extensions,
    reminders,
    meetings,
    dashboardAuth,
    dashboardUrl,
    bullConnection,
    intakeQueue: intakeQueue.queue,
    async close() {
      await intakeQueue.queue.close().catch(() => undefined);
      await Promise.allSettled([prisma.$disconnect(), redis.quit(), bullConnection.quit()]);
    },
  };
}
