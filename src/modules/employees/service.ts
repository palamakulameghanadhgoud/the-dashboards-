import { Role, type Channel, type Employee } from '@prisma/client';
import {
  LINK_LOCKOUT_SECONDS,
  LINK_MAX_FAILED_ATTEMPTS,
  LINK_STATE_TTL_SECONDS,
  MAX_NAME_CANDIDATES,
} from '../../config/constants.js';
import type { Db, TxRunner } from '../../db/prisma.js';
import type { KeyValueStore } from '../../db/redis.js';
import { phonesMatch } from '../../utils/phone.js';
import type { AuditService } from '../audit/service.js';
import type { EmployeeRepository } from './repository.js';
import type {
  AssigneeCandidate,
  AssigneeRef,
  AssigneeResolution,
  LinkResult,
  SharedContact,
} from './types.js';

export interface EmployeeServiceDeps {
  db: Db;
  tx: TxRunner;
  repo: EmployeeRepository;
  audit: AuditService;
  kv: KeyValueStore;
}

export type EmployeeService = ReturnType<typeof createEmployeeService>;

const HONORIFICS = /^(dr|prof|mr|mrs|ms|miss|sir|madam|smt|sri|shri)\.?$/i;

export function stripHonorifics(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .filter((t) => t && !HONORIFICS.test(t))
    .join(' ');
}

export function compactName(name: string): string {
  return stripHonorifics(name)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

const MAX_REVIEW_CANDIDATES = 10;

function nameTokens(name: string): string[] {
  return stripHonorifics(name)
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/[^a-z0-9]/g, ''))
    .filter(Boolean);
}

export function departmentMatches(department: string | null, hint: string | null): boolean {
  if (!department || !hint) return false;
  const d = department.toLowerCase();
  const h = hint.toLowerCase().trim();
  return h.length > 0 && (d.includes(h) || h.includes(d));
}

const pendingKey = (chatId: bigint) => `link:pending:${chatId}`;
const failKey = (chatId: bigint) => `link:fail:${chatId}`;

