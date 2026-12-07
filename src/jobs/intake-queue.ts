import { Queue, UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { QUEUE_INTAKE } from '../config/constants.js';
import type { IntakeService } from '../modules/intake/service.js';
import type { MeetingService } from '../modules/meetings/service.js';
import { MeetingProcessingError, type MeetingQueue } from '../modules/meetings/types.js';
import { IntakeProcessingError, type IntakeQueue } from '../modules/intake/types.js';
import type { Logger } from '../utils/logger.js';

const JOB_NAME = 'intake.process';
const MEETING_JOB = 'meeting.process';
const ATTEMPTS = 4;

interface IntakeJobData {
  intakeId?: number;
  meetingId?: number;
}

export function createIntakeQueue(connection: Redis): { queue: Queue<IntakeJobData>; port: IntakeQueue; meetings: MeetingQueue } {
  const queue = new Queue<IntakeJobData>(QUEUE_INTAKE, {
    connection,
    defaultJobOptions: {
      attempts: ATTEMPTS,
      backoff: { type: 'exponential', delay: 15_000 },
      removeOnComplete: 1000,
      removeOnFail: 1000,
    },
  });
  return {
    queue,
    port: {
      async enqueue(intakeId, attempt) {
        await queue.add(JOB_NAME, { intakeId }, { jobId: `intake-${intakeId}-${attempt}-${Date.now()}` });
      },
    },
    meetings: {
      async enqueue(meetingId, attempt) {
        await queue.add(
          MEETING_JOB,
          { meetingId },
          { jobId: `meeting-${meetingId}-${attempt}-${Date.now()}`, attempts: 3, backoff: { type: 'exponential', delay: 30_000 } },
        );
      },
    },
  };
}

async function runMeeting(job: Job<IntakeJobData>, meetings: MeetingService, logger: Logger): Promise<void> {
  const meetingId = job.data.meetingId!;
  try {
    const outcome = await meetings.process(meetingId);
    logger.info({ meetingId, outcome, attempt: job.attemptsMade + 1 }, 'meeting processed');
  } catch (err) {
    const retryable = !(err instanceof MeetingProcessingError) || err.retryable;
    const final = !retryable || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    const reason = err instanceof MeetingProcessingError ? err.message : 'Unexpected error while drafting the minutes.';
    logger.warn({ err, meetingId, attempt: job.attemptsMade + 1, final }, 'meeting processing failed');
    if (final) await meetings.markFailed(meetingId, reason);
    if (!retryable) throw new UnrecoverableError(reason);
    throw err;
  }
}

export function startIntakeWorker(
  connection: Redis,
  intake: IntakeService,
  logger: Logger,
  meetings?: MeetingService,
): Worker<IntakeJobData> {
  const workerConnection = connection.duplicate();
  const worker = new Worker<IntakeJobData>(
    QUEUE_INTAKE,
    async (job) => {
      if (job.name === MEETING_JOB) {
        if (!meetings) throw new Error('meeting processing not configured');
        await runMeeting(job, meetings, logger);
        return;
      }
      const intakeId = job.data.intakeId!;
      try {
        const outcome = await intake.process(intakeId);
        logger.info({ intakeId, outcome, attempt: job.attemptsMade + 1 }, 'intake processed');
      } catch (err) {
        const retryable = !(err instanceof IntakeProcessingError) || err.retryable;
        const final = !retryable || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
        const reason = err instanceof IntakeProcessingError ? err.message : 'Unexpected error while processing.';
        logger.warn({ err, intakeId, attempt: job.attemptsMade + 1, final }, 'intake processing failed');
        if (final) await intake.markFailed(intakeId, reason);
        if (!retryable) throw new UnrecoverableError(reason);
        throw err;
      }
    },
    { connection: workerConnection, concurrency: 2 },
  );
  worker.on('error', (err) => logger.error({ err }, 'intake worker error'));
  worker.on('closed', () => workerConnection.disconnect());
  return worker;
}
