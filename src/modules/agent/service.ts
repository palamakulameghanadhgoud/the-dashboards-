import { randomBytes } from 'node:crypto';
import type { Employee, Priority } from '@prisma/client';
import { z } from 'zod';
import type { JsonSchema, LlmClient } from '../../ai/llm.js';
import { assertCan, Permission, type Actor } from '../../auth/rbac.js';
import type { Db } from '../../db/prisma.js';
import type { KeyValueStore } from '../../db/redis.js';
import { describeNowForPrompt, formatIst, istDateTimeToDate } from '../../utils/dates.js';
import { AppError, ConflictError, ForbiddenError, ValidationError } from '../../utils/errors.js';
import type { Logger } from '../../utils/logger.js';
import type { CallService } from '../calls/service.js';
import { resolveRecipients, type RecipientQuery, isHod } from '../contacts/recipients.js';
import type { ContactsService } from '../contacts/service.js';
import type { EmployeeService } from '../employees/service.js';
import type { TaskService } from '../tasks/service.js';

const PLAN_TTL_SECONDS = 30 * 60;
const MAX_COMMAND = 2000;
const MAX_ACTIONS = 8;
const MAX_TASK_CONTEXT = 80;

export type AgentActionKind = 'message' | 'call' | 'create_task' | 'remind';

export interface AgentAction extends RecipientQuery {
  kind: AgentActionKind;
  text: string;
  description: string | null;
  dueAt: string | null;
  priority: Priority;
  taskIds: number[];
}

export interface AgentActionPreview {
  index: number;
  kind: AgentActionKind;
  title: string;
  detail: string;
  recipients: { empId: string; name: string; department: string | null }[];
  warning: string | null;
}

export interface AgentPlan {
  planId: string | null;
  reply: string;
  actions: AgentActionPreview[];
}

export interface AgentRunResult {
  index: number;
  kind: AgentActionKind;
  ok: boolean;
  summary: string;
}

const SYSTEM_PROMPT = `You are the AI assistant of the Principal's office at KLH (KL Deemed to be University), Aziznagar campus.
The Principal or the PA gives you a command in plain words (English, Telugu or Hindi mixed is fine).
Turn it into a short reply plus a list of actions for the office to confirm. Never invent people: only use employee IDs from the staff list.

Action kinds:
- "message": a Telegram message. "text" is the message exactly as it should be sent (polite, short, signed as the Principal's office is not needed).
- "call": an automated phone call that plays the office's fixed recorded message (asking them to come to the Principal's office). Nothing in the call changes per request. "text" is only a short reason kept in the call log and sent with the Telegram notice, e.g. "the NAAC criterion 3 report" or "today's HoDs meeting". Max 15 words.
- "create_task": assign a task. "text" is the task title (imperative, max 15 words), "description" optional, due_date/due_time if a deadline was given, priority.
- "remind": nudge people about existing tasks. Put the task numbers in task_ids and an optional short note in "text".

Choosing people: put specific people in emp_ids. For a whole department use departments (exact department names from the list). Set hods_only=true for "HoDs"/"heads". Set all_staff=true only for "everyone"/"all staff".
If a name matches several people and the command does not make it clear, do NOT guess: return no action for it and ask in the reply which one (mention their departments).
Questions about the data (who is overdue, how many tasks, etc.) are answered in "reply" with no actions, using the task list given.
Keep "reply" to 1-3 short sentences. Use Indian date style when mentioning dates.`;

const nullable = (type: string, extra: Record<string, unknown> = {}) => ({ anyOf: [{ type, ...extra }, { type: 'null' }] });