export function createEmployeeService({ db, tx, repo, audit, kv }: EmployeeServiceDeps) {
  async function isLocked(chatId: bigint): Promise<boolean> {
    const fails = Number((await kv.get(failKey(chatId))) ?? 0);
    return fails >= LINK_MAX_FAILED_ATTEMPTS;
  }

  async function registerFailure(chatId: bigint): Promise<LinkResult> {
    const fails = await kv.incrWithTtl(failKey(chatId), LINK_LOCKOUT_SECONDS);
    await kv.del(pendingKey(chatId));
    if (fails >= LINK_MAX_FAILED_ATTEMPTS) return { kind: 'locked' };
    return { kind: 'verification_failed', attemptsLeft: LINK_MAX_FAILED_ATTEMPTS - fails };
  }

  return {
    async getActiveByChatId(chatId: bigint): Promise<Employee | null> {
      const emp = await repo.findByChatId(db, chatId);
      return emp?.active ? emp : null;
    },

    getById: (empId: string) => repo.findById(db, empId),

    getByIds: (empIds: string[]) => repo.findByIds(db, empIds),

    async getPrincipal(): Promise<Employee | null> {
      const [principal] = await repo.findActiveByRole(db, Role.principal);
      return principal ?? null;
    },

    async beginLink(
      chatId: bigint,
      empIdInput: string,
    ): Promise<
      { kind: 'await_contact' } | { kind: 'locked' } | { kind: 'already_linked'; employee: Employee }
    > {
      const existing = await repo.findByChatId(db, chatId);
      if (existing) return { kind: 'already_linked', employee: existing };
      if (await isLocked(chatId)) return { kind: 'locked' };
      await kv.set(pendingKey(chatId), empIdInput.trim(), LINK_STATE_TTL_SECONDS);
      return { kind: 'await_contact' };
    },

    async completeLink(
      chatId: bigint,
      fromUserId: number,
      contact: SharedContact,
      channel: Channel,
    ): Promise<LinkResult> {
      const existing = await repo.findByChatId(db, chatId);
      if (existing) return { kind: 'already_linked', employee: existing };
      if (contact.contactUserId !== fromUserId) return { kind: 'not_own_contact' };
      if (await isLocked(chatId)) return { kind: 'locked' };

      const empId = await kv.get(pendingKey(chatId));
      if (!empId) return { kind: 'no_pending_request' };

      const emp = await repo.findById(db, empId);
      if (!emp || !emp.active || !phonesMatch(emp.phone, contact.phoneNumber)) {
        return registerFailure(chatId);
      }
      if (emp.telegramChatId !== null) return { kind: 'emp_linked_elsewhere' };

      const linked = await tx(async (t) => {
        const ok = await repo.linkTelegram(t, emp.empId, chatId);
        if (ok) {
          await audit.record(t, {
            actorEmpId: emp.empId,
            action: 'employee.telegram_linked',
            entity: 'employee',
            entityId: emp.empId,
            before: { telegramChatId: null },
            after: { telegramChatId: chatId },
            channel,
          });
        }
        return ok;
      });
      if (!linked) return { kind: 'emp_linked_elsewhere' };

      await kv.del(pendingKey(chatId));
      await kv.del(failKey(chatId));
      return { kind: 'linked', employee: { ...emp, telegramChatId: chatId } };
    },

    async findCandidates(ref: AssigneeRef, departmentHint: string | null): Promise<AssigneeCandidate[]> {
      const found = new Map<string, Employee>();
      if (ref.empId) {
        const emp = await repo.findById(db, ref.empId.trim());
        if (emp?.active) found.set(emp.empId, emp);
      }
      const name = stripHonorifics(ref.name ?? '');
      if (name) {
        let matches = await repo.searchActiveByName(db, name, MAX_REVIEW_CANDIDATES);
        if (matches.length === 0) {
          const all = await repo.listActive(db);
          const wanted = compactName(name);
          matches = all.filter((e) => wanted && compactName(e.name).includes(wanted));
          if (matches.length === 0) {
            const tokens = nameTokens(name).filter((t) => t.length >= 3);
            matches = all.filter((e) => nameTokens(e.name).some((t) => tokens.includes(t)));
          }
        }
        for (const m of matches) found.set(m.empId, m);
      }
      const wanted = name ? compactName(name) : null;
      return [...found.values()]
        .map((employee) => ({
          employee,
          exactName: wanted !== null && compactName(employee.name) === wanted,
          departmentMatch: departmentMatches(employee.department, departmentHint),
        }))
        .sort(
          (a, b) =>
            Number(b.exactName) - Number(a.exactName) ||
            Number(b.departmentMatch) - Number(a.departmentMatch) ||
            a.employee.name.localeCompare(b.employee.name) ||
            a.employee.empId.localeCompare(b.employee.empId),
        )
        .slice(0, MAX_REVIEW_CANDIDATES);
    },

    searchDirectory: (query: string, limit = 50) => repo.searchDirectory(db, query, limit),

    listActive: () => repo.listActive(db),

    async listActiveByRole(role: Role): Promise<Employee[]> {
      return repo.findActiveByRole(db, role);
    },

    async resolveAssignee(ref: AssigneeRef): Promise<AssigneeResolution> {
      if (ref.empId) {
        const emp = await repo.findById(db, ref.empId.trim());
        if (emp?.active) return { kind: 'found', employee: emp };
        if (!ref.name) return { kind: 'not_found', query: ref.empId };
      }
      const name = stripHonorifics(ref.name ?? '');
      if (!name) return { kind: 'not_found', query: ref.name?.trim() || (ref.empId ?? '') };

      let matches = await repo.searchActiveByName(db, name, MAX_NAME_CANDIDATES + 1);
      if (matches.length === 0) {
        const wanted = compactName(name);
        matches = (await repo.listActive(db)).filter((e) => compactName(e.name).includes(wanted));
      }
      if (matches.length === 0) return { kind: 'not_found', query: name };
      if (matches.length === 1) return { kind: 'found', employee: matches[0]! };
      const exact = matches.filter((m) => compactName(m.name) === compactName(name));
      if (exact.length === 1) return { kind: 'found', employee: exact[0]! };
      return { kind: 'ambiguous', candidates: matches.slice(0, MAX_NAME_CANDIDATES) };
    },
  };
}
