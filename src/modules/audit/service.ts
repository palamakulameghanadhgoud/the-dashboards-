import type { Db } from '../../db/prisma.js';
import type { AuditRepository } from './repository.js';
import type { AuditEntry } from './types.js';

export interface AuditService {
  record(db: Db, entry: AuditEntry): Promise<void>;
}

export function createAuditService(repo: AuditRepository): AuditService {
  return {
    record: (db, entry) => repo.insert(db, entry),
  };
}
