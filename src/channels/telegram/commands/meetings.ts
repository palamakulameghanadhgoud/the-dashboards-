import type { Composer } from 'grammy';
import { InlineKeyboard } from 'grammy';
import { DateTime } from 'luxon';
import { can, Permission } from '../../../auth/rbac.js';
import { IST_ZONE } from '../../../config/timezone.js';
import { callbackData, parseCallbackData } from '../../../utils/callback-data.js';
import { escapeHtml, truncate } from '../../../utils/format.js';
import type { BotContext } from '../context.js';
import type { BotDeps } from '../deps.js';
import { requirePermission } from '../guards.js';

const HOW_TO = [
  'Now send the meeting as <b>voice notes</b> (record in parts if it is long — each part up to 20 MB) or <b>audio files</b>, and/or type notes.',
  'Send /done when the meeting is over and I will draft the minutes. /cancel stops without drafting.',
].join('\n');

export function registerMeetingHandlers(bot: Composer<BotContext>, deps: BotDeps): void {
  bot.command('minutes', async (ctx) => {
    const actor = requirePermission(ctx, Permission.MeetingRecord);
    const meetings = await deps.meetings.capturable(actor);
    const kb = new InlineKeyboard();
    for (const m of meetings) {
      const when = DateTime.fromJSDate(m.scheduledAt, { zone: IST_ZONE }).toFormat('d LLL h:mm a');
      kb.text(truncate(`${when} · ${m.title ?? m.series.name}`, 60), callbackData.meetingCapture(m.id)).row();
    }
    kb.text('🆕 New meeting now', callbackData.meetingNew());
    await ctx.reply(meetings.length ? '🗓️ Which meeting are you recording?' : '🗓️ No meeting is scheduled around now. Start a new one?', {
      reply_markup: kb,
    });
  });

  bot.callbackQuery(/^mt:/, async (ctx) => {
    const actor = requirePermission(ctx, Permission.MeetingRecord);
    const payload = parseCallbackData(ctx.callbackQuery.data);
    let meetingId: number;
    if (payload?.kind === 'meeting_new') meetingId = (await deps.meetings.createAdhoc(actor)).id;
    else if (payload?.kind === 'meeting_capture') meetingId = payload.meetingId;
    else {
      await ctx.answerCallbackQuery({ text: 'Unknown action.' });
      return;
    }
    const m = await deps.meetings.beginCapture(actor, meetingId);
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      [`🔴 <b>Recording minutes for: ${escapeHtml(deps.meetings.titleOf(m))}</b>`, m.audioFileIds.length ? `${m.audioFileIds.length} part(s) already saved.` : null, '', HOW_TO]
        .filter((l) => l !== null)
        .join('\n'),
      { parse_mode: 'HTML' },
    );
  });

  bot.on(['message:voice', 'message:audio', 'message:text'], async (ctx, next) => {
    const actor = ctx.actor;
    if (!actor || !can(actor, Permission.MeetingRecord)) return next();
    const meetingId = await deps.meetings.capturing(actor);
    if (meetingId === null) return next();

    const text = ctx.message.text?.trim();
    if (text?.startsWith('/')) {
      const cmd = text.split(/[\s@]/)[0];
      if (cmd === '/done') {
        await deps.meetings.endCapture(actor);
        await deps.meetings.startProcessing(actor, meetingId, 'telegram');
        await ctx.reply('⏳ Drafting the minutes now. The PA will get them to review on the dashboard shortly.');
        return;
      }
      if (cmd === '/cancel') {
        await deps.meetings.endCapture(actor);
        await ctx.reply('⏹️ Stopped recording. What was saved stays on the meeting; nothing was drafted.');
        return;
      }
      return next();
    }

    const media = ctx.message.voice ?? ctx.message.audio;
    if (media) {
      const m = await deps.meetings.addAudio(actor, meetingId, `tg:${media.file_id}`, 'telegram');
      await deps.meetings.touchCapture(actor, meetingId);
      await ctx.reply(`🎙️ Part ${m.audioFileIds.length} saved. Send more, or /done to draft the minutes.`, {
        reply_parameters: { message_id: ctx.message.message_id },
      });
      return;
    }
    if (text) {
      await deps.meetings.addNotes(actor, meetingId, text, 'telegram');
      await deps.meetings.touchCapture(actor, meetingId);
      await ctx.reply('📝 Noted. /done when finished.');
      return;
    }
    return next();
  });
}

