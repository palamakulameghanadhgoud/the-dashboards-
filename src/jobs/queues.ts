import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { QUEUE_SCHEDULED } from '../config/constants.js';
import { IST_ZONE } from '../config/timezone.js';

export const JobName = {
  DigestPrincipal: 'digest.principal',
  DigestPa: 'digest.pa',
  DigestEmployee: 'digest.employee',
  DigestEvening: 'digest.evening',
  DigestPaEvening: 'digest.pa_evening',
  Escalation: 'escalation',
  FollowupStatus: 'followup.status',
  AgentFollowup: 'agent.followups',
} as const;

export type JobName = (typeof JobName)[keyof typeof JobName];

export interface ScheduleDefinition {
  name: JobName;
  cron: string;
}

export const SCHEDULES: ScheduleDefinition[] = [
  { name: JobName.DigestPrincipal, cron: '30 8 * * 1-6' },
  { name: JobName.DigestPa, cron: '0 9 * * 1-6' },
  { name: JobName.DigestEmployee, cron: '5 9 * * 1-6' },
  { name: JobName.DigestEvening, cron: '0 17 * * 1-6' },
  { name: JobName.DigestPaEvening, cron: '0 18 * * 1-6' },
  { name: JobName.Escalation, cron: '45 9 * * 1-6' },
  { name: JobName.FollowupStatus, cron: '0 10 * * 1-6' },
  { name: JobName.AgentFollowup, cron: '30 11,15 * * 1-6' },
];

export function createScheduledQueue(connection: Redis): Queue {
  return new Queue(QUEUE_SCHEDULED, {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: 500,
      removeOnFail: 1000,
    },
  });
}

export async function registerSchedules(queue: Queue, enabled: ReadonlySet<JobName>): Promise<void> {
  for (const s of SCHEDULES) {
    if (enabled.has(s.name)) {
      await queue.upsertJobScheduler(s.name, { pattern: s.cron, tz: IST_ZONE }, { name: s.name });
    } else {
      await queue.removeJobScheduler(s.name);
    }
  }
}
