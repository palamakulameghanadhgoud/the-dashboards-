import type { Channel } from '@prisma/client';

export interface AuditEntry {
  actorEmpId: string | null;
  action: string;
  entity: string;
  entityId: string | number;
  before?: unknown;
  after?: unknown;
  channel: Channel;
}
