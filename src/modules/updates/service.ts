import type { Employee, OfficeUpdate } from '@prisma/client';
import { assertCan, Permission, type Actor } from '../../auth/rbac.js';
import type { Db, TxRunner } from '../../db/prisma.js';
import { NotFoundError, ValidationError } from '../../utils/errors.js';
import type { AuditService } from '../audit/service.js';
import type { EmployeeService } from '../employees/service.js';
import type { NotificationService } from '../notifications/service.js';
import { officeUpdateMessage } from '../notifications/templates.js';
import { NotificationType } from '../notifications/types.js';

export type UpdateWithAuthor = OfficeUpdate & { author: Employee };

export interface UpdatesServiceDeps {
  db: Db;
  tx: TxRunner;
  employees: EmployeeService;
  audit: AuditService;
  notifications: NotificationService;
  dashboardUrl: string;
}

export type UpdatesService = ReturnType<typeof createUpdatesService>;

const MAX_BODY = 2000;

export function createUpdatesService({ db, tx, employees, audit, notifications, dashboardUrl }: UpdatesServiceDeps) {
  return {
    async recent(actor: Actor, limit = 50): Promise<UpdateWithAuthor[]> {
      assertCan(actor, Permission.DashboardView);
      return db.officeUpdate.findMany({ include: { author: true }, orderBy: { id: 'desc' }, take: limit });
    },

    async post(
      actor: Actor,
      input: { body: string; important: boolean; taskId: number | null },
    ): Promise<UpdateWithAuthor> {
      assertCan(actor, Permission.UpdatePost);
      const body = input.body.trim();
      if (!body) throw new ValidationError('empty update', 'Write the update first.');
      if (body.length > MAX_BODY) throw new ValidationError('update too long', `Keep updates under ${MAX_BODY} characters.`);
      if (input.taskId !== null && !(await db.task.findUnique({ where: { id: input.taskId } }))) {
        throw new NotFoundError('task', input.taskId);
      }
      const created = await tx(async (t) => {
        const row = await t.officeUpdate.create({
          data: { authorEmpId: actor.empId, body, important: input.important, taskId: input.taskId },
          include: { author: true },
        });
        await audit.record(t, {
          actorEmpId: actor.empId,
          action: 'update.posted',
          entity: 'update',
          entityId: row.id,
          after: { important: row.important, taskId: row.taskId },
          channel: 'dashboard',
        });
        return row;
      });
      if (created.important) {
        const principal = await employees.getPrincipal();
        if (principal) {
          await notifications.sendToEmployee(
            principal,
            NotificationType.OfficeUpdate,
            officeUpdateMessage(created.author, body, dashboardUrl),
            { updateId: created.id },
          );
        }
      }
      return created;
    },
  };
}
