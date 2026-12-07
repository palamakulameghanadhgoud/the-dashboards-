import type { Employee } from '@prisma/client';

export interface RecipientQuery {
  empIds?: string[];
  departments?: string[];
  hodsOnly?: boolean;
  allStaff?: boolean;
}

const HOD_RE = /\b(hod|h\.o\.d|head of (the )?department|head)\b/i;

export function isHod(e: Pick<Employee, 'designation'>): boolean {
  return !!e.designation && HOD_RE.test(e.designation);
}

const sameDept = (a: string | null, b: string) => !!a && a.trim().toLowerCase() === b.trim().toLowerCase();

/** Expands people / departments / "HoDs" / "everyone" into a de-duplicated list of active people. */
export function resolveRecipients(all: Employee[], q: RecipientQuery, excludeEmpId?: string): Employee[] {
  const active = all.filter((e) => e.active);
  const picked = new Map<string, Employee>();
  const ids = new Set(q.empIds ?? []);
  for (const e of active) if (ids.has(e.empId)) picked.set(e.empId, e);
  const pool = active.filter((e) => e.role === 'employee');
  const depts = q.departments ?? [];
  if (q.allStaff) {
    for (const e of pool) if (!q.hodsOnly || isHod(e)) picked.set(e.empId, e);
  } else if (depts.length > 0) {
    for (const e of pool) {
      if (depts.some((d) => sameDept(e.department, d)) && (!q.hodsOnly || isHod(e))) picked.set(e.empId, e);
    }
  } else if (q.hodsOnly) {
    for (const e of pool) if (isHod(e)) picked.set(e.empId, e);
  }
  if (excludeEmpId) picked.delete(excludeEmpId);
  return [...picked.values()].sort((a, b) => (a.department ?? '').localeCompare(b.department ?? '') || a.name.localeCompare(b.name));
}
