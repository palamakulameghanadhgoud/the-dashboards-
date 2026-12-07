import { z } from 'zod';
import type { MinutesDocDto } from '../../dashboard/contract.js';

export type MinutesDoc = MinutesDocDto;

const line = z.string().trim().min(1).max(600);

export const minutesDocSchema = z.object({
  crux: z.string().max(3000),
  keyPoints: z.array(line).max(40),
  decisions: z.array(line).max(40),
  actionItems: z
    .array(
      z.preprocess(
        (v) => {
          if (v && typeof v === 'object' && !('ownerEmpIds' in v)) {
            const legacy = (v as { ownerEmpId?: string | null }).ownerEmpId;
            return { ...v, ownerEmpIds: legacy ? [legacy] : [] };
          }
          return v;
        },
        z.object({
        key: z.string().min(1).max(40),
        title: z.string().trim().min(1).max(300),
        ownerName: z.string().max(100).nullable(),
        ownerEmpIds: z.array(z.string().min(1).max(32)).max(30),
        matchKind: z.enum(['none', 'single', 'multiple']),
        candidateEmpIds: z.array(z.string().max(32)).max(20),
        departmentHint: z.string().max(100).nullable(),
        duePhrase: z.string().max(100).nullable(),
        dueAt: z.string().datetime({ offset: true }).nullable(),
        priority: z.enum(['low', 'medium', 'high', 'critical']),
        }),
      ),
    )
    .max(60),
  openQuestions: z.array(line).max(40),
  nextAgenda: z.array(line).max(40),
});

export function parseMinutes(json: unknown): MinutesDoc | null {
  const r = minutesDocSchema.safeParse(json);
  return r.success ? r.data : null;
}

export interface MeetingQueue {
  enqueue(meetingId: number, attempt: number): Promise<void>;
}

export class MeetingProcessingError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'MeetingProcessingError';
  }
}

export interface MeetingAudioStore {
  save(meetingId: number, data: Buffer, ext: string): Promise<string>;
  read(ref: string): Promise<Buffer>;
}

export interface ScheduleInput {
  title: string;
  seriesName: string | null;
  scheduledAt: Date;
  agenda: string | null;
  attendeeEmpIds: string[];
  notify: boolean;
}
