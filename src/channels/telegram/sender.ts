import type { Api } from 'grammy';
import type { MessageSender } from '../../modules/notifications/types.js';
import { toInlineKeyboard } from './keyboards.js';

export function createTelegramSender(api: Api): MessageSender {
  return {
    async send(chatId, message) {
      const sent = await api.sendMessage(Number(chatId), message.text, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...(message.buttons?.length ? { reply_markup: toInlineKeyboard(message.buttons) } : {}),
      });
      return { messageId: sent.message_id };
    },
  };
}
