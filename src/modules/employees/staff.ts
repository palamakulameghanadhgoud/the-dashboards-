import { Prisma, type Employee } from '@prisma/client';
import { assertCan, Permission, type Actor } from '../../auth/rbac.js';
import type { Db, TxRunner } from '../../db/prisma.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../utils/errors.js';
import { normalizePhone } from '../../utils/phone.js';
import type { AuditService } from '../audit/service.js';
import type { Mailer } from '../mail/mailer.js';
import type { EmployeeRepository } from './repository.js';

const EMP_ID_RE = /^[A-Za-z0-9_.-]{1,32}$/;

export interface StaffInput {
  empId: string;
  name: string;
  department: string | null;
  designation: string | null;
  role: 'employee' | 'pa';
  phone: string;
  email?: string | null;
  salutation?: string | null;
}

export type StaffPatch = Partial<Omit<StaffInput, 'empId'>> & { active?: boolean };

export interface StaffServiceDeps {
  db: Db;
  tx: TxRunner;
  repo: EmployeeRepository;
  audit: AuditService;
  allowedDomains: string[];
  mailer?: Mailer;
  /** e.g. https://t.me/KlhCampusBot, known once the bot has started. */
  botLink?: () => string | null;
}

export type StaffService = ReturnType<typeof createStaffService>;

const clean = (v: string | null | undefined, max: number) => {
  const t = v?.trim();
  return t ? t.slice(0, max) : null;
};

function requirePhone(raw: string): string {
  const phone = normalizePhone(raw);
  if (!phone) throw new ValidationError('bad phone', 'Enter a valid 10-digit mobile number.');
  return phone;
}

const SALUTATIONS = ['Dr.', 'Prof.', 'Mr.', 'Ms.', 'Mrs.'] as const;

export function normalizeSalutation(raw: string | null | undefined): string | null {
  const t = raw?.trim().replace(/\.$/, '').toLowerCase();
  if (!t) return null;
  const found = SALUTATIONS.find((s) => s.slice(0, -1).toLowerCase() === t);
  if (!found) throw new ValidationError('bad salutation', `Title must be one of ${SALUTATIONS.join(', ')} (or empty).`);
  return found;
}

export function normalizeEmail(raw: string | null | undefined, allowedDomains: string[]): string | null {
  const e = raw?.trim().toLowerCase();
  if (!e) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 200) {
    throw new ValidationError('bad email', `“${raw}” is not a valid email address.`);
  }
  const domain = e.split('@')[1]!;
  if (allowedDomains.length > 0 && !allowedDomains.includes(domain)) {
    throw new ValidationError('email domain', `Only ${allowedDomains.map((d) => '@' + d).join(' or ')} emails can be used.`);
  }
  return e;
}

function snapshot(e: Employee) {
  return {
    name: e.name,
    email: e.email,
    salutation: e.salutation,
    department: e.department,
    designation: e.designation,
    role: e.role,
    phone: e.phone,
    active: e.active,
    telegramLinked: e.telegramChatId !== null,
  };
}

