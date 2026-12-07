import type { Employee, Prisma, Role } from '@prisma/client';
import type { Db } from '../../db/prisma.js';

export interface EmployeeRepository {
  findById(db: Db, empId: string): Promise<Employee | null>;
  findByIds(db: Db, empIds: string[]): Promise<Employee[]>;
  findByChatId(db: Db, chatId: bigint): Promise<Employee | null>;
  searchActiveByName(db: Db, name: string, limit: number): Promise<Employee[]>;
  findActiveByRole(db: Db, role: Role): Promise<Employee[]>;
  listActive(db: Db): Promise<Employee[]>;
  searchDirectory(db: Db, query: string, limit: number): Promise<Employee[]>;
  linkTelegram(db: Db, empId: string, chatId: bigint): Promise<boolean>;
  create(db: Db, data: Prisma.EmployeeUncheckedCreateInput): Promise<Employee>;
  update(db: Db, empId: string, data: Prisma.EmployeeUncheckedUpdateInput): Promise<Employee>;
  listAll(db: Db, query: string, includeInactive: boolean, limit: number): Promise<Employee[]>;
}

export const employeeRepository: EmployeeRepository = {
  findById: (db, empId) => db.employee.findUnique({ where: { empId } }),

  findByIds: (db, empIds) => db.employee.findMany({ where: { empId: { in: empIds } } }),

  findByChatId: (db, chatId) => db.employee.findUnique({ where: { telegramChatId: chatId } }),

  searchActiveByName: (db, name, limit) => {
    const tokens = name.trim().split(/\s+/).filter(Boolean);
    return db.employee.findMany({
      where: {
        active: true,
        AND: tokens.map((t) => ({ name: { contains: t, mode: 'insensitive' as const } })),
      },
      orderBy: { name: 'asc' },
      take: limit,
    });
  },

  findActiveByRole: (db, role) =>
    db.employee.findMany({ where: { role, active: true }, orderBy: { empId: 'asc' } }),

  listActive: (db) => db.employee.findMany({ where: { active: true }, orderBy: { name: 'asc' } }),

  searchDirectory: (db, query, limit) => {
    const q = query.trim();
    return db.employee.findMany({
      where: {
        active: true,
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' as const } },
                { empId: { startsWith: q } },
                { department: { contains: q, mode: 'insensitive' as const } },
                { designation: { contains: q, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      orderBy: [{ name: 'asc' }, { empId: 'asc' }],
      take: limit,
    });
  },

  create: (db, data) => db.employee.create({ data }),

  update: (db, empId, data) => db.employee.update({ where: { empId }, data }),

  listAll: (db, query, includeInactive, limit) => {
    const q = query.trim();
    return db.employee.findMany({
      where: {
        ...(includeInactive ? {} : { active: true }),
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' as const } },
                { empId: { startsWith: q } },
                { department: { contains: q, mode: 'insensitive' as const } },
                { designation: { contains: q, mode: 'insensitive' as const } },
                { phone: { contains: q } },
              ],
            }
          : {}),
      },
      orderBy: [{ active: 'desc' }, { name: 'asc' }, { empId: 'asc' }],
      take: limit,
    });
  },

  async linkTelegram(db, empId, chatId) {
    const { count } = await db.employee.updateMany({
      where: { empId, active: true, telegramChatId: null },
      data: { telegramChatId: chatId },
    });
    return count === 1;
  },
};
