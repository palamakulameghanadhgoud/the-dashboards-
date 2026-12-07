import type { Employee } from '@prisma/client';
import { assertCan, Permission, type Actor } from '../../auth/rbac.js';
import type { Db } from '../../db/prisma.js';
import { ValidationError } from '../../utils/errors.js';
import { escapeHtml } from '../../utils/format.js';
import type { AuditService } from '../audit/service.js';
import type { EmployeeService } from '../employees/service.js';
import type { NotificationService } from '../notifications/service.js';
import { NotificationType } from '../notifications/types.js';
import { isHod, resolveRecipients, type RecipientQuery } from './recipients.js';

const MAX_MESSAGE = 1500;
const MAX_RECIPIENTS = 400;

export interface MessageResult {
  delivered: Employee[];
  notLinked: Employee[];
  failed: Employee[];
}

export interface ContactsServiceDeps {
  db: Db;
  employees: EmployeeService;
  audit: AuditService;
  notifications: NotificationService;
}

export function createContactsService({ db, employees, audit, notifications }: ContactsServiceDeps) {
  return {
    async directory(actor: Actor): Promise<{ people: Employee[]; hods: Employee[] }> {
      assertCan(actor, Permission.ContactStaff);
      const people = (await employees.listActive()).filter((e) => e.empId !== actor.empId);
      const hods = people
        .filter((e) => e.role === 'employee' && isHod(e))
        .sort((a, b) => (a.department ?? '').localeCompare(b.department ?? '') || a.name.localeCompare(b.name));
      return { people, hods };
    },

    async resolve(actor: Actor, q: RecipientQuery): Promise<Employee[]> {
      assertCan(actor, Permission.ContactStaff);
      return resolveRecipients(await employees.listActive(), q, actor.empId);
    },

    async message(actor: Actor, q: RecipientQuery, text: string, channel: 'dashboard' | 'telegram' = 'dashboard'): Promise<MessageResult> {
      assertCan(actor, Permission.ContactStaff);
      const body = text.trim().slice(0, MAX_MESSAGE);
      if (!body) throw new ValidationError('empty', 'Type a message first.');
      const people = resolveRecipients(await employees.listActive(), q, actor.empId);
      if (people.length === 0) throw new ValidationError('nobody', 'Pick at least one person or department.');
      if (people.length > MAX_RECIPIENTS) throw new ValidationError('too many', `Message at most ${MAX_RECIPIENTS} people at once.`);
      const sender = await employees.getById(actor.empId);
      const result: MessageResult = { delivered: [], notLinked: [], failed: [] };
      for (const e of people) {
        const r = await notifications.sendToEmployee(
          e,
          NotificationType.DirectMessage,
          { text: `📣 <b>Message from ${escapeHtml(sender?.name ?? 'the Principal’s office')}</b> (Principal’s office)\n\n${escapeHtml(body)}` },
          { from: actor.empId },
        );
        if (r.delivered) result.delivered.push(e);
        else if (r.reason === 'not_linked') result.notLinked.push(e);
        else result.failed.push(e);
      }
      await audit.record(db, {
        actorEmpId: actor.empId,
        action: 'contacts.messaged',
        entity: 'message',
        entityId: 'bulk',
        after: { recipients: people.length, delivered: result.delivered.length, notLinked: result.notLinked.length, text: body.slice(0, 200) },
        channel,
      });
      return result;
    },
  };
}

export type ContactsService = ReturnType<typeof createContactsService>;
