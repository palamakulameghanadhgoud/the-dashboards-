import type { Composer } from 'grammy';
import { can, Permission } from '../../../auth/rbac.js';
import { handleAssignText } from './assign.js';
import { handleIntakeText } from './intake.js';
import type { BotContext } from '../context.js';
import type { BotDeps } from '../deps.js';
import { toInlineKeyboard } from '../keyboards.js';
import { escapeHtml } from '../../../utils/format.js';
import { helpText, linkedWelcome } from '../views.js';

const EMP_ID_RE = /^[A-Za-z0-9_.-]{1,32}$/;
const REMOVE_KEYBOARD = { remove_keyboard: true } as const;

const CODE_RE = /^\d{6}$/;
const OFFICE = 'the Principal’s office';

async function beginLink(ctx: BotContext, deps: BotDeps, empId: string): Promise<void> {
  if (!EMP_ID_RE.test(empId)) {
    await ctx.reply('That does not look like an employee ID. Please send just your ID, e.g. 2041.');
    return;
  }
  const result = await deps.employees.beginLink(BigInt(ctx.chat!.id), empId);
  switch (result.kind) {
    case 'already_linked':
      await ctx.reply(linkedWelcome(result.employee), { parse_mode: 'HTML', reply_markup: REMOVE_KEYBOARD });
      return;
    case 'locked':
      await ctx.reply(`Too many failed attempts. Please try again in an hour or contact ${OFFICE}.`);
      return;
    case 'not_found':
      await ctx.reply(`We couldn't find an active employee with ID ${empId}. Check the ID, or contact ${OFFICE}.`);
      return;
    case 'no_email':
      await ctx.reply(`There is no college email on record for ID ${empId}, so we can't send you a code. Please ask ${OFFICE} to add your @klh.edu.in or @kluniversity.in email.`);
      return;
    case 'emp_linked_elsewhere':
      await ctx.reply(`This employee ID is already linked to another Telegram account. Please contact ${OFFICE} to reset it.`);
      return;
    case 'rate_limited':
      await ctx.reply('We have already sent several codes in the last hour. Please check your email (and the spam folder) or try again later.');
      return;
    case 'code_sent':
      await ctx.reply(
        result.delivered
          ? `📧 We emailed a 6-digit code to <b>${escapeHtml(result.maskedEmail)}</b>.
Type the code here to link your account (valid for 10 minutes).`
          : `We tried to email a code to <b>${escapeHtml(result.maskedEmail)}</b> but the email could not be sent right now. Please try again in a few minutes or contact ${OFFICE}.`,
        { parse_mode: 'HTML', reply_markup: REMOVE_KEYBOARD },
      );
  }
}

async function verifyCode(ctx: BotContext, deps: BotDeps, code: string): Promise<void> {
  const result = await deps.employees.verifyCode(BigInt(ctx.chat!.id), code, 'telegram');
  switch (result.kind) {
    case 'linked':
    case 'already_linked': {
      await ctx.reply(linkedWelcome(result.employee), { parse_mode: 'HTML', reply_markup: REMOVE_KEYBOARD });
      if (result.kind !== 'linked') return;
      const { total, messages } = await deps.tasks.catchUpMessages(result.employee);
      if (total === 0) return;
      await ctx.reply(`📬 You have <b>${total}</b> open task${total === 1 ? '' : 's'} assigned to you:`, { parse_mode: 'HTML' });
      for (const m of messages) {
        await ctx.reply(m.text, { parse_mode: 'HTML', ...(m.buttons?.length ? { reply_markup: toInlineKeyboard(m.buttons) } : {}) });
      }
      if (total > messages.length) await ctx.reply(`…and ${total - messages.length} more. Send /mytasks to see them all.`);
      return;
    }
    case 'no_pending_request':
      await ctx.reply('That code has expired. Please send your employee ID again to get a new one.');
      return;
    case 'verification_failed':
      await ctx.reply(`That code is not right. ${result.attemptsLeft} attempt(s) left.`);
      return;
    case 'emp_linked_elsewhere':
      await ctx.reply(`This employee ID is already linked to another Telegram account. Please contact ${OFFICE}.`);
      return;
    case 'locked':
      await ctx.reply(`Too many failed attempts. Please try again in an hour or contact ${OFFICE}.`);
  }
}

export function registerStartCommand(bot: Composer<BotContext>, deps: BotDeps): void {
  bot.command('start', async (ctx) => {
    if (ctx.actor) {
      await ctx.reply(linkedWelcome(ctx.actor), { parse_mode: 'HTML', reply_markup: REMOVE_KEYBOARD });
      return;
    }
    const payload = ctx.match.trim();
    if (payload) {
      await beginLink(ctx, deps, payload);
      return;
    }
    await ctx.reply(
      'Welcome to <b>Campus Assistant</b> 👋\nPlease send your <b>employee ID</b> to link your account. We will email a code to your college address to confirm it’s you.',
      { parse_mode: 'HTML', reply_markup: REMOVE_KEYBOARD },
    );
  });

  bot.on('message:contact', async (ctx) => {
    if (ctx.actor) {
      await ctx.reply(linkedWelcome(ctx.actor), { parse_mode: 'HTML', reply_markup: REMOVE_KEYBOARD });
      return;
    }
    await ctx.reply('Please type your employee ID instead (e.g. 2041). We will email you a code.', { reply_markup: REMOVE_KEYBOARD });
  });
}

export function registerUnlinkedTextFallback(bot: Composer<BotContext>, deps: BotDeps): void {
  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text.trim();
    if (!ctx.actor && !text.startsWith('/')) {
      if (CODE_RE.test(text) && (await deps.employees.hasPendingCode(BigInt(ctx.chat.id)))) {
        await verifyCode(ctx, deps, text);
      } else {
        await beginLink(ctx, deps, text);
      }
      return;
    }
    if (!text.startsWith('/') && can(ctx.actor, Permission.IntakeReview)) {
      await handleAssignText(ctx, deps, text);
      return;
    }
    if (!text.startsWith('/') && can(ctx.actor, Permission.IntakeSubmit)) {
      await handleIntakeText(ctx, deps, text);
      return;
    }
    await ctx.reply(helpText(ctx.actor), { parse_mode: 'HTML' });
  });
}
