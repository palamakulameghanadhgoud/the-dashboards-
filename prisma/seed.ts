import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'csv-parse/sync';
import { PrismaClient, Role } from '@prisma/client';
import { z } from 'zod';
import { normalizePhone } from '../src/utils/phone.js';

const updateExisting = process.argv.includes('--update');

const dataDir = join(dirname(fileURLToPath(import.meta.url)), 'data');

const employeeRow = z.object({
  emp_id: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1),
  department: z.string().trim().optional().default(''),
  designation: z.string().trim().optional().default(''),
  role: z.nativeEnum(Role),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .optional()
    .transform((v) => v || null),
  phone: z
    .string()
    .trim()
    .transform((v) => normalizePhone(v))
    .refine((v): v is string => v !== null, 'invalid phone'),
  active: z
    .string()
    .optional()
    .transform((v) => v === undefined || v.trim().toLowerCase() !== 'false'),
});

const holidayRow = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  name: z.string().trim().min(1),
});

function readCsv(file: string): Record<string, string>[] {
  const path = process.env[`SEED_${file.toUpperCase().replace('.CSV', '')}_CSV`] ?? join(dataDir, file);
  return parse(readFileSync(path, 'utf8'), { columns: true, skip_empty_lines: true, trim: true });
}

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  try {
    const employees = readCsv('employees.csv').map((row, i) => {
      const parsed = employeeRow.safeParse(row);
      if (!parsed.success) throw new Error(`employees.csv row ${i + 2}: ${parsed.error.message}`);
      return parsed.data;
    });
    const principals = employees.filter((e) => e.role === Role.principal && e.active);
    if (principals.length !== 1) throw new Error('employees.csv must contain exactly one active principal');

    const holidays = readCsv('holidays.csv').map((row, i) => {
      const parsed = holidayRow.safeParse(row);
      if (!parsed.success) throw new Error(`holidays.csv row ${i + 2}: ${parsed.error.message}`);
      return parsed.data;
    });

    await prisma.$transaction(async (tx) => {
      for (const e of employees) {
        const data = {
          name: e.name,
          department: e.department || null,
          designation: e.designation || null,
          role: e.role,
          phone: e.phone,
          ...(e.email ? { email: e.email } : {}),
          active: e.active,
        };
        await tx.employee.upsert({
          where: { empId: e.emp_id },
          create: { empId: e.emp_id, ...data },
          update: updateExisting ? data : {},
        });
        await tx.notificationPref.upsert({
          where: { empId: e.emp_id },
          create: { empId: e.emp_id },
          update: {},
        });
      }
      for (const h of holidays) {
        const date = new Date(`${h.date}T00:00:00.000Z`);
        await tx.holiday.upsert({
          where: { date },
          create: { date, name: h.name },
          update: { name: h.name },
        });
      }
    });

    process.stdout.write(`Seeded ${employees.length} employees and ${holidays.length} holidays\n`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`Seed failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
