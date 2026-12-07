import type { Employee, IntakeMessage, Prisma, TaskProposal } from '@prisma/client';
import type { Db } from '../../db/prisma.js';
import type { IntakeFilter } from './types.js';

export type IntakeWithRelations = IntakeMessage & {
  from: Employee;
  proposals: (TaskProposal & { assignee: Employee | null; reviewer: Employee | null })[];
};

const withRelations = {
  from: true,
  proposals: { include: { assignee: true, reviewer: true }, orderBy: { seq: 'asc' as const } },
} satisfies Prisma.IntakeMessageInclude;

export interface IntakeRepository {
  create(db: Db, data: Prisma.IntakeMessageUncheckedCreateInput): Promise<IntakeMessage>;
  findByTelegramMessage(db: Db, chatId: bigint, messageId: number): Promise<IntakeMessage | null>;
  findById(db: Db, id: number): Promise<IntakeMessage | null>;
  findWithRelations(db: Db, id: number): Promise<IntakeWithRelations | null>;
  list(db: Db, filter: IntakeFilter, limit: number): Promise<IntakeWithRelations[]>;
  listStale(db: Db, before: Date, limit: number): Promise<IntakeMessage[]>;
  markProcessing(db: Db, id: number): Promise<IntakeMessage | null>;
  saveTranscript(db: Db, id: number, transcript: string): Promise<void>;
  markReady(db: Db, id: number, summary: string | null, at: Date): Promise<boolean>;
  markFailed(db: Db, id: number, error: string): Promise<void>;
  resetForRetry(db: Db, id: number): Promise<boolean>;
  createProposals(db: Db, rows: Prisma.TaskProposalCreateManyInput[]): Promise<void>;
  nextSeq(db: Db, intakeId: number): Promise<number>;
  createProposal(db: Db, data: Prisma.TaskProposalUncheckedCreateInput): Promise<TaskProposal>;
  findProposal(db: Db, id: number): Promise<TaskProposal | null>;
  updatePendingProposal(db: Db, id: number, data: Prisma.TaskProposalUncheckedUpdateManyInput): Promise<boolean>;
  markProposalAssigned(
    db: Db,
    id: number,
    data: { assigneeEmpId: string; taskId: number; reviewedBy: string; reviewedAt: Date } & Prisma.TaskProposalUncheckedUpdateManyInput,
  ): Promise<boolean>;
}

export const intakeRepository: IntakeRepository = {
  create: (db, data) => db.intakeMessage.create({ data }),

  findByTelegramMessage: (db, chatId, messageId) =>
    db.intakeMessage.findUnique({
      where: { telegramChatId_telegramMessageId: { telegramChatId: chatId, telegramMessageId: messageId } },
    }),

  findById: (db, id) => db.intakeMessage.findUnique({ where: { id } }),

  findWithRelations: (db, id) => db.intakeMessage.findUnique({ where: { id }, include: withRelations }),

  list: (db, filter, limit) =>
    db.intakeMessage.findMany({
      where:
        filter === 'needs_review'
          ? {
              OR: [
                { status: { in: ['received', 'processing', 'failed'] } },
                { proposals: { some: { status: 'pending' } } },
              ],
            }
          : {},
      include: withRelations,
      orderBy: { createdAt: 'desc' },
      take: limit,
    }),

  listStale: (db, before, limit) =>
    db.intakeMessage.findMany({
      where: { status: { in: ['received', 'processing'] }, updatedAt: { lt: before } },
      orderBy: { id: 'asc' },
      take: limit,
    }),

  async markProcessing(db, id) {
    const { count } = await db.intakeMessage.updateMany({
      where: { id, status: { in: ['received', 'processing', 'failed'] } },
      data: { status: 'processing', attempts: { increment: 1 }, error: null },
    });
    return count === 1 ? db.intakeMessage.findUnique({ where: { id } }) : null;
  },

  async saveTranscript(db, id, transcript) {
    await db.intakeMessage.update({ where: { id }, data: { transcript } });
  },

  async markReady(db, id, summary, at) {
    const { count } = await db.intakeMessage.updateMany({
      where: { id, status: 'processing' },
      data: { status: 'ready', summary, processedAt: at, error: null },
    });
    return count === 1;
  },

  async markFailed(db, id, error) {
    await db.intakeMessage.updateMany({
      where: { id, status: { not: 'ready' } },
      data: { status: 'failed', error: error.slice(0, 500) },
    });
  },

  async resetForRetry(db, id) {
    const { count } = await db.intakeMessage.updateMany({
      where: { id, status: 'failed' },
      data: { status: 'received', error: null },
    });
    return count === 1;
  },

  async createProposals(db, rows) {
    if (rows.length > 0) await db.taskProposal.createMany({ data: rows });
  },

  async nextSeq(db, intakeId) {
    const agg = await db.taskProposal.aggregate({ where: { intakeId }, _max: { seq: true } });
    return (agg._max.seq ?? 0) + 1;
  },

  createProposal: (db, data) => db.taskProposal.create({ data }),

  findProposal: (db, id) => db.taskProposal.findUnique({ where: { id } }),

  async updatePendingProposal(db, id, data) {
    const { count } = await db.taskProposal.updateMany({ where: { id, status: 'pending' }, data });
    return count === 1;
  },

  async markProposalAssigned(db, id, data) {
    const { count } = await db.taskProposal.updateMany({
      where: { id, status: 'pending' },
      data: { ...data, status: 'assigned' },
    });
    return count === 1;
  },
};