export function createStaffService({ db, tx, repo, audit, allowedDomains, mailer, botLink }: StaffServiceDeps) {
  function duplicate(err: unknown): never {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const target = String((err.meta as { target?: unknown } | undefined)?.target ?? '');
      throw new ConflictError('duplicate', target.includes('email') ? 'Another person already uses that email.' : 'That employee ID already exists.');
    }
    throw err;
  }

  function assertCanEdit(actor: Actor, target: Employee): void {
    if (target.role === 'principal' && actor.empId !== target.empId) {
      throw new ForbiddenError('edit principal', 'Only the Principal can edit the Principal’s details.');
    }
    if (target.role === 'pa' && actor.role !== 'principal' && actor.empId !== target.empId) {
      throw new ForbiddenError('edit pa', 'Only the Principal can edit a PA.');
    }
  }

  return {
    list(actor: Actor, query: string, includeInactive: boolean): Promise<Employee[]> {
      assertCan(actor, Permission.StaffManage);
      return repo.listAll(db, query, includeInactive, 500);
    },

    async create(actor: Actor, input: StaffInput): Promise<Employee> {
      assertCan(actor, Permission.StaffManage);
      const empId = input.empId.trim();
      if (!EMP_ID_RE.test(empId)) throw new ValidationError('bad emp id', 'Employee ID can use letters, digits, . _ - (max 32).');
      const name = clean(input.name, 120);
      if (!name) throw new ValidationError('name required', 'Enter the person’s name.');
      if (input.role === 'pa' && actor.role !== 'principal') {
        throw new ForbiddenError('create pa', 'Only the Principal can add a PA.');
      }
      const data = {
        empId,
        name,
        department: clean(input.department, 100),
        designation: clean(input.designation, 100),
        role: input.role,
        phone: requirePhone(input.phone),
        email: normalizeEmail(input.email, allowedDomains),
        salutation: normalizeSalutation(input.salutation),
      };
      try {
        return await tx(async (t) => {
          const created = await repo.create(t, data);
          await t.notificationPref.create({ data: { empId } });
          await audit.record(t, {
            actorEmpId: actor.empId,
            action: 'employee.created',
            entity: 'employee',
            entityId: empId,
            after: snapshot(created),
            channel: 'dashboard',
          });
          return created;
        });
      } catch (err) {
        duplicate(err);
      }
    },

    async update(actor: Actor, empId: string, patch: StaffPatch): Promise<Employee> {
      assertCan(actor, Permission.StaffManage);
      const target = await repo.findById(db, empId);
      if (!target) throw new NotFoundError('employee', empId);
      assertCanEdit(actor, target);
      const data: Prisma.EmployeeUncheckedUpdateInput = {};
      if (patch.name !== undefined) {
        const name = clean(patch.name, 120);
        if (!name) throw new ValidationError('name required', 'Enter the person’s name.');
        data.name = name;
      }
      if (patch.department !== undefined) data.department = clean(patch.department, 100);
      if (patch.designation !== undefined) data.designation = clean(patch.designation, 100);
      if (patch.phone !== undefined) data.phone = requirePhone(patch.phone);
      if (patch.email !== undefined) data.email = normalizeEmail(patch.email, allowedDomains);
      if (patch.salutation !== undefined) data.salutation = normalizeSalutation(patch.salutation);
      if (patch.role !== undefined && patch.role !== target.role) {
        if (target.role === 'principal') throw new ForbiddenError('change principal role', 'The Principal’s role cannot be changed here.');
        if (actor.role !== 'principal') throw new ForbiddenError('change role', 'Only the Principal can change roles.');
        data.role = patch.role;
      }
      if (patch.active !== undefined && patch.active !== target.active) {
        if (target.role === 'principal') throw new ForbiddenError('deactivate principal', 'The Principal cannot be deactivated here.');
        if (target.empId === actor.empId) throw new ForbiddenError('deactivate self', 'You cannot deactivate yourself.');
        data.active = patch.active;
      }
      if (Object.keys(data).length === 0) return target;
      return tx(async (t) => {
        const updated = await repo.update(t, empId, data).catch(duplicate);
        await audit.record(t, {
          actorEmpId: actor.empId,
          action: 'employee.updated',
          entity: 'employee',
          entityId: empId,
          before: snapshot(target),
          after: snapshot(updated),
          channel: 'dashboard',
        });
        return updated;
      });
    },

    async resetTelegram(actor: Actor, empId: string): Promise<Employee> {
      assertCan(actor, Permission.StaffManage);
      const target = await repo.findById(db, empId);
      if (!target) throw new NotFoundError('employee', empId);
      assertCanEdit(actor, target);
      if (target.telegramChatId === null) return target;
      return tx(async (t) => {
        const updated = await repo.update(t, empId, { telegramChatId: null });
        await audit.record(t, {
          actorEmpId: actor.empId,
          action: 'employee.telegram_unlinked',
          entity: 'employee',
          entityId: empId,
          before: { telegramLinked: true },
          after: { telegramLinked: false },
          channel: 'dashboard',
        });
        return updated;
      });
    },

    botLink: () => botLink?.() ?? null,

    /** Emails the Telegram bot link to active people who have not linked Telegram yet. */
    async sendInvites(actor: Actor, empIds: string[] | null): Promise<InviteResult> {
      assertCan(actor, Permission.StaffManage);
      const link = botLink?.();
      if (!link) throw new ValidationError('no bot link', 'The bot is still starting. Try again in a minute.');
      if (!mailer?.configured) {
        throw new ValidationError('no smtp', 'Email is not set up yet (SMTP settings in .env), so invites cannot be sent.');
      }
      const people = empIds
        ? await repo.findByIds(db, empIds)
        : (await repo.listActive(db)).filter((e) => e.telegramChatId === null);
      const result: InviteResult = { sent: [], noEmail: [], alreadyLinked: [], failed: [] };
      for (const e of people) {
        if (!e.active) continue;
        if (e.telegramChatId !== null) {
          result.alreadyLinked.push(e.empId);
          continue;
        }
        if (!e.email) {
          result.noEmail.push(e.empId);
          continue;
        }
        const ok = await mailer.send({
          to: e.email,
          subject: 'Join the KLH Principal’s office assistant on Telegram',
          text: [
            `Hello ${e.name},`,
            '',
            "The Principal's office now sends tasks, meeting minutes and reminders on Telegram.",
            '',
            `1. Open this link on your phone: ${link}?start=${encodeURIComponent(e.empId)}`,
            '2. Tap Start. The bot will email a 6-digit code to this address.',
            '3. Type the code in the bot. That’s it.',
            '',
            `Your employee ID is ${e.empId}.`,
          ].join('\n'),
        });
        (ok ? result.sent : result.failed).push(e.empId);
      }
      await audit.record(db, {
        actorEmpId: actor.empId,
        action: 'employee.invited',
        entity: 'employee',
        entityId: 'bulk',
        after: { sent: result.sent.length, noEmail: result.noEmail.length, failed: result.failed.length },
        channel: 'dashboard',
      });
      return result;
    },
  };
}

export interface InviteResult {
  sent: string[];
  noEmail: string[];
  alreadyLinked: string[];
  failed: string[];
}
