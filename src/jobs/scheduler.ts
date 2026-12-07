import { Worker, type Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { QUEUE_SCHEDULED } from '../config/constants.js';
import type { FollowupAgent } from '../modules/agent/followups.js';
import type { ReminderService } from '../modules/reminders/service.js';
import type { Logger } from '../utils/logger.js';
import { runEscalation } from './escalation.js';
import { runFollowupStatus } from './followup-status.js';
import { createScheduledQueue, JobName, registerSchedules } from './queues.js';
import type { JobHandler } from './types.js';

const log =
  (fn: (ctx: Parameters<JobHandler>[0]) => Promise<unknown>): JobHandler =>
  async (ctx) => {
    const result = await fn(ctx);
    ctx.logger.info({ result }, 'scheduled job done');
  };

export const JOB_HANDLERS: Record<JobName, JobHandler> = {
  [JobName.DigestPrincipal]: log(({ reminders }) => reminders.principalBrief()),
  [JobName.DigestPa]: log(({ reminders }) => reminders.paMorning()),
  [JobName.DigestEmployee]: log(({ reminders }) => reminders.staffReminders('morning')),
  [JobName.DigestEvening]: log(({ reminders }) => reminders.staffReminders('evening')),
  [JobName.DigestPaEvening]: log(({ reminders }) => reminders.paEvening()),
  [JobName.Escalation]: runEscalation,
  [JobName.FollowupStatus]: runFollowupStatus,
  [JobName.AgentFollowup]: log(({ followups }) => followups.run()),
};

export const ENABLED_SCHEDULES = new Set<JobName>([
  JobName.DigestPrincipal,
  JobName.DigestPa,
  JobName.DigestEmployee,
  JobName.DigestEvening,
  JobName.DigestPaEvening,
  JobName.AgentFollowup,
]);

export async function startScheduler(
  connection: Redis,
  reminders: ReminderService,
  followups: FollowupAgent,
  logger: Logger,
): Promise<{ queue: Queue; worker: Worker; close(): Promise<void> }> {
  const queue = createScheduledQueue(connection);
  await registerSchedules(queue, ENABLED_SCHEDULES);
  const worker = new Worker(
    QUEUE_SCHEDULED,
    async (job) => {
      const handler = JOB_HANDLERS[job.name as JobName];
      if (!handler) throw new Error(`no handler for job ${job.name}`);
      await handler({ logger: logger.child({ job: job.name, jobId: job.id }), reminders, followups });
    },
    { connection: connection.duplicate(), concurrency: 1 },
  );
  worker.on('failed', (job, err) => logger.error({ err, job: job?.name, jobId: job?.id }, 'scheduled job failed'));
  worker.on('error', (err) => logger.error({ err }, 'scheduler worker error'));
  logger.info({ schedules: [...ENABLED_SCHEDULES] }, 'scheduler started (IST, Mon–Sat, holidays skipped)');
  return {
    queue,
    worker,
    async close() {
      await worker.close();
      await queue.close();
    },
  };
}
