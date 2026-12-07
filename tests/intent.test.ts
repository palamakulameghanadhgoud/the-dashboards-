import { describe, expect, it, vi } from 'vitest';
import { assignmentExtractionJsonSchema, createIntentParser, resolveDueAt } from '../src/ai/intent.js';
import { LlmError, type LlmClient } from '../src/ai/llm.js';
import { silentLogger } from './fakes.js';

const NOW = new Date('2026-12-07T04:30:00.000Z');

function llmReturning(
  output: unknown | (() => never),
): LlmClient & { completeJson: ReturnType<typeof vi.fn> } {
  return {
    completeJson: vi.fn(async () => (typeof output === 'function' ? (output as () => never)() : output)),
  };
}

function extraction(overrides: Record<string, unknown> = {}) {
  return {
    intent: 'assign_task',
    assignee: { emp_id: '2041', name: null },
    title: 'Prepare the NAAC report',
    description: null,
    due_phrase: 'Friday',
    due_date: '2026-12-11',
    due_time: null,
    priority: null,
    ...overrides,
  };
}

function parser(llm: LlmClient) {
  return createIntentParser({ llm, logger: silentLogger, defaultDueHour: 17, clock: () => NOW });
}

describe('intent.parseAssignment', () => {
  it('extracts an assignment and resolves "Friday" in IST', async () => {
    const llm = llmReturning(extraction());
    const res = await parser(llm).parseAssignment('Give 2041 the NAAC report due Friday');

    expect(res).toEqual({
      ok: true,
      value: {
        assignee: { empId: '2041', name: null },
        title: 'Prepare the NAAC report',
        description: null,
        dueAt: new Date('2026-12-11T11:30:00.000Z'),
        priority: 'medium',
      },
    });
    const call = llm.completeJson.mock.calls[0]![0] as { system: string; user: string; schema: unknown };
    expect(call.system).toContain('Monday, 2026-12-07 10:00 IST');
    expect(call.user).toBe('Give 2041 the NAAC report due Friday');
    expect(call.schema).toBe(assignmentExtractionJsonSchema);
  });

  it('coerces numeric emp ids and keeps explicit priority', async () => {
    const res = await parser(
      llmReturning(extraction({ assignee: { emp_id: 2041, name: null }, priority: 'high' })),
    ).parseAssignment('Give 2041 the NAAC report due Friday, urgent');
    expect(res.ok && res.value.assignee.empId).toBe('2041');
    expect(res.ok && res.value.priority).toBe('high');
  });

  it('drops an emp id the model invented', async () => {
    const res = await parser(
      llmReturning(extraction({ assignee: { emp_id: '9999', name: 'Priya' } })),
    ).parseAssignment('Ask Priya to send the lab quotes by Friday');
    expect(res.ok && res.value.assignee).toEqual({ empId: null, name: 'Priya' });
  });

  it('fails with llm_unavailable when the LLM errors', async () => {
    const res = await parser(
      llmReturning(() => {
        throw new LlmError('timeout');
      }),
    ).parseAssignment('Give 2041 the NAAC report');
    expect(res).toMatchObject({ ok: false, reason: 'llm_unavailable' });
    expect(!res.ok && res.message).toMatch(/try again/i);
  });

  it('fails with invalid_output on schema mismatch', async () => {
    const res = await parser(llmReturning({ foo: 'bar' })).parseAssignment('Give 2041 the NAAC report');
    expect(res).toMatchObject({ ok: false, reason: 'invalid_output' });
  });

  it('rejects non-assignments', async () => {
    const res = await parser(llmReturning(extraction({ intent: 'unknown' }))).parseAssignment(
      'How is the weather?',
    );
    expect(res).toMatchObject({ ok: false, reason: 'not_an_assignment' });
  });

  it('requires an assignee and a title', async () => {
    const noOne = await parser(
      llmReturning(extraction({ assignee: { emp_id: null, name: null } })),
    ).parseAssignment('Prepare the NAAC report by Friday');
    expect(noOne).toMatchObject({ ok: false, reason: 'missing_assignee' });

    const noTitle = await parser(llmReturning(extraction({ title: '  ' }))).parseAssignment('2041 by Friday');
    expect(noTitle).toMatchObject({ ok: false, reason: 'missing_title' });
  });

  it('rejects deadlines in the past', async () => {
    const res = await parser(
      llmReturning(extraction({ due_phrase: null, due_date: '2026-12-01' })),
    ).parseAssignment('Give 2041 the NAAC report due 1st Dec');
    expect(res).toMatchObject({ ok: false, reason: 'due_in_past' });
  });

  it('short-circuits empty and oversized input without calling the LLM', async () => {
    const llm = llmReturning(extraction());
    expect(await parser(llm).parseAssignment('   ')).toMatchObject({ ok: false, reason: 'empty' });
    expect(await parser(llm).parseAssignment('x'.repeat(1001))).toMatchObject({
      ok: false,
      reason: 'too_long',
    });
    expect(llm.completeJson).not.toHaveBeenCalled();
  });

  it('allows tasks without a deadline', async () => {
    const res = await parser(llmReturning(extraction({ due_phrase: null, due_date: null }))).parseAssignment(
      'Give 2041 the NAAC report',
    );
    expect(res.ok && res.value.dueAt).toBeNull();
  });
});

describe('resolveDueAt (IST)', () => {
  const resolve = (
    due_phrase: string | null,
    due_date: string | null = null,
    due_time: string | null = null,
  ) => resolveDueAt({ due_phrase, due_date, due_time }, NOW, 17).dueAt?.toISOString() ?? null;

  it.each([
    ['Friday', '2026-12-11T11:30:00.000Z'],
    ['by Friday', '2026-12-11T11:30:00.000Z'],
    ['tomorrow', '2026-12-08T11:30:00.000Z'],
    ['tomorrow 3pm', '2026-12-08T09:30:00.000Z'],
    ['today', '2026-12-07T11:30:00.000Z'],
    ['15/12', '2026-12-15T11:30:00.000Z'],
    ['15th Dec', '2026-12-15T11:30:00.000Z'],
    ['next Monday', '2026-12-14T11:30:00.000Z'],
    ['in 3 days', '2026-12-10T11:30:00.000Z'],
  ])('%s -> %s', (phrase, expected) => {
    expect(resolve(phrase)).toBe(expected);
  });

  it('falls back to the model date when the phrase is not a date', () => {
    expect(resolve('after the audit', '2026-12-20', '10:30')).toBe('2026-12-20T05:00:00.000Z');
  });

  it('prefers the deterministic phrase over a wrong model date', () => {
    expect(resolve('Friday', '2026-12-12')).toBe('2026-12-11T11:30:00.000Z');
  });

  it('handles the IST day boundary (late evening UTC is next day in IST)', () => {
    const lateUtc = new Date('2026-12-07T20:00:00.000Z');
    const r = resolveDueAt({ due_phrase: 'tomorrow', due_date: null, due_time: null }, lateUtc, 17);
    expect(r.dueAt?.toISOString()).toBe('2026-12-09T11:30:00.000Z');
  });

  it('flags past-only deadlines', () => {
    expect(resolveDueAt({ due_phrase: 'yesterday', due_date: null, due_time: null }, NOW, 17)).toEqual({
      dueAt: null,
      inPast: true,
    });
  });
});
