import type { Composer } from 'grammy';
import { can, Permission } from '../../../auth/rbac.js';
import { escapeHtml } from '../../../utils/format.js';
import type { BotContext } from '../context.js';
import type { BotDeps } from '../deps.js';
import { requireActor, requirePermission } from '../guards.js';

export async function handleIntakeText(ctx: BotContext, deps: BotDeps, text: string): Promise<void> {
  const actor = requirePermission(ctx, Permission.IntakeSubmit);
  const result = await deps.intake.submitFromTelegram(actor, {
    chatId: BigInt(ctx.chat!.id),
    messageId: ctx.message!.message_id,
    kind: 'text',
    text,
  });
  if (result.kind === 'duplicate') return;
  await ctx.reply('📝 Got it. Sending this to the PA to verify and assign…');
}

export function registerIntakeHandlers(bot: Composer<BotContext>, deps: BotDeps): void {
  bot.on(['message:voice', 'message:audio'], async (ctx) => {
    const actor = requireActor(ctx);
    if (!can(actor, Permission.IntakeSubmit)) {
      await ctx.reply('Voice notes are only used for instructions from the Principal’s office. Send /help to see what you can do.');
      return;
    }
    const media = ctx.message.voice ?? ctx.message.audio;
    if (!media) return;
    const result = await deps.intake.submitFromTelegram(actor, {
      chatId: BigInt(ctx.chat.id),
      messageId: ctx.message.message_id,
      kind: 'voice',
      fileId: media.file_id,
      durationSec: media.duration,
    });
    if (result.kind === 'duplicate') return;
    await ctx.reply('🎙️ Got it. Transcribing and sending the action items to the PA for review…', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
  });

  bot.command('dashboard', async (ctx) => {
    const actor = requirePermission(ctx, Permission.DashboardView);
    const link = await deps.dashboardAuth.createLoginLink(actor);
    const https = link.startsWith('https://');
    await ctx.reply(
      [
        '🔐 <b>Your dashboard sign-in link</b>',
        `Valid for ${deps.dashboardAuth.loginLinkTtlMinutes} minutes and works once. Do not forward it.`,
        '',
        https ? null : escapeHtml(link),
      ]
        .filter((l): l is string => l !== null)
        .join('\n'),
      {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...(https ? { reply_markup: { inline_keyboard: [[{ text: 'Open dashboard', url: link }]] } } : {}),
      },
    );
  });
}
