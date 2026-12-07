import { readFileSync } from 'node:fs';
import type { Priority } from '@prisma/client';
import { z } from 'zod';
import { MAX_TASK_TITLE_LENGTH } from '../config/constants.js';
import { describeNowForPrompt } from '../utils/dates.js';
import type { Logger } from '../utils/logger.js';
import { resolveDueAt } from './intent.js';
import type { JsonSchema, LlmClient } from './llm.js';

export const MAX_MINUTES_INPUT = 120_000;

const text = (max: number) =>
  z
    .union([z.string(), z.number()])
    .nullable()
    .optional()
    .transform((v) => {
      const t = v === null || v === undefined ? '' : String(v).trim();
      return t ? t.slice(0, max) : null;
    });

const lines = (maxItems: number) =>
  z
    .array(z.union([z.string(), z.number()]))
    .catch([])
    .transform((xs) => xs.map((x) => String(x).trim()).filter(Boolean).slice(0, maxItems).map((x) => x.slice(0, 600)));

const minutesSchema = z.object({
  crux: text(1500),
  key_points: lines(20),
  decisions: lines(30),
  action_items: z
    .array(
      z.object({
        title: text(MAX_TASK_TITLE_LENGTH),
        owner_name: text(100),
        owner_emp_id: text(32),
        department_hint: text(100),
        due_phrase: text(100),
        due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().catch(null),
        due_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional().catch(null),
        priority: z.enum(['low', 'medium', 'high', 'critical']).nullable().optional().catch(null),
      }),
    )
    .max(60),
  open_questions: lines(30),
  next_agenda: lines(30),
});

const nullable = (type: string, extra: Record<string, unknown> = {}) => ({ anyOf: [{ type, ...extra }, { type: 'null' }] });
const stringList = { type: 'array', items: { type: 'string' } };

const minutesJsonSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['crux', 'key_points', 'decisions', 'action_items', 'open_questions', 'next_agenda'],
  properties: {
    crux: { type: 'string' },
    key_points: stringList,
    decisions: stringList,
    action_items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'owner_name', 'owner_emp_id', 'department_hint', 'due_phrase', 'due_date', 'due_time', 'priority'],
        properties: {
          title: { type: 'string' },
          owner_name: nullable('string'),
          owner_emp_id: nullable('string'),
          department_hint: nullable('string'),
          due_phrase: nullable('string'),
          due_date: nullable('string', { description: 'YYYY-MM-DD' }),
          due_time: nullable('string', { description: 'HH:MM, 24-hour' }),
          priority: { anyOf: [{ type: 'string', enum: ['low', 'medium', 'high', 'critical'] }, { type: 'null' }] },
        },
      },
    },
    open_questions: stringList,
    next_agenda: stringList,
  },
};

export interface MinutesActionItem {
  title: string;
  ownerName: string | null;
  ownerEmpId: string | null;
  departmentHint: string | null;
  duePhrase: string | null;
  dueAt: Date | null;
  priority: Priority;
}

export interface MinutesDraft {
  crux: string;
  keyPoints: string[];
  decisions: string[];
  actionItems: MinutesActionItem[];
  openQuestions: string[];
  nextAgenda: string[];
}

export interface MinutesInput {
  title: string;
  agenda: string | null;
  meetingAt: Date;
  attendees: { empId: string; name: string; department: string | null; designation: string | null }[];
  carriedForward: { title: string; owner: string; due: string | null }[];
  transcript: string | null;
  notes: string | null;
}

export class MinutesError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'MinutesError';
  }
}

const promptTemplate = readFileSync(new URL('./prompts/mom.md', import.meta.url), 'utf8');

export type MinutesWriter = ReturnType<typeof createMinutesWriter>;

export function createMinutesWriter({ llm, logger, defaultDueHour }: { llm: LlmClient; logger: Logger; defaultDueHour: number }) {
  return {
    async write(input: MinutesInput): Promise<MinutesDraft> {
      const material = [
        input.transcript ? `TRANSCRIPT:\n${input.transcript}` : null,
        input.notes ? `TYPED NOTES:\n${input.notes}` : null,
      ]
        .filter(Boolean)
        .join('\n\n');
      if (!material.trim()) throw new MinutesError('There is no recording or notes for this meeting yet.', false);
      const user = [
        `MEETING: ${input.title}`,
        input.agenda ? `AGENDA:\n${input.agenda}` : null,
        `ATTENDEES:\n${input.attendees.map((a) => `- ${a.name} | ID ${a.empId} | ${a.department ?? '-'} | ${a.designation ?? '-'}`).join('\n') || '- (not recorded)'}`,
        input.carriedForward.length
          ? `CARRIED FORWARD FROM THE PREVIOUS MEETING:\n${input.carriedForward.map((c) => `- ${c.title} (owner: ${c.owner}${c.due ? `, due ${c.due}` : ''})`).join('\n')}`
          : null,
        material,
      ]
        .filter(Boolean)
        .join('\n\n');
      if (user.length > MAX_MINUTES_INPUT) throw new MinutesError('The recording is too long to summarise in one go. Split it into parts.', false);

      let raw: unknown;
      try {
        raw = await llm.completeJson({
          system: promptTemplate.replace('{{NOW}}', describeNowForPrompt(input.meetingAt)),
          user,
          schema: minutesJsonSchema,
          maxTokens: 12_000,
        });
      } catch (err) {
        throw new MinutesError('The AI service did not respond. Retrying shortly.', true, { cause: err });
      }
      const parsed = minutesSchema.safeParse(raw);
      if (!parsed.success) {
        logger.warn({ issues: parsed.error.issues }, 'minutes: schema validation failed');
        throw new MinutesError('The AI returned minutes in an unexpected format. Retrying.', true);
      }
      const d = parsed.data;
      const attendeeIds = new Set(input.attendees.map((a) => a.empId));
      return {
        crux: d.crux ?? '',
        keyPoints: d.key_points,
        decisions: d.decisions,
        openQuestions: d.open_questions,
        nextAgenda: d.next_agenda,
        actionItems: d.action_items
          .filter((x) => x.title)
          .map((x) => ({
            title: x.title!,
            ownerName: x.owner_name,
            ownerEmpId: x.owner_emp_id && (attendeeIds.has(x.owner_emp_id) || material.includes(x.owner_emp_id)) ? x.owner_emp_id : null,
            departmentHint: x.department_hint,
            duePhrase: x.due_phrase,
            dueAt: resolveDueAt(x, input.meetingAt, defaultDueHour).dueAt,
            priority: x.priority ?? 'medium',
          })),
      };
    },
  };
}
