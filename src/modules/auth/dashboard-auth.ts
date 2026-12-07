import { createHash, randomBytes } from 'node:crypto';
import type { Employee } from '@prisma/client';
import { assertCan, can, Permission, type Actor } from '../../auth/rbac.js';
import { DASHBOARD_LOGIN_TTL_SECONDS, DASHBOARD_SESSION_TTL_SECONDS } from '../../config/constants.js';
import type { Db } from '../../db/prisma.js';
import type { KeyValueStore } from '../../db/redis.js';
import type { AuditService } from '../audit/service.js';
import type { EmployeeService } from '../employees/service.js';

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const loginKey = (token: string) => `dash:login:${digest(token)}`;
const sessionKey = (sid: string) => `dash:sess:${digest(sid)}`;
const newSecret = () => randomBytes(32).toString('base64url');

export interface DashboardAuthDeps {
  db: Db;
  kv: KeyValueStore;
  employees: EmployeeService;
  audit: AuditService;
  dashboardUrl: string;
}

export type DashboardAuth = ReturnType<typeof createDashboardAuth>;

export function createDashboardAuth({ db, kv, employees, audit, dashboardUrl }: DashboardAuthDeps) {
  async function activeDashboardUser(empId: string | null): Promise<Employee | null> {
    if (!empId) return null;
    const emp = await employees.getById(empId);
    return emp && can(emp, Permission.DashboardView) ? emp : null;
  }

  async function startSession(employee: Employee, method: string): Promise<string> {
    const sessionId = newSecret();
    await kv.set(sessionKey(sessionId), employee.empId, DASHBOARD_SESSION_TTL_SECONDS);
    await audit.record(db, {
      actorEmpId: employee.empId,
      action: 'dashboard.login',
      entity: 'employee',
      entityId: employee.empId,
      after: { method },
      channel: 'dashboard',
    });
    return sessionId;
  }

  return {
    sessionTtlSeconds: DASHBOARD_SESSION_TTL_SECONDS,
    loginLinkTtlMinutes: DASHBOARD_LOGIN_TTL_SECONDS / 60,

    async createLoginLink(actor: Actor): Promise<string> {
      assertCan(actor, Permission.DashboardView);
      const token = newSecret();
      await kv.set(loginKey(token), actor.empId, DASHBOARD_LOGIN_TTL_SECONDS);
      return `${dashboardUrl}/login#token=${token}`;
    },

    async exchange(token: string): Promise<{ sessionId: string; employee: Employee } | null> {
      if (!TOKEN_RE.test(token)) return null;
      const employee = await activeDashboardUser(await kv.getDel(loginKey(token)));
      if (!employee) return null;
      return { sessionId: await startSession(employee, 'telegram_link'), employee };
    },

    /** Starts a session for someone already verified another way (e.g. Google sign-in). */
    async signInVerified(empId: string, method: string): Promise<{ sessionId: string; employee: Employee } | null> {
      const employee = await activeDashboardUser(empId);
      if (!employee) return null;
      return { sessionId: await startSession(employee, method), employee };
    },

    async resolve(sessionId: string | undefined): Promise<Employee | null> {
      if (!sessionId || !TOKEN_RE.test(sessionId)) return null;
      return activeDashboardUser(await kv.get(sessionKey(sessionId)));
    },

    async logout(sessionId: string | undefined): Promise<void> {
      if (sessionId && TOKEN_RE.test(sessionId)) await kv.del(sessionKey(sessionId));
    },
  };
}
