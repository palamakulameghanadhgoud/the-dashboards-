import { PrismaClient, type Prisma } from '@prisma/client';

export type Db = PrismaClient | Prisma.TransactionClient;

export function createPrisma(): PrismaClient {
  return new PrismaClient({
    log: [
      { level: 'warn', emit: 'stdout' },
      { level: 'error', emit: 'stdout' },
    ],
  });
}

export type TxRunner = <T>(fn: (tx: Db) => Promise<T>) => Promise<T>;

export function createTxRunner(prisma: PrismaClient): TxRunner {
  return (fn) => prisma.$transaction((tx) => fn(tx));
}
