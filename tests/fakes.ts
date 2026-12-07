import type { Employee, Role, Task } from '@prisma/client';
import { pino } from 'pino';
import { vi } from 'vitest';
import type { Db, TxRunner } from '../src/db/prisma.js';
import type { KeyValueStore } from '../src/db/redis.js';
import type { AuditRepository } from '../src/modules/audit/repository.js';
import { createAuditService } from '../src/modules/audit/service.js';
import type { AuditEntry } from '../src/modules/audit/types.js';
import type { EmployeeRepository } from '../src/modules/employees/repository.js';
import { createEmployeeService } from '../src/modules/employees/service.js';
import type { Mailer, MailMessage } from '../src/modules/mail/mailer.js';
import type {
  NotificationLogEntry,
  NotificationRepository,
} from '../src/modules/notifications/repository.js';
import { createNotificationService } from '../src/modules/notifications/service.js';
import type { MessageSender, OutboundMessage } from '../src/modules/notifications/types.js';
import { createAssignDraftStore } from '../src/modules/tasks/draft-store.js';
import type { TaskRepository } from '../src/modules/tasks/repository.js';
import { createTaskService } from '../src/modules/tasks/service.js';
import { OPEN_STATUSES } from '../src/modules/tasks/types.js';

export const silentLogger = pino({ level: 'silent' });

export function employee(empId: string, name: string, role: Role, extra: Partial<Employee> = {}): Employee {
  return {
    empId,
    name,
    role,
    department: 'Dept',
    designation: null,
    telegramChatId: BigInt(Number(empId) * 10),
    phone: `90000${empId.padStart(5, '0')}`,
    email: null,
    salutation: null,
    active: true,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...extra,
  };
}

export const PRINCIPAL = employee('1001', 'Dr. Kavitha Rao', 'principal');
export const PA = employee('1002', 'Sunita Lakshmi', 'pa');
export const RAVI_KUMAR = employee('2041', 'Ravi Kumar', 'employee');
export const PRIYA = employee('2042', 'Priya Sharma', 'employee');
export const RAVI_TEJA = employee('2044', 'Ravi Teja', 'employee');
export const UNLINKED = employee('2045', 'Meena Iyer', 'employee', { telegramChatId: null });
export const INACTIVE = employee('2099', 'Old Staff', 'employee', { active: false });

export function memoryKv(): KeyValueStore {
  const store = new Map<string, string>();
  return {
    get: async (k) => store.get(k) ?? null,
    set: async (k, v) => {
      store.set(k, v);
    },
    getDel: async (k) => {
      const v = store.get(k) ?? null;
      store.delete(k);
      return v;
    },
    del: async (k) => {
      store.delete(k);
    },
    setIfAbsent: async (k, v) => {
      if (store.has(k)) return false;
      store.set(k, v);
      return true;
    },
    incrWithTtl: async (k) => {
      const next = Number(store.get(k) ?? 0) + 1;
      store.set(k, String(next));
      return next;
    },
  };
}

export function memoryEmployeeRepo(seed: Employee[]): EmployeeRepository & { rows: Map<string, Employee> } {
  const rows = new Map(seed.map((e) => [e.empId, { ...e }]));
  return {
    rows,
    findById: async (_db, id) => rows.get(id) ?? null,
    findByIds: async (_db, ids) => ids.map((id) => rows.get(id)).filter((e): e is Employee => !!e),
    findByChatId: async (_db, chatId) => [...rows.values()].find((e) => e.telegramChatId === chatId) ?? null,
    searchActiveByName: async (_db, name, limit) => {
      const tokens = name.toLowerCase().split(/\s+/);
      return [...rows.values()]
        .filter((e) => e.active && tokens.every((t) => e.name.toLowerCase().includes(t)))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, limit);
    },
    listActive: async () =>
      [...rows.values()].filter((e) => e.active).sort((a, b) => a.name.localeCompare(b.name)),
    searchDirectory: async (_db, query, limit) =>
      [...rows.values()]
        .filter((e) => e.active && e.name.toLowerCase().includes(query.toLowerCase()))
        .slice(0, limit),
    create: async (_db, data) => {
      const e = employee(data.empId, data.name, data.role ?? 'employee', data as Partial<Employee>);
      rows.set(e.empId, e);
      return e;
    },
    update: async (_db, empId, data) => {
      const e = rows.get(empId)!;
      Object.assign(e, data);
      return { ...e };
    },
    listAll: async () => [...rows.values()],
    findActiveByRole: async (_db, role) => [...rows.values()].filter((e) => e.role === role && e.active),
    linkTelegram: async (_db, empId, chatId) => {
      const e = rows.get(empId);
      if (!e || !e.active || e.telegramChatId !== null) return false;
      e.telegramChatId = chatId;
      return true;
    },
  };
}

