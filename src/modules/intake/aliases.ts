import type { Db } from '../../db/prisma.js';
import { compactName } from '../employees/service.js';
import type { AliasHit } from './types.js';

export function aliasKey(mention: string): string {
  return compactName(mention);
}

export interface AliasRepository {
  lookup(db: Db, alias: string): Promise<Map<string, AliasHit>>;
  confirm(db: Db, alias: string, empId: string, by: string, at: Date): Promise<void>;
}

export const aliasRepository: AliasRepository = {
  async lookup(db, alias) {
    const out = new Map<string, AliasHit>();
    if (!alias) return out;
    const rows = await db.nameAlias.findMany({ where: { alias } });
    for (const r of rows) out.set(r.empId, { count: r.confirmCount, lastConfirmedAt: r.lastConfirmedAt });
    return out;
  },

  async confirm(db, alias, empId, by, at) {
    if (!alias) return;
    await db.nameAlias.upsert({
      where: { alias_empId: { alias, empId } },
      create: { alias, empId, confirmCount: 1, lastConfirmedBy: by, lastConfirmedAt: at },
      update: { confirmCount: { increment: 1 }, lastConfirmedBy: by, lastConfirmedAt: at },
    });
  },
};
