import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { MAX_ASSIGN_TEXT_LENGTH, MAX_TASK_TITLE_LENGTH } from '../config/constants.js';
import type { ParsedAssignment } from '../modules/tasks/types.js';
import { describeNowForPrompt, istDateTimeToDate, resolveDuePhrase } from '../utils/dates.js';
import type { Logger } from '../utils/logger.js';
import type { JsonSchema, LlmClient } from './llm.js';

const nullableTrimmed = (max: number) =>
  z
    .string()
    .nullable()
    .optional()
    .transform((v) => {
      const t = v?.trim();
      return t ? t.slice(0, max) : null;
    });

export const assignmentExtractionSchema = z.object({
  intent: z.enum(['assign_task', 'unknown']),
  assignee: z
    .object({
      emp_id: z
        .union([z.string(), z.number()])
        .nullable()
        .optional()
        .transform((v) => (v === null || v === undefined ? null : String(v).trim() || null)),
      name: nullableTrimmed(100),
    })
    .default({ emp_id: null, name: null }),
  title: nullableTrimmed(MAX_TASK_TITLE_LENGTH),
  description: nullableTrimmed(2000),
  due_phrase: nullableTrimmed(100),
  due_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional()
    .catch(null),
  due_time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .optional()
    .catch(null),
  priority: z.enum(['low', 'medium', 'high', 'critical']).nullable().optional().catch(null),
});

export type AssignmentExtraction = z.infer<typeof assignmentExtractionSchema>;

const nullable = (type: string, extra: Record<string, unknown> = {}) => ({
  anyOf: [{ type, ...extra }, { type: 'null' }],
});

export const assignmentExtractionJsonSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['intent', 'assignee', 'title', 'description', 'due_phrase', 'due_date', 'due_time', 'priority'],
  properties: {
    intent: { type: 'string', enum: ['assign_task', 'unknown'] },
    assignee: {
      type: 'object',
      additionalProperties: false,
      required: ['emp_id', 'name'],
      properties: { emp_id: nullable('string'), name: nullable('string') },
    },
    title: nullable('string'),
    description: nullable('string'),
    due_phrase: nullable('string'),
    due_date: nullable('string', { description: 'YYYY-MM-DD' }),
    due_time: nullable('string', { description: 'HH:MM, 24-hour' }),
    priority: { anyOf: [{ type: 'string', enum: ['low', 'medium', 'high', 'critical'] }, { type: 'null' }] },
  },
};

export type IntentFailureReason =
  | 'empty'
  | 'too_long'
  | 'llm_unavailable'
  | 'invalid_output'
  | 'not_an_assignment'
  | 'missing_assignee'
  | 'missing_title'
  | 'due_in_past';

export type AssignmentIntentResult =
  { ok: true; value: ParsedAssignment } | { ok: false; reason: IntentFailureReason; message: string };

const USAGE_HINT = 'Example: /assign Give 2041 the NAAC report due Friday';

const FAILURE_MESSAGES: Record<IntentFailureReason, string> = {
  empty: `Tell me what to assign. ${USAGE_HINT}`,
  too_long: `That is too long. Keep the instruction under ${MAX_ASSIGN_TEXT_LENGTH} characters.`,
  llm_unavailable: `I couldn't reach the language service just now. Please try again in a minute. ${USAGE_HINT}`,
  invalid_output: `I couldn't understand that instruction. Please rephrase. ${USAGE_HINT}`,
  not_an_assignment: `That doesn't look like a task assignment. ${USAGE_HINT}`,
  missing_assignee: `Who should do this? Mention an employee ID or name. ${USAGE_HINT}`,
  missing_title: `What is the task? ${USAGE_HINT}`,
  due_in_past: 'That deadline is already in the past. Please give a future date.',
};

function fail(reason: IntentFailureReason): AssignmentIntentResult {
  return { ok: false, reason, message: FAILURE_MESSAGES[reason] };
}

const promptTemplate = readFileSync(new URL('./prompts/intent.md', import.meta.url), 'utf8');

export interface IntentParserDeps {
  llm: LlmClient;
  logger: Logger;
  defaultDueHour: number;
  clock?: () => Date;
}

export type IntentParser = ReturnType<typeof createIntentParser>;

export function resolveDueAt(
  extraction: Pick<AssignmentExtraction, 'due_phrase' | 'due_date' | 'due_time'>,
  now: Date,
  defaultDueHour: number,
): { dueAt: Date | null; inPast: boolean } {
  const fromPhrase = extraction.due_phrase
    ? resolveDuePhrase(extraction.due_phrase, now, defaultDueHour)
    : null;
  const fromModel = extraction.due_date
    ? istDateTimeToDate(extraction.due_date, extraction.due_time ?? null, defaultDueHour)
    : null;

  const candidates = [fromPhrase, fromModel].filter((d): d is Date => d !== null);
  if (candidates.length === 0) return { dueAt: null, inPast: false };
  const future = candidates.find((d) => d.getTime() > now.getTime());
  return future ? { dueAt: future, inPast: false } : { dueAt: null, inPast: true };
}

export function createIntentParser({
  llm,
  logger,
  defaultDueHour,
  clock = () => new Date(),
}: IntentParserDeps) {
  return {
    async parseAssignment(rawText: string): Promise<AssignmentIntentResult> {
      const text = rawText.trim();
      if (!text) return fail('empty');
      if (text.length > MAX_ASSIGN_TEXT_LENGTH) return fail('too_long');

      const now = clock();
      let raw: unknown;
      try {
        raw = await llm.completeJson({
          system: promptTemplate.replace('{{NOW}}', describeNowForPrompt(now)),
          user: text,
          schema: assignmentExtractionJsonSchema,
        });
      } catch (err) {
        logger.warn({ err }, 'intent extraction: llm call failed');
        return fail('llm_unavailable');
      }

      const parsed = assignmentExtractionSchema.safeParse(raw);
      if (!parsed.success) {
        logger.warn({ issues: parsed.error.issues }, 'intent extraction: schema validation failed');
        return fail('invalid_output');
      }
      const x = parsed.data;
      if (x.assignee.emp_id && !text.includes(x.assignee.emp_id)) x.assignee.emp_id = null;
      if (x.intent !== 'assign_task') return fail('not_an_assignment');
      if (!x.assignee.emp_id && !x.assignee.name) return fail('missing_assignee');
      if (!x.title) return fail('missing_title');

      const { dueAt, inPast } = resolveDueAt(x, now, defaultDueHour);
      if (inPast) return fail('due_in_past');

      return {
        ok: true,
        value: {
          assignee: { empId: x.assignee.emp_id, name: x.assignee.name },
          title: x.title,
          description: x.description,
          dueAt,
          priority: x.priority ?? 'medium',
        },
      };
    },
  };
}
