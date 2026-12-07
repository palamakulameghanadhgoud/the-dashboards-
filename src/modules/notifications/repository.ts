import type { Prisma } from '@prisma/client';
import type { Db } from '../../db/prisma.js';

export interface NotificationLogEntry {
  empId: string;
  type: string;
  payload: Prisma.InputJsonValue;
  telegramMsgId: number | null;
}

export interface NotificationRepository {
  log(db: Db, entry: NotificationLogEntry): Promise<void>;
}

export const notificationRepository: NotificationRepository = {
  async log(db, entry) {
    await db.notificationLog.create({ data: entry });
  },
};