const PLAN_SCHEMA: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['reply', 'actions'],
  properties: {
    reply: { type: 'string' },
    actions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'emp_ids', 'departments', 'hods_only', 'all_staff', 'text', 'description', 'due_date', 'due_time', 'priority', 'task_ids'],
        properties: {
          kind: { type: 'string', enum: ['message', 'call', 'create_task', 'remind'] },
          emp_ids: { type: 'array', items: { type: 'string' } },
          departments: { type: 'array', items: { type: 'string' } },
          hods_only: { type: 'boolean' },
          all_staff: { type: 'boolean' },
          text: { type: 'string' },
          description: nullable('string'),
          due_date: nullable('string', { description: 'YYYY-MM-DD' }),
          due_time: nullable('string', { description: 'HH:MM 24h' }),
          priority: nullable('string', { enum: ['low', 'medium', 'high', 'critical'] }),
          task_ids: { type: 'array', items: { type: 'integer' } },
        },
      },
    },
  },
};

const planOutput = z.object({
  reply: z.string().catch(''),
  actions: z
    .array(
      z.object({
        kind: z.enum(['message', 'call', 'create_task', 'remind']),
        emp_ids: z.array(z.string()).catch([]),
        departments: z.array(z.string()).catch([]),
        hods_only: z.boolean().catch(false),
        all_staff: z.boolean().catch(false),
        text: z.string().catch(''),
        description: z.string().nullable().catch(null),
        due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().catch(null),
        due_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().catch(null),
        priority: z.enum(['low', 'medium', 'high', 'critical']).nullable().catch(null),
        task_ids: z.array(z.number().int().positive()).catch([]),
      }),
    )
    .catch([]),
});

export interface AgentServiceDeps {
  db: Db;
  kv: KeyValueStore;
  llm: LlmClient;
  llmConfigured: boolean;
  employees: EmployeeService;
  tasks: TaskService;
  contacts: ContactsService;
  calls: CallService;
  defaultDueHour: number;
  logger: Logger;
  clock?: () => Date;
}

const planKey = (id: string) => `agent:plan:${id}`;
const list = (names: string[], max = 6) => (names.length <= max ? names.join(', ') : `${names.slice(0, max).join(', ')} +${names.length - max} more`);