export function memoryTaskRepo(employees: Map<string, Employee>): TaskRepository & {
  rows: Task[];
  updates: { taskId: number; empId: string; status: string; note: string | null }[];
} {
  const rows: Task[] = [];
  const updates: { taskId: number; empId: string; status: string; note: string | null }[] = [];
  return {
    rows,
    updates,
    create: async (_db, data) => {
      const task: Task = {
        id: rows.length + 1,
        title: data.title,
        description: data.description ?? null,
        assignedBy: data.assignedBy,
        assignedVia: data.assignedVia ?? 'direct',
        createdBy: data.createdBy,
        assigneeEmpId: data.assigneeEmpId,
        dueAt: data.dueAt ? new Date(data.dueAt) : null,
        priority: data.priority ?? 'medium',
        status: data.status ?? 'open',
        followupId: data.followupId ?? null,
        completedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(task);
      return { ...task };
    },
    findById: async (_db, id) => {
      const t = rows.find((r) => r.id === id);
      return t ? { ...t } : null;
    },
    transitionStatus: async (_db, id, from, to, at) => {
      const t = rows.find((r) => r.id === id && r.status === from);
      if (!t) return null;
      t.status = to;
      t.completedAt = to === 'done' ? at : null;
      return { ...t };
    },
    addUpdate: async (_db, u) => {
      updates.push(u);
    },
    updateOpenFields: async (_db, id, data) => {
      const t = rows.find((r) => r.id === id && OPEN_STATUSES.includes(r.status));
      if (!t) return null;
      Object.assign(t, Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)));
      return { ...t };
    },
    reassign: async (_db, id, from, to) => {
      const t = rows.find((r) => r.id === id && r.assigneeEmpId === from && OPEN_STATUSES.includes(r.status));
      if (!t) return null;
      t.assigneeEmpId = to;
      t.status = 'open';
      return { ...t };
    },
    listOpenForAssignee: async (_db, empId) =>
      rows.filter((r) => r.assigneeEmpId === empId && OPEN_STATUSES.includes(r.status)),
    listAllOpen: async () =>
      rows
        .filter((r) => OPEN_STATUSES.includes(r.status))
        .map((r) => ({ ...r, assignee: employees.get(r.assigneeEmpId)! })),
  };
}

export function buildHarness(opts: { now?: Date; seed?: Employee[] } = {}) {
  const now = opts.now ?? new Date('2026-12-07T04:30:00.000Z');
  const db = {} as Db;
  const tx: TxRunner = (fn) => fn(db);
  const kv = memoryKv();

  const auditEntries: AuditEntry[] = [];
  const auditRepo: AuditRepository = {
    insert: async (_db, entry) => {
      auditEntries.push(entry);
    },
  };
  const audit = createAuditService(auditRepo);

  const employeeRepo = memoryEmployeeRepo(
    opts.seed ?? [PRINCIPAL, PA, RAVI_KUMAR, PRIYA, RAVI_TEJA, UNLINKED, INACTIVE],
  );
  const mails: MailMessage[] = [];
  const mailer: Mailer = {
    configured: true,
    send: async (m) => {
      mails.push(m);
      return true;
    },
  };
  const employees = createEmployeeService({ db, tx, repo: employeeRepo, audit, kv, mailer });

  const sent: { chatId: bigint; message: OutboundMessage }[] = [];
  const sender: MessageSender = {
    send: vi.fn(async (chatId: bigint, message: OutboundMessage) => {
      sent.push({ chatId, message });
      return { messageId: sent.length };
    }),
  };
  const notificationLog: NotificationLogEntry[] = [];
  const notificationRepo: NotificationRepository = {
    log: async (_db, entry) => {
      notificationLog.push(entry);
    },
  };
  const notifications = createNotificationService({
    db,
    repo: notificationRepo,
    sender,
    logger: silentLogger,
  });

  const taskRepo = memoryTaskRepo(employeeRepo.rows);
  const tasks = createTaskService({
    db,
    tx,
    repo: taskRepo,
    employees,
    audit,
    notifications,
    drafts: createAssignDraftStore(kv),
    kv,
    clock: () => now,
  });

  return { now, kv, employees, employeeRepo, tasks, taskRepo, auditEntries, sent, sender, notificationLog, mails };
}
