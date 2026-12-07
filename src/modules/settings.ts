import type { Prisma } from '@prisma/client';
import type { Db } from '../db/prisma.js';

export function createSettingsStore(db: Db) {
  return {
    async get<T>(key: string): Promise<T | null> {
      const row = await db.appSetting.findUnique({ where: { key } });
      return row ? (row.value as T) : null;
    },
    async set(key: string, value: Prisma.InputJsonValue): Promise<void> {
      await db.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
    },
  };
}

export type SettingsStore = ReturnType<typeof createSettingsStore>;
