import type { Employee, Prisma } from '@prisma/client';
import type { Db } from '../../db/prisma.js';
import type { Logger } from '../../utils/logger.js';
import type { NotificationRepository } from './repository.js';
import type { DeliveryResult, MessageSender, NotificationType, OutboundMessage } from './types.js';

export interface NotificationServiceDeps {
  db: Db;
  repo: NotificationRepository;
  sender: MessageSender;
  logger: Logger;
}

export type NotificationService = ReturnType<typeof createNotificationService>;

export function createNotificationService({ db, repo, sender, logger }: NotificationServiceDeps) {
  return {
    async sendToEmployee(
      recipient: Employee,
      type: NotificationType,
      message: OutboundMessage,
      payload: Prisma.InputJsonObject,
    ): Promise<DeliveryResult> {
      if (!recipient.telegramChatId || !recipient.active) return { delivered: false, reason: 'not_linked' };
      try {
        const { messageId } = await sender.send(recipient.telegramChatId, message);
        await repo
          .log(db, { empId: recipient.empId, type, payload, telegramMsgId: messageId })
          .catch((err: unknown) => logger.error({ err, type }, 'failed to write notification log'));
        return { delivered: true, messageId };
      } catch (err) {
        logger.warn({ err, empId: recipient.empId, type }, 'notification delivery failed');
        return { delivered: false, reason: 'send_failed' };
      }
    },
  };
}
