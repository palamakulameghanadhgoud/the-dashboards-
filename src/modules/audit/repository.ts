import { Prisma } from '@prisma/client';
import type { Db } from '../../db/prisma.js';
import type { AuditEntry } from './types.js';

function toJson(value: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull {
  if (value === undefined || value === null) return Prisma.DbNull;
  return JSON.parse(
    JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
  ) as Prisma.InputJsonValue;
}

export interface AuditRepository {
  insert(db: Db, entry: AuditEntry): Promise<void>;
}

export const auditRepository: AuditRepository = {
  async insert(db, entry) {
    await db.auditLog.create({
      data: {
        actorEmpId: entry.actorEmpId,
        action: entry.action,
        entity: entry.entity,
        entityId: String(entry.entityId),
        before: toJson(entry.before),
        after: toJson(entry.after),
        channel: entry.channel,
      },
    });
  },
};
