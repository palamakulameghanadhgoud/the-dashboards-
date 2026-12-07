import { describe, expect, it } from 'vitest';
import { compactTaskButtons, replaceTaskButtons } from '../src/channels/telegram/keyboards.js';
import { chunk } from '../src/channels/telegram/views.js';
import { callbackData, parseCallbackData } from '../src/utils/callback-data.js';

describe('callback data', () => {
  it('round-trips and stays within Telegram’s 64-byte limit', () => {
    const samples = [
      callbackData.task('done', 1234567),
      callbackData.assignConfirm('AbCdEfGhIjKl'),
      callbackData.assignCancel('AbCdEfGhIjKl'),
      callbackData.assignPick('AbCdEfGhIjKl', 'EMP-12345'),
    ];
    for (const s of samples) expect(Buffer.byteLength(s)).toBeLessThanOrEqual(64);
    expect(parseCallbackData(samples[0]!)).toEqual({ kind: 'task', action: 'done', taskId: 1234567 });
    expect(parseCallbackData(samples[3]!)).toEqual({
      kind: 'assign_pick',
      draftId: 'AbCdEfGhIjKl',
      empId: 'EMP-12345',
    });
  });

  it('rejects malformed data', () => {
    expect(parseCallbackData('tk:delete:1')).toBeNull();
    expect(parseCallbackData('as:ok:short')).toBeNull();
    expect(parseCallbackData('tk:ack:1; DROP')).toBeNull();
  });
});

describe('replaceTaskButtons', () => {
  const row = (id: number, status: 'open' | 'ack') =>
    compactTaskButtons({ id, status }).map((b) => ({ text: b.text, callback_data: b.data }));

  it('updates only the row of the changed task and drops it when closed', () => {
    const markup = { inline_keyboard: [row(1, 'open'), row(2, 'open')] };
    const acked = replaceTaskButtons(markup, { id: 1, status: 'ack' }).inline_keyboard;
    expect(acked[0]!.map((b) => b.text)).toEqual(['#1 🆘', '#1 ✅']);
    expect(acked[1]).toEqual(markup.inline_keyboard[1]);

    const done = replaceTaskButtons(markup, { id: 2, status: 'done' }).inline_keyboard;
    expect(done).toHaveLength(1);
  });
});

describe('chunk', () => {
  it('splits long output under the limit', () => {
    const parts = Array.from({ length: 10 }, (_, i) => `${i}`.repeat(30));
    const chunks = chunk(parts, '\n\n', 100);
    expect(chunks.every((c) => c.length <= 100)).toBe(true);
    expect(chunks.join('\n\n')).toBe(parts.join('\n\n'));
  });
});