export function createAgentService(deps: AgentServiceDeps) {
  const { db, kv, llm, employees, tasks, contacts, calls, logger } = deps;
  const clock = deps.clock ?? (() => new Date());

  async function context(actor: Actor, staff: Employee[]): Promise<string> {
    const now = clock();
    const open = await db.task.findMany({
      where: { status: { in: ['open', 'ack', 'in_progress', 'blocked'] } },
      include: { assignee: true },
      orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }],
      take: MAX_TASK_CONTEXT,
    });
    const departments = [...new Set(staff.map((e) => e.department).filter((d): d is string => !!d))].sort();
    return [
      `Now: ${describeNowForPrompt(now)}. You are acting for ${actor.empId}.`,
      `Departments: ${departments.join('; ')}`,
      'Staff (emp_id | name | department | designation | role | HoD | on Telegram):',
      ...staff.map((e) => `${e.empId} | ${e.name} | ${e.department ?? '-'} | ${e.designation ?? '-'} | ${e.role} | ${isHod(e) ? 'HoD' : ''} | ${e.telegramChatId ? 'yes' : 'no'}`),
      `Open tasks (first ${MAX_TASK_CONTEXT} by deadline): #id | title | assignee | department | due | status`,
      ...open.map(
        (t) =>
          `#${t.id} | ${t.title} | ${t.assignee.name} (${t.assigneeEmpId}) | ${t.assignee.department ?? '-'} | ${t.dueAt ? formatIst(t.dueAt) + (t.dueAt < now ? ' OVERDUE' : '') : 'no deadline'} | ${t.status}`,
      ),
    ].join('\n');
  }

  function preview(action: AgentAction, index: number, staff: Employee[], actor: Actor): AgentActionPreview {
    const people = action.kind === 'remind' ? [] : resolveRecipients(staff, action, actor.empId);
    const recipients = people.map((e) => ({ empId: e.empId, name: e.name, department: e.department }));
    const names = list(people.map((e) => e.name));
    let warning: string | null = null;
    if (action.kind !== 'remind' && people.length === 0) warning = 'Nobody matched. This step will be skipped.';
    if (action.kind === 'message' || action.kind === 'call') {
      const offline = people.filter((e) => !e.telegramChatId).length;
      if (action.kind === 'message' && offline > 0) warning = `${offline} of them are not on Telegram yet and won’t get it.`;
      if (action.kind === 'call' && !calls.live) warning = 'Calls are in test mode: no phone will actually ring.';
    }
    switch (action.kind) {
      case 'message':
        return { index, kind: action.kind, title: `💬 Message ${people.length} ${people.length === 1 ? 'person' : 'people'}`, detail: `“${action.text}” → ${names}`, recipients, warning };
      case 'call':
        return { index, kind: action.kind, title: `📞 Call ${people.length} ${people.length === 1 ? 'person' : 'people'}`, detail: `Plays the recorded message${action.text ? ` (reason: ${action.text})` : ''} → ${names}`, recipients, warning };
      case 'create_task':
        return {
          index,
          kind: action.kind,
          title: `📌 Assign task to ${people.length} ${people.length === 1 ? 'person' : 'people'}`,
          detail: `“${action.text}”${action.dueAt ? ` · due ${formatIst(new Date(action.dueAt))}` : ''} · ${action.priority} → ${names}`,
          recipients,
          warning,
        };
      case 'remind':
        return { index, kind: action.kind, title: `⏰ Remind about ${action.taskIds.length} task${action.taskIds.length === 1 ? '' : 's'}`, detail: `Tasks ${action.taskIds.map((i) => `#${i}`).join(', ')}${action.text ? ` · “${action.text}”` : ''}`, recipients, warning: action.taskIds.length === 0 ? 'No task numbers were given.' : null };
    }
  }

  return {
    available: deps.llmConfigured,

    async plan(actor: Actor, command: string): Promise<AgentPlan> {
      assertCan(actor, Permission.AgentUse);
      const text = command.trim().slice(0, MAX_COMMAND);
      if (!text) throw new ValidationError('empty', 'Type or say what you want done.');
      if (!deps.llmConfigured) throw new ValidationError('no llm', 'The AI is not set up (ANTHROPIC_API_KEY is missing).');
      const staff = await employees.listActive();
      let raw: unknown;
      try {
        raw = await llm.completeJson({ system: SYSTEM_PROMPT, user: `${await context(actor, staff)}\n\nCommand: ${text}`, schema: PLAN_SCHEMA, maxTokens: 3000 });
      } catch (err) {
        logger.warn({ err }, 'agent plan failed');
        throw new ValidationError('llm failed', 'The AI could not understand that right now. Please try again or rephrase.');
      }
      const parsed = planOutput.parse(raw);
      const known = new Set(staff.map((e) => e.empId));
      const actions: AgentAction[] = parsed.actions.slice(0, MAX_ACTIONS).map((a) => ({
        kind: a.kind,
        empIds: a.emp_ids.filter((id) => known.has(id)),
        departments: a.departments,
        hodsOnly: a.hods_only,
        allStaff: a.all_staff,
        text: a.text.trim().slice(0, a.kind === 'call' ? 160 : 1500),
        description: a.description?.trim() || null,
        dueAt: a.due_date ? (istDateTimeToDate(a.due_date, a.due_time, deps.defaultDueHour)?.toISOString() ?? null) : null,
        priority: a.priority ?? 'medium',
        taskIds: a.task_ids,
      }));
      const previews = actions.map((a, i) => preview(a, i, staff, actor));
      let planId: string | null = null;
      if (actions.length > 0) {
        planId = randomBytes(9).toString('base64url');
        await kv.set(planKey(planId), JSON.stringify({ empId: actor.empId, command: text, actions }), PLAN_TTL_SECONDS);
      }
      await db.auditLog.create({
        data: { actorEmpId: actor.empId, action: 'agent.planned', entity: 'agent', entityId: planId ?? 'answer', after: { command: text.slice(0, 500), actions: actions.length }, channel: 'dashboard' },
      });
      return { planId, reply: parsed.reply.trim() || (actions.length ? 'Here is what I will do. Please confirm.' : 'I could not find anything to do.'), actions: previews };
    },

    async run(actor: Actor, planId: string, only: number[] | null, channel: 'dashboard' | 'telegram' = 'dashboard'): Promise<AgentRunResult[]> {
      assertCan(actor, Permission.AgentUse);
      const raw = await kv.getDel(planKey(planId));
      if (!raw) throw new ConflictError('plan gone', 'This plan has expired or was already carried out. Ask again.');
      const stored = JSON.parse(raw) as { empId: string; actions: AgentAction[] };
      if (stored.empId !== actor.empId) throw new ForbiddenError('not your plan');
      const staff = await employees.listActive();
      const results: AgentRunResult[] = [];
      for (const [index, a] of stored.actions.entries()) {
        if (only && !only.includes(index)) continue;
        try {
          switch (a.kind) {
            case 'message': {
              const r = await contacts.message(actor, a, a.text, channel);
              results.push({ index, kind: a.kind, ok: true, summary: `Message sent to ${r.delivered.length}${r.notLinked.length ? `; ${r.notLinked.length} not on Telegram (${list(r.notLinked.map((e) => e.name), 4)})` : ''}.` });
              break;
            }
            case 'call': {
              const r = await calls.place(actor, { ...a, reason: a.text, taskId: a.taskIds[0] ?? null });
              results.push({ index, kind: a.kind, ok: true, summary: `${r.live ? 'Calling' : 'Test calls for'} ${r.calls.length} ${r.calls.length === 1 ? 'person' : 'people'}${r.skipped.length ? `; skipped ${r.skipped.length} without a mobile number` : ''}.` });
              break;
            }
            case 'create_task': {
              const people = resolveRecipients(staff, a, actor.empId);
              if (people.length === 0) throw new ValidationError('nobody', 'Nobody matched.');
              let made = 0;
              for (const e of people) {
                const r = await tasks.createDirect(
                  actor,
                  {
                    title: a.text,
                    description: a.description,
                    assigneeEmpId: e.empId,
                    priority: a.priority,
                    dueAt: a.dueAt ? new Date(a.dueAt) : null,
                    requestId: `agent-${planId}-${index}-${e.empId}`,
                    sharedWith: people.length > 1 ? people.filter((p) => p.empId !== e.empId).map((p) => p.name) : undefined,
                  },
                  channel,
                );
                if (r.kind === 'created') made++;
              }
              results.push({ index, kind: a.kind, ok: true, summary: `Task assigned to ${made} ${made === 1 ? 'person' : 'people'}.` });
              break;
            }
            case 'remind': {
              let sent = 0;
              for (const id of a.taskIds) {
                const r = await tasks.nudge(actor, id, a.text || null).catch(() => ({ delivered: false }));
                if (r.delivered) sent++;
              }
              results.push({ index, kind: a.kind, ok: true, summary: `Reminded ${sent} of ${a.taskIds.length} task${a.taskIds.length === 1 ? '' : 's'}.` });
              break;
            }
          }
        } catch (err) {
          results.push({ index, kind: a.kind, ok: false, summary: err instanceof AppError ? err.userMessage : 'This step failed.' });
          if (!(err instanceof AppError)) logger.error({ err, planId, index }, 'agent action failed');
        }
      }
      return results;
    },

    async discard(actor: Actor, planId: string): Promise<void> {
      const raw = await kv.get(planKey(planId));
      if (raw && (JSON.parse(raw) as { empId: string }).empId === actor.empId) await kv.del(planKey(planId));
    },
  };
}

export type AgentService = ReturnType<typeof createAgentService>;
