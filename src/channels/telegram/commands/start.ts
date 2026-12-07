import type { Composer } from 'grammy';
import { can, Permission } from '../../../auth/rbac.js';
import { handleAssignText } from './assign.js';
import { handleIntakeText } from './intake.js';
import type { BotContext } from '../context.js';
import type { BotDeps } from '../deps.js';
import { contactRequestKeyboard, toInlineKeyboard } from '../keyboards.js';
import { helpText, linkedWelcome } from '../views.js';

const EMP_ID_RE = /^[A-Za-z0-9_.-]{1,32}$/;
const REMOVE_KEYBOARD = { remove_keyboard: true } as const;

async function beginLink(ctx: BotContext, deps: BotDeps, empId: string): Promise<void> {
  if (!EMP_ID_RE.test(empId)) {
    await ctx.reply('That does not look like an employee ID. Please send just your ID, e.g. 2041.');
    return;
  }
  const result = await deps.employees.beginLink(BigInt(ctx.chat!.id), empId);
  switch (result.kind) {
    case 'already_linked':
      await ctx.reply(linkedWelcome(result.employee), { parse_mode: 'HTML' });
      return;
    case 'locked':
      await ctx.reply(
        'Too many failed attempts. Please try again in an hour or contact the Principal’s office.',
      );
      return;
    case 'await_contact':
      await ctx.reply(
        'Now tap <b>Share my phone number</b> below. It must match the number registered with the office.',
        { parse_mode: 'HTML', reply_markup: contactRequestKeyboard() },
      );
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
      'Welcome to <b>Campus Assistant</b> 👋\nPlease send your <b>employee ID</b> to link your account.',
      {
        parse_mode: 'HTML',
      },
    );
  });

  bot.on('message:contact', async (ctx) => {
    if (ctx.actor) {
      await ctx.reply(linkedWelcome(ctx.actor), { parse_mode: 'HTML', reply_markup: REMOVE_KEYBOARD });
      return;
    }
    const contact = ctx.message.contact;
    const result = await deps.employees.completeLink(
      BigInt(ctx.chat.id),
      ctx.from.id,
      { phoneNumber: contact.phone_number, contactUserId: contact.user_id },
      'telegram',
    );
    switch (result.kind) {
      case 'linked':
      case 'already_linked': {
        await ctx.reply(linkedWelcome(result.employee), {
          parse_mode: 'HTML',
          reply_markup: REMOVE_KEYBOARD,
        });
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
      case 'not_own_contact':
        await ctx.reply('Please share your own number using the button below.', {
          reply_markup: contactRequestKeyboard(),
        });
        return;
      case 'no_pending_request':
        await ctx.reply('Please send your employee ID first.', { reply_markup: REMOVE_KEYBOARD });
        return;
      case 'verification_failed':
        await ctx.reply(
          `We couldn't verify that employee ID with this phone number. ${result.attemptsLeft} attempt(s) left. Send your employee ID to try again.`,
          { reply_markup: REMOVE_KEYBOARD },
        );
        return;
      case 'emp_linked_elsewhere':
        await ctx.reply(
          'This employee ID is already linked to another Telegram account. Please contact the Principal’s office.',
          { reply_markup: REMOVE_KEYBOARD },
        );
        return;
      case 'locked':
        await ctx.reply(
          'Too many failed attempts. Please try again in an hour or contact the Principal’s office.',
          {
            reply_markup: REMOVE_KEYBOARD,
          },
        );
    }
  });
}

export function registerUnlinkedTextFallback(bot: Composer<BotContext>, deps: BotDeps): void {
  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text.trim();
    if (!ctx.actor && !text.startsWith('/')) {
      await beginLink(ctx, deps, text);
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
