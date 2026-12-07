import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { Role, type Channel, type Employee } from '@prisma/client';
import {
  LINK_LOCKOUT_SECONDS,
  LINK_MAX_FAILED_ATTEMPTS,
  LINK_STATE_TTL_SECONDS,
  MAX_NAME_CANDIDATES,
} from '../../config/constants.js';
import type { Db, TxRunner } from '../../db/prisma.js';
import type { KeyValueStore } from '../../db/redis.js';
import { maskEmail, type Mailer } from '../mail/mailer.js';
import type { AuditService } from '../audit/service.js';
import type { EmployeeRepository } from './repository.js';
import type {
  AssigneeCandidate,
  AssigneeRef,
  AssigneeResolution,
  BeginLinkResult,
  LinkResult,
} from './types.js';

export interface EmployeeServiceDeps {
  db: Db;
  tx: TxRunner;
  repo: EmployeeRepository;
  audit: AuditService;
  kv: KeyValueStore;
  mailer?: Mailer;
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

const pendingKey = (chatId: bigint) => `link:code:${chatId}`;
const sentKey = (empId: string) => `link:sent:${empId}`;
const LINK_MAX_CODES_PER_HOUR = 3;
const codeHash = (chatId: bigint, code: string) => createHash('sha256').update(`${chatId}:${code}`).digest('hex');
const failKey = (chatId: bigint) => `link:fail:${chatId}`;

export function createEmployeeService({ db, tx, repo, audit, kv, mailer }: EmployeeServiceDeps) {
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

    getActiveByEmail: async (email: string): Promise<Employee | null> => {
      const emp = await db.employee.findUnique({ where: { email: email.trim().toLowerCase() } });
      return emp?.active ? emp : null;
    },

    getByIds: (empIds: string[]) => repo.findByIds(db, empIds),

    async getPrincipal(): Promise<Employee | null> {
      const [principal] = await repo.findActiveByRole(db, Role.principal);
      return principal ?? null;
    },

    /**
     * Step 1 of linking Telegram: the person types their employee ID and we email a one-time
     * code to the college address on file. Only someone who can read that mailbox can link.
     */
    async beginLink(chatId: bigint, empIdInput: string): Promise<BeginLinkResult> {
      const existing = await repo.findByChatId(db, chatId);
      if (existing) return { kind: 'already_linked', employee: existing };
      if (await isLocked(chatId)) return { kind: 'locked' };
      const emp = await repo.findById(db, empIdInput.trim());
      if (!emp || !emp.active) {
        const failed = await registerFailure(chatId);
        return failed.kind === 'locked' ? failed : { kind: 'not_found' };
      }
      if (emp.telegramChatId !== null) return { kind: 'emp_linked_elsewhere' };
      if (!emp.email) return { kind: 'no_email' };
      const sends = await kv.incrWithTtl(sentKey(emp.empId), LINK_LOCKOUT_SECONDS);
      if (sends > LINK_MAX_CODES_PER_HOUR) return { kind: 'rate_limited' };

      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      await kv.set(pendingKey(chatId), JSON.stringify({ empId: emp.empId, hash: codeHash(chatId, code) }), LINK_STATE_TTL_SECONDS);
      const sent = mailer
        ? await mailer.send({
            to: emp.email,
            subject: `Your Campus Assistant code: ${code}`,
            text: [
              `Hello ${emp.name},`,
              '',
              `Your code to link Telegram with the KLH Principal's office assistant is: ${code}`,
              '',
              `Type it in the Telegram chat with the bot. It expires in ${LINK_STATE_TTL_SECONDS / 60} minutes.`,
              "If you didn't ask for this, ignore this email; nothing will be linked.",
            ].join('\n'),
          })
        : false;
      return { kind: 'code_sent', maskedEmail: maskEmail(emp.email), delivered: sent };
    },

    /** Step 2: the person types the 6-digit code from their email. */
    async verifyCode(chatId: bigint, code: string, channel: Channel): Promise<LinkResult> {
      const existing = await repo.findByChatId(db, chatId);
      if (existing) return { kind: 'already_linked', employee: existing };
      if (await isLocked(chatId)) return { kind: 'locked' };
      const raw = await kv.get(pendingKey(chatId));
      if (!raw) return { kind: 'no_pending_request' };
      const pending = JSON.parse(raw) as { empId: string; hash: string };
      const given = Buffer.from(codeHash(chatId, code.trim()));
      const expected = Buffer.from(pending.hash);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
        const fails = await kv.incrWithTtl(failKey(chatId), LINK_LOCKOUT_SECONDS);
        if (fails >= LINK_MAX_FAILED_ATTEMPTS) {
          await kv.del(pendingKey(chatId));
          return { kind: 'locked' };
        }
        return { kind: 'verification_failed', attemptsLeft: LINK_MAX_FAILED_ATTEMPTS - fails };
      }

      const emp = await repo.findById(db, pending.empId);
      if (!emp || !emp.active) return registerFailure(chatId);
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
            after: { telegramChatId: chatId, verifiedBy: 'email_code' },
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

    async hasPendingCode(chatId: bigint): Promise<boolean> {
      return (await kv.get(pendingKey(chatId))) !== null;
    },

    async cancelLink(chatId: bigint): Promise<void> {
      await kv.del(pendingKey(chatId));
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
