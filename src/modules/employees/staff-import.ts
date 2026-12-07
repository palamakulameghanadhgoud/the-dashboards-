import type { Employee } from '@prisma/client';
import { assertCan, Permission, type Actor } from '../../auth/rbac.js';
import type { Db } from '../../db/prisma.js';
import { AppError } from '../../utils/errors.js';
import { normalizePhone } from '../../utils/phone.js';
import { parseStaffWorkbook, type SheetRow } from './excel.js';
import type { EmployeeRepository } from './repository.js';
import { normalizeEmail, normalizeSalutation, type StaffPatch, type StaffService } from './staff.js';

export type ImportAction = 'create' | 'update' | 'unchanged' | 'error';

export interface ImportRowPlan {
  rowNumber: number;
  empId: string;
  name: string;
  action: ImportAction;
  changes: string[];
  message: string | null;
}

export interface ImportPlan {
  rows: ImportRowPlan[];
  counts: Record<ImportAction, number>;
}

export interface ImportResult extends ImportPlan {
  created: string[];
  invites: { sent: number; noEmail: number; failed: number } | null;
}

const FIELD_LABEL: Record<string, string> = {
  salutation: 'title',
  name: 'name',
  email: 'email',
  phone: 'mobile',
  department: 'department',
  designation: 'designation',
  role: 'role',
  active: 'access',
};

interface Planned {
  plan: ImportRowPlan;
  create?: Parameters<StaffService['create']>[1];
  patch?: StaffPatch;
}

export function createStaffImport(deps: { db: Db; repo: EmployeeRepository; staff: StaffService; allowedDomains: string[] }) {
  const { db, repo, staff, allowedDomains } = deps;

  function planRow(actor: Actor, row: SheetRow, existing: Employee | undefined): Planned {
    const base = { rowNumber: row.rowNumber, empId: row.empId, name: row.name ?? existing?.name ?? '' };
    const error = (message: string): Planned => ({ plan: { ...base, action: 'error', changes: [], message } });
    try {
      const email = row.email ? normalizeEmail(row.email, allowedDomains) : null;
      const salutation = row.salutation ? normalizeSalutation(row.salutation) : null;
      const phone = row.phone ? normalizePhone(row.phone) : null;
      if (row.phone && !phone) return error(`Mobile “${row.phone}” is not a 10-digit number.`);

      if (!existing) {
        if (row.active === false) return { plan: { ...base, action: 'unchanged', changes: [], message: 'New person marked inactive: skipped.' } };
        if (!row.name) return error('Name is required for a new person.');
        if (!phone) return error('Mobile is required for a new person.');
        if (row.role === 'principal') return error('The Principal cannot be added from Excel.');
        if (row.role === 'pa' && actor.role !== 'principal') return error('Only the Principal can give PA access.');
        return {
          plan: { ...base, action: 'create', changes: [`new ${row.role === 'pa' ? 'PA' : 'staff member'}`], message: null },
          create: {
            empId: row.empId,
            name: row.name,
            department: row.department,
            designation: row.designation,
            role: row.role === 'pa' ? 'pa' : 'employee',
            phone,
            email,
            salutation,
          },
        };
      }

      const isSelf = existing.empId === actor.empId;
      const patch: StaffPatch = {};
      const changes: string[] = [];
      const set = <K extends keyof StaffPatch>(key: K, value: StaffPatch[K], current: unknown) => {
        if (value === null || value === undefined || value === current) return;
        patch[key] = value;
        changes.push(`${FIELD_LABEL[key] ?? key}: ${current === null || current === '' ? '—' : String(current)} → ${String(value)}`);
      };
      set('salutation', salutation, existing.salutation);
      set('name', row.name ?? undefined, existing.name);
      set('email', email, existing.email);
      set('phone', phone ?? undefined, existing.phone);
      set('department', row.department, existing.department);
      set('designation', row.designation, existing.designation);
      if (row.role && row.role !== existing.role) {
        if (existing.role === 'principal' || row.role === 'principal') return error('The Principal role cannot be changed from Excel.');
        if (actor.role !== 'principal') return error('Only the Principal can change roles.');
        patch.role = row.role;
        changes.push(`role: ${existing.role === 'pa' ? 'PA' : 'Staff'} → ${row.role === 'pa' ? 'PA' : 'Staff'}`);
      }
      if (row.active !== null && row.active !== existing.active) {
        if (existing.role === 'principal') return error('The Principal cannot be deactivated.');
        if (isSelf) return error('You cannot remove your own access.');
        patch.active = row.active;
        changes.push(row.active ? 'access: restored' : 'access: removed');
      }
      if (changes.length === 0) return { plan: { ...base, action: 'unchanged', changes: [], message: null } };
      if (existing.role === 'principal' && !isSelf) return error('Only the Principal can edit the Principal’s row.');
      if (existing.role === 'pa' && actor.role !== 'principal' && !isSelf) return error('Only the Principal can edit a PA.');
      return { plan: { ...base, action: 'update', changes, message: null }, patch };
    } catch (err) {
      return error(err instanceof AppError ? err.userMessage : 'Invalid row.');
    }
  }

  async function buildPlan(actor: Actor, data: Buffer): Promise<Planned[]> {
    assertCan(actor, Permission.StaffManage);
    const rows = await parseStaffWorkbook(data);
    const existing = new Map((await repo.findByIds(db, rows.map((r) => r.empId))).map((e) => [e.empId, e]));
    const emailOwners = new Map<string, string>();
    for (const e of await db.employee.findMany({ where: { email: { not: null } }, select: { empId: true, email: true } })) {
      emailOwners.set(e.email!, e.empId);
    }
    const planned = rows.map((r) => planRow(actor, r, existing.get(r.empId)));
    for (const p of planned) {
      const email = p.create?.email ?? p.patch?.email;
      if (!email) continue;
      const owner = emailOwners.get(email);
      if (owner && owner !== p.plan.empId) {
        p.plan = { ...p.plan, action: 'error', changes: [], message: `Email ${email} already belongs to ${owner}.` };
        delete p.create;
        delete p.patch;
      } else {
        emailOwners.set(email, p.plan.empId);
      }
    }
    return planned;
  }

  const summarize = (rows: ImportRowPlan[]): ImportPlan => {
    const counts: Record<ImportAction, number> = { create: 0, update: 0, unchanged: 0, error: 0 };
    for (const r of rows) counts[r.action]++;
    return { rows, counts };
  };

  return {
    async preview(actor: Actor, data: Buffer): Promise<ImportPlan> {
      return summarize((await buildPlan(actor, data)).map((p) => p.plan));
    },

    async apply(actor: Actor, data: Buffer, inviteNew: boolean): Promise<ImportResult> {
      const planned = await buildPlan(actor, data);
      const created: string[] = [];
      for (const p of planned) {
        try {
          if (p.create) {
            await staff.create(actor, p.create);
            created.push(p.plan.empId);
          } else if (p.patch) {
            await staff.update(actor, p.plan.empId, p.patch);
          }
        } catch (err) {
          p.plan = { ...p.plan, action: 'error', message: err instanceof AppError ? err.userMessage : 'Could not save this row.' };
        }
      }
      let invites: ImportResult['invites'] = null;
      if (inviteNew && created.length > 0) {
        const r = await staff.sendInvites(actor, created).catch(() => null);
        invites = r ? { sent: r.sent.length, noEmail: r.noEmail.length, failed: r.failed.length } : { sent: 0, noEmail: 0, failed: created.length };
      }
      return { ...summarize(planned.map((p) => p.plan)), created, invites };
    },
  };
}

export type StaffImport = ReturnType<typeof createStaffImport>;
