import { readFileSync } from 'node:fs';
import type { Priority } from '@prisma/client';
import { z } from 'zod';
import { MAX_TASK_TITLE_LENGTH } from '../config/constants.js';
import { describeNowForPrompt } from '../utils/dates.js';
import type { Logger } from '../utils/logger.js';
import { resolveDueAt } from './intent.js';
import type { JsonSchema, LlmClient } from './llm.js';

export const MAX_INTAKE_TEXT_LENGTH = 12_000;
export const MAX_ACTION_ITEMS = 20;

const text = (max: number) =>
  z
    .union([z.string(), z.number()])
    .nullable()
    .optional()
    .transform((v) => {
      const t = v === null || v === undefined ? '' : String(v).trim();
      return t ? t.slice(0, max) : null;
    });

const itemSchema = z.object({
  title: text(MAX_TASK_TITLE_LENGTH),
  description: text(2000),
  assignee_name: text(100),
  assignee_emp_id: text(32),
  department_hint: text(100),
  due_phrase: text(100),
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

export const actionItemsSchema = z.object({
  summary: text(500),
  items: z.array(itemSchema).max(50),
});

const nullable = (type: string, extra: Record<string, unknown> = {}) => ({
  anyOf: [{ type, ...extra }, { type: 'null' }],
});

export const actionItemsJsonSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'items'],
  properties: {
    summary: nullable('string'),
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'title',
          'description',
          'assignee_name',
          'assignee_emp_id',
          'department_hint',
          'due_phrase',
          'due_date',
          'due_time',
          'priority',
        ],
        properties: {
          title: { type: 'string' },
          description: nullable('string'),
          assignee_name: nullable('string'),
          assignee_emp_id: nullable('string'),
          department_hint: nullable('string'),
          due_phrase: nullable('string'),
          due_date: nullable('string', { description: 'YYYY-MM-DD' }),
          due_time: nullable('string', { description: 'HH:MM, 24-hour' }),
          priority: {
            anyOf: [{ type: 'string', enum: ['low', 'medium', 'high', 'critical'] }, { type: 'null' }],
          },
        },
      },
    },
  },
};

export interface ExtractedActionItem {
  title: string;
  description: string | null;
  assigneeName: string | null;
  assigneeEmpId: string | null;
  departmentHint: string | null;
  duePhrase: string | null;
  dueAt: Date | null;
  priority: Priority;
}

export interface ActionItemExtraction {
  summary: string | null;
  items: ExtractedActionItem[];
}

export class ActionItemExtractionError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'ActionItemExtractionError';
  }
}

const promptTemplate = readFileSync(new URL('./prompts/action-items.md', import.meta.url), 'utf8');

export interface ActionItemExtractorDeps {
  llm: LlmClient;
  logger: Logger;
  defaultDueHour: number;
  clock?: () => Date;
}

export type ActionItemExtractor = ReturnType<typeof createActionItemExtractor>;

export function createActionItemExtractor({
  llm,
  logger,
  defaultDueHour,
  clock = () => new Date(),
}: ActionItemExtractorDeps) {
  return {
    async extract(rawText: string): Promise<ActionItemExtraction> {
      const input = rawText.trim();
      if (!input) return { summary: null, items: [] };
      if (input.length > MAX_INTAKE_TEXT_LENGTH) {
        throw new ActionItemExtractionError('message too long to extract', false);
      }
      const now = clock();
      let raw: unknown;
      try {
        raw = await llm.completeJson({
          system: promptTemplate.replace('{{NOW}}', describeNowForPrompt(now)),
          user: input,
          schema: actionItemsJsonSchema,
          maxTokens: 8000,
        });
      } catch (err) {
        throw new ActionItemExtractionError('llm call failed', true, { cause: err });
      }
      const parsed = actionItemsSchema.safeParse(raw);
      if (!parsed.success) {
        logger.warn({ issues: parsed.error.issues }, 'action items: schema validation failed');
        throw new ActionItemExtractionError('llm output failed validation', true);
      }

      const items: ExtractedActionItem[] = [];
      for (const x of parsed.data.items) {
        if (!x.title) continue;
        const empId = x.assignee_emp_id && input.includes(x.assignee_emp_id) ? x.assignee_emp_id : null;
        const { dueAt } = resolveDueAt(x, now, defaultDueHour);
        items.push({
          title: x.title,
          description: x.description,
          assigneeName: x.assignee_name,
          assigneeEmpId: empId,
          departmentHint: x.department_hint,
          duePhrase: x.due_phrase,
          dueAt,
          priority: x.priority ?? 'medium',
        });
        if (items.length >= MAX_ACTION_ITEMS) break;
      }
      return { summary: parsed.data.summary, items };
    },
  };
}
