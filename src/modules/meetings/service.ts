import { randomUUID } from 'node:crypto';
import type { Channel, Employee, Meeting, MeetingSeries, Prisma } from '@prisma/client';
import { DateTime } from 'luxon';
import { assertCan, Permission, type Actor } from '../../auth/rbac.js';
import { IST_ZONE } from '../../config/timezone.js';
import type { MinutesWriter } from '../../ai/minutes.js';
import { MinutesError } from '../../ai/minutes.js';
import type { SttClient } from '../../ai/stt.js';
import type {
  MeetingCandidateDto,
  MeetingDetailDto,
  MeetingSummaryDto,
  MinutesItemDto,
} from '../../dashboard/contract.js';
import { personDto, taskDto } from '../../dashboard/mappers.js';
import type { Db, TxRunner } from '../../db/prisma.js';
import type { KeyValueStore } from '../../db/redis.js';
import { formatIst } from '../../utils/dates.js';
import { ConflictError, NotFoundError, ValidationError } from '../../utils/errors.js';
import { escapeHtml } from '../../utils/format.js';
import type { Logger } from '../../utils/logger.js';
import type { AuditService } from '../audit/service.js';
import type { EmployeeService } from '../employees/service.js';
import { aliasKey, type AliasRepository } from '../intake/aliases.js';
import type { AudioFetcher } from '../intake/types.js';
import type { TaskRow } from '../insights/repository.js';
import type { NotificationService } from '../notifications/service.js';
import { taskAssignedMessage } from '../notifications/templates.js';
import { NotificationType } from '../notifications/types.js';
import type { TaskRepository } from '../tasks/repository.js';
import { OPEN_STATUSES } from '../tasks/types.js';
import {
  MeetingProcessingError,
  parseMinutes,
  type MeetingAudioStore,
  type MeetingQueue,
  type MinutesDoc,
  type ScheduleInput,
} from './types.js';

const CAPTURE_TTL_SECONDS = 3 * 3600;
const PART_CACHE_TTL_SECONDS = 3 * 24 * 3600;
const MAX_NOTES = 60_000;
const TELEGRAM_LIMIT = 3900;
const captureKey = (empId: string) => `mt:capture:${empId}`;
const TASK_INCLUDE = { assignee: true, assigner: true, creator: true } as const;
const DEFAULT_SERIES = 'General meetings';

type MeetingFull = Meeting & { series: MeetingSeries; attendees: { employee: Employee }[] };

export interface MeetingServiceDeps {
  db: Db;
  tx: TxRunner;
  employees: EmployeeService;
  tasks: TaskRepository;
  aliases: AliasRepository;
  audit: AuditService;
  notifications: NotificationService;
  kv: KeyValueStore;
  writer: MinutesWriter;
  stt: SttClient | null;
  telegramAudio: AudioFetcher;
  store: MeetingAudioStore;
  queue: MeetingQueue;
  dashboardUrl: string;
  logger: Logger;
  clock?: () => Date;
}

export type MeetingService = ReturnType<typeof createMeetingService>;

const clean = (v: string | null | undefined, max: number) => {
  const t = v?.trim();
  return t ? t.slice(0, max) : null;
};

const titleOf = (m: Meeting & { series: MeetingSeries }) => m.title ?? m.series.name;

function istLabel(d: Date): string {
  return DateTime.fromJSDate(d, { zone: IST_ZONE }).toFormat('ccc d LLL yyyy, h:mm a');
}

function cut(text: string): string {
  return text.length > TELEGRAM_LIMIT ? `${text.slice(0, TELEGRAM_LIMIT)}…` : text;
}

export function createMeetingService(deps: MeetingServiceDeps) {
  const { db, tx, employees, tasks, aliases, audit, notifications, kv, writer, stt, telegramAudio, store, queue, dashboardUrl, logger } = deps;
  const clock = deps.clock ?? (() => new Date());

  const loadFull = (id: number): Promise<MeetingFull | null> =>
    db.meeting.findUnique({ where: { id }, include: { series: true, attendees: { include: { employee: true } } } });

  async function requireMeeting(id: number): Promise<MeetingFull> {
    const m = await loadFull(id);
    if (!m) throw new NotFoundError('meeting', id);
    return m;
  }

  function assertNotApproved(m: Meeting): void {
    if (m.status === 'approved') throw new ValidationError('approved', 'These minutes are already approved and can no longer be changed.');
  }

  async function seriesFor(t: Db, name: string, members: string[]): Promise<MeetingSeries> {
    return t.meetingSeries.upsert({
      where: { name },
      create: { name, memberEmpIds: members },
      update: {},
    });
  }

  async function activeEmployees(empIds: string[]): Promise<Employee[]> {
    const unique = [...new Set(empIds.map((e) => e.trim()).filter(Boolean))];
    const found = unique.length ? await employees.getByIds(unique) : [];
    const active = found.filter((e) => e.active);
    const missing = unique.filter((id) => !active.some((e) => e.empId === id));
    if (missing.length) throw new ValidationError('bad attendees', `Not active employees: ${missing.join(', ')}`);
    return active;
  }

  function summaryDto(m: Meeting & { series: MeetingSeries; _count?: { attendees: number }; attendees?: unknown[] }): MeetingSummaryDto {
    const doc = parseMinutes(m.momJson);
    return {
      id: m.id,
      title: titleOf(m),
      series: m.series.name,
      scheduledAt: m.scheduledAt.toISOString(),
      status: m.status,
      attendeeCount: m._count?.attendees ?? m.attendees?.length ?? 0,
      audioParts: m.audioFileIds.length,
      hasNotes: Boolean(m.notes?.trim()),
      actionItems: doc?.actionItems.length ?? 0,
      approvalRequested: m.approvalRequestedAt !== null,
      approvedAt: m.approvedAt?.toISOString() ?? null,
    };
  }

  async function carriedForwardTasks(m: Meeting) {
    return db.task.findMany({
      where: {
        status: { in: OPEN_STATUSES },
        followup: { seriesId: m.seriesId, meeting: { scheduledAt: { lt: m.scheduledAt } } },
      },
      include: TASK_INCLUDE,
      orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
    }) as Promise<TaskRow[]>;
  }

  async function notifyPas(build: () => { text: string }, type: NotificationType, payload: Prisma.InputJsonObject) {
    const pas = await employees.listActiveByRole('pa');
    const targets = pas.length ? pas : [await employees.getPrincipal()].filter((e): e is Employee => e !== null);
    await Promise.all(targets.map((p) => notifications.sendToEmployee(p, type, build(), payload)));
  }

  async function transcribeParts(m: Meeting): Promise<string | null> {
    if (m.audioFileIds.length === 0) return null;
    if (!stt) throw new MeetingProcessingError('Voice transcription is not configured (GROQ_API_KEY).', false);
    const parts: string[] = [];
    for (const [i, ref] of m.audioFileIds.entries()) {
      const cacheKey = `mt:tr:${m.id}:${i}:${ref}`;
      let text = await kv.get(cacheKey);
      if (text === null) {
        try {
          let data: Buffer;
          let filename: string;
          if (ref.startsWith('tg:')) {
            const f = await telegramAudio.download(ref.slice(3));
            data = f.data;
            filename = f.filename;
          } else {
            data = await store.read(ref);
            filename = ref.split('/').pop() ?? 'audio.ogg';
          }
          text = (await stt.transcribe(data, filename)).trim();
        } catch (err) {
          throw new MeetingProcessingError(`Could not transcribe recording part ${i + 1}. It will be retried.`, true, { cause: err });
        }
        await kv.set(cacheKey, text, PART_CACHE_TTL_SECONDS);
      }
      if (text) parts.push(m.audioFileIds.length > 1 ? `[Part ${i + 1}]\n${text}` : text);
    }
    return parts.join('\n\n') || null;
  }

  async function resolveOwners(doc: Awaited<ReturnType<MinutesWriter['write']>>, attendeeIds: Set<string>): Promise<MinutesItemDto[]> {
    const out: MinutesItemDto[] = [];
    for (const item of doc.actionItems) {
      const found = await employees.findCandidates({ empId: item.ownerEmpId, name: item.ownerName }, item.departmentHint);
      const ids = found.map((c) => c.employee.empId);
      if (item.ownerName) {
        for (const empId of (await aliases.lookup(db, aliasKey(item.ownerName))).keys()) if (!ids.includes(empId)) ids.push(empId);
      }
      const active = ids.length ? (await employees.getByIds(ids)).filter((e) => e.active).map((e) => e.empId) : [];
      const candidateEmpIds = ids.filter((id) => active.includes(id));
      candidateEmpIds.sort((a, b) => Number(attendeeIds.has(b)) - Number(attendeeIds.has(a)));
      const matchKind = candidateEmpIds.length === 0 ? 'none' : candidateEmpIds.length === 1 ? 'single' : 'multiple';
      out.push({
        key: randomUUID().slice(0, 8),
        title: item.title,
        ownerName: item.ownerName,
        ownerEmpIds: matchKind === 'single' ? [candidateEmpIds[0]!] : [],
        matchKind,
        candidateEmpIds,
        departmentHint: item.departmentHint,
        duePhrase: item.duePhrase,
        dueAt: item.dueAt?.toISOString() ?? null,
        priority: item.priority,
      });
    }
    return out;
  }

  async function validateOwners(doc: MinutesDoc): Promise<Map<string, Employee>> {
    const missing = doc.actionItems.filter((i) => i.ownerEmpIds.length === 0).map((i) => `“${i.title}”`);
    if (missing.length) {
      throw new ValidationError('owners missing', `Choose who will do: ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ` and ${missing.length - 3} more` : ''}.`);
    }
    const owners = await activeEmployees(doc.actionItems.flatMap((i) => i.ownerEmpIds));
    return new Map(owners.map((e) => [e.empId, e]));
  }

  function minutesMessage(m: MeetingFull, doc: MinutesDoc, owners: Map<string, Employee>): string {
    const section = (title: string, items: string[]) => (items.length ? ['', `<b>${title}</b>`, ...items.map((x) => `• ${escapeHtml(x)}`)].join('\n') : null);
    return cut(
      [
        `📝 <b>Minutes — ${escapeHtml(titleOf(m))}</b>`,
        istLabel(m.scheduledAt),
        '',
        escapeHtml(doc.crux),
        section('Decisions', doc.decisions),
        doc.actionItems.length
          ? [
              '',
              '<b>Action items</b>',
              ...doc.actionItems.map((i) => {
                const names = i.ownerEmpIds.map((e) => owners.get(e)?.name ?? e).join(', ');
                return `• ${escapeHtml(i.title)} — ${escapeHtml(names)}${i.dueAt ? ` · by ${formatIst(new Date(i.dueAt))}` : ''}`;
              }),
            ].join('\n')
          : null,
        section('Open questions', doc.openQuestions),
        section('For the next meeting', doc.nextAgenda),
      ]
        .filter((l) => l !== null)
        .join('\n'),
    );
  }

  return {
    async list(actor: Actor, tab: 'upcoming' | 'minutes' | 'history'): Promise<MeetingSummaryDto[]> {
      assertCan(actor, Permission.DashboardView);
      const where: Prisma.MeetingWhereInput =
        tab === 'upcoming'
          ? { status: { in: ['scheduled', 'recording'] } }
          : tab === 'minutes'
            ? { status: { in: ['processing', 'failed', 'draft'] } }
            : { status: 'approved' };
      const rows = await db.meeting.findMany({
        where,
        include: { series: true, _count: { select: { attendees: true } } },
        orderBy: { scheduledAt: tab === 'upcoming' ? 'asc' : 'desc' },
        take: 200,
      });
      return rows.map(summaryDto);
    },

    async detail(actor: Actor, id: number): Promise<MeetingDetailDto> {
      assertCan(actor, Permission.DashboardView);
      const m = await requireMeeting(id);
      const doc = parseMinutes(m.momJson);
      const now = clock();
      const [carried, created, previous, editor, approver] = await Promise.all([
        carriedForwardTasks(m),
        db.task.findMany({ where: { followup: { meetingId: m.id } }, include: TASK_INCLUDE, orderBy: { id: 'asc' } }) as Promise<TaskRow[]>,
        db.meeting.findMany({
          where: { seriesId: m.seriesId, id: { not: m.id }, scheduledAt: { lt: m.scheduledAt } },
          include: { series: true, _count: { select: { attendees: true } } },
          orderBy: { scheduledAt: 'desc' },
          take: 10,
        }),
        m.editedBy ? employees.getById(m.editedBy) : null,
        m.approvedBy ? employees.getById(m.approvedBy) : null,
      ]);
      const attendeeIds = new Set(m.attendees.map((a) => a.employee.empId));
      const candidates: Record<string, MeetingCandidateDto> = {};
      if (doc) {
        const ids = [...new Set(doc.actionItems.flatMap((i) => [...i.candidateEmpIds, ...i.ownerEmpIds]))];
        const people = ids.length ? await employees.getByIds(ids) : [];
        for (const item of doc.actionItems) {
          const hits = item.ownerName ? await aliases.lookup(db, aliasKey(item.ownerName)) : new Map();
          for (const p of people) {
            if (!item.candidateEmpIds.includes(p.empId) && !item.ownerEmpIds.includes(p.empId)) continue;
            const key = `${item.key}:${p.empId}`;
            const exactName = item.ownerName ? p.name.toLowerCase().replace(/[^a-z]/g, '').includes(item.ownerName.toLowerCase().replace(/[^a-z]/g, '')) : false;
            candidates[key] = {
              ...personDto(p),
              attendee: attendeeIds.has(p.empId),
              exactName,
              departmentMatch: Boolean(item.departmentHint && p.department && p.department.toLowerCase().includes(item.departmentHint.toLowerCase())),
              previousChoices: hits.get(p.empId)?.count ?? 0,
            };
          }
        }
      }
      return {
        ...summaryDto(m),
        agenda: m.agenda,
        notes: m.notes,
        transcript: m.transcript,
        error: m.error,
        attendees: m.attendees.map((a) => personDto(a.employee)),
        minutes: doc,
        candidates,
        carriedForward: carried.map((t) => taskDto(t, now)),
        tasksCreated: created.map((t) => taskDto(t, now)),
        editedBy: editor ? personDto(editor) : null,
        approvedBy: approver ? personDto(approver) : null,
        previous: previous.map(summaryDto),
      };
    },

    async schedule(actor: Actor, input: ScheduleInput, channel: Channel): Promise<Meeting> {
      assertCan(actor, Permission.MeetingSchedule);
      const title = clean(input.title, 200);
      if (!title) throw new ValidationError('title', 'Give the meeting a title.');
      const attendees = await activeEmployees(input.attendeeEmpIds);
      const seriesName = clean(input.seriesName, 120) ?? title;
      const meeting = await tx(async (t) => {
        const series = await seriesFor(t, seriesName, attendees.map((a) => a.empId));
        const m = await t.meeting.create({
          data: {
            seriesId: series.id,
            title,
            scheduledAt: input.scheduledAt,
            agenda: clean(input.agenda, 5000),
            attendees: { create: attendees.map((a) => ({ empId: a.empId })) },
          },
        });
        await audit.record(t, {
          actorEmpId: actor.empId,
          action: 'meeting.scheduled',
          entity: 'meeting',
          entityId: m.id,
          after: { title, series: seriesName, scheduledAt: input.scheduledAt.toISOString(), attendees: attendees.map((a) => a.empId) },
          channel,
        });
        return m;
      });
      if (input.notify) {
        const text = [
          `📅 <b>Meeting: ${escapeHtml(title)}</b>`,
          istLabel(input.scheduledAt),
          input.agenda?.trim() ? `\n<b>Agenda</b>\n${escapeHtml(input.agenda.trim().slice(0, 1500))}` : null,
        ]
          .filter((l) => l !== null)
          .join('\n');
        await Promise.all(
          attendees.filter((a) => a.empId !== actor.empId).map((a) => notifications.sendToEmployee(a, NotificationType.OfficeUpdate, { text }, { meetingId: meeting.id })),
        );
      }
      return meeting;
    },

    async update(
      actor: Actor,
      id: number,
      patch: { title?: string; scheduledAt?: Date; agenda?: string | null; notes?: string | null; attendeeEmpIds?: string[] },
    ): Promise<void> {
      assertCan(actor, Permission.MeetingSchedule);
      const m = await requireMeeting(id);
      assertNotApproved(m);
      const attendees = patch.attendeeEmpIds ? await activeEmployees(patch.attendeeEmpIds) : null;
      await tx(async (t) => {
        await t.meeting.update({
          where: { id },
          data: {
            ...(patch.title !== undefined ? { title: clean(patch.title, 200) ?? m.title } : {}),
            ...(patch.scheduledAt ? { scheduledAt: patch.scheduledAt } : {}),
            ...(patch.agenda !== undefined ? { agenda: clean(patch.agenda, 5000) } : {}),
            ...(patch.notes !== undefined ? { notes: clean(patch.notes, MAX_NOTES) } : {}),
          },
        });
        if (attendees) {
          await t.meetingAttendee.deleteMany({ where: { meetingId: id, empId: { notIn: attendees.map((a) => a.empId) } } });
          await t.meetingAttendee.createMany({ data: attendees.map((a) => ({ meetingId: id, empId: a.empId })), skipDuplicates: true });
        }
        await audit.record(t, {
          actorEmpId: actor.empId,
          action: 'meeting.updated',
          entity: 'meeting',
          entityId: id,
          after: { fields: Object.keys(patch) },
          channel: 'dashboard',
        });
      });
    },

    async addNotes(actor: Actor, id: number, text: string, channel: Channel): Promise<Meeting> {
      assertCan(actor, Permission.MeetingRecord);
      const m = await requireMeeting(id);
      assertNotApproved(m);
      const add = text.trim();
      if (!add) return m;
      const notes = `${m.notes ? `${m.notes}\n` : ''}${add}`.slice(0, MAX_NOTES);
      return tx(async (t) => {
        const updated = await t.meeting.update({
          where: { id },
          data: { notes, status: m.status === 'scheduled' ? 'recording' : m.status },
        });
        await audit.record(t, { actorEmpId: actor.empId, action: 'meeting.captured', entity: 'meeting', entityId: id, after: { kind: 'notes' }, channel });
        return updated;
      });
    },

    async addAudio(actor: Actor, id: number, ref: string, channel: Channel): Promise<Meeting> {
      assertCan(actor, Permission.MeetingRecord);
      const m = await requireMeeting(id);
      assertNotApproved(m);
      if (m.audioFileIds.includes(ref)) return m;
      return tx(async (t) => {
        const updated = await t.meeting.update({
          where: { id },
          data: { audioFileIds: { push: ref }, status: m.status === 'scheduled' ? 'recording' : m.status },
        });
        await audit.record(t, { actorEmpId: actor.empId, action: 'meeting.captured', entity: 'meeting', entityId: id, after: { kind: 'recording' }, channel });
        return updated;
      });
    },

    async uploadAudio(actor: Actor, id: number, data: Buffer, mimeType: string): Promise<Meeting> {
      assertCan(actor, Permission.MeetingRecord);
      if (data.length === 0) throw new ValidationError('empty', 'The file is empty.');
      const m = await requireMeeting(id);
      assertNotApproved(m);
      const ext = (/audio\/(?:x-)?([a-z0-9]+)/.exec(mimeType)?.[1] ?? 'ogg').replace('mpeg', 'mp3').replace('mp4', 'm4a');
      const ref = await store.save(id, data, ext);
      return this.addAudio(actor, id, ref, 'dashboard');
    },

    async startProcessing(actor: Actor, id: number, channel: Channel): Promise<Meeting> {
      assertCan(actor, Permission.MeetingRecord);
      const m = await requireMeeting(id);
      assertNotApproved(m);
      if (m.status === 'processing') return m;
      if (m.audioFileIds.length === 0 && !m.notes?.trim()) {
        throw new ValidationError('empty', 'Add a recording or notes first.');
      }
      const updated = await tx(async (t) => {
        const r = await t.meeting.update({ where: { id }, data: { status: 'processing', error: null, attempts: { increment: 1 } } });
        await audit.record(t, { actorEmpId: actor.empId, action: 'meeting.processing', entity: 'meeting', entityId: id, after: { attempt: r.attempts }, channel });
        return r;
      });
      await queue.enqueue(id, updated.attempts);
      return updated;
    },

    async process(id: number): Promise<'drafted' | 'skipped'> {
      const m = await loadFull(id);
      if (!m || m.status !== 'processing') return 'skipped';
      const transcript = await transcribeParts(m);
      if (transcript !== null) await db.meeting.update({ where: { id }, data: { transcript } });
      const attendeeIds = new Set(m.attendees.map((a) => a.employee.empId));
      const carried = await carriedForwardTasks(m);
      let draft;
      try {
        draft = await writer.write({
          title: titleOf(m),
          agenda: m.agenda,
          meetingAt: m.scheduledAt,
          attendees: m.attendees.map((a) => a.employee),
          carriedForward: carried.map((t) => ({ title: t.title, owner: `${t.assignee.name} (${t.assignee.empId})`, due: t.dueAt ? formatIst(t.dueAt) : null })),
          transcript,
          notes: m.notes,
        });
      } catch (err) {
        if (err instanceof MinutesError) throw new MeetingProcessingError(err.message, err.retryable, { cause: err });
        throw err;
      }
      const doc: MinutesDoc = {
        crux: draft.crux,
        keyPoints: draft.keyPoints,
        decisions: draft.decisions,
        actionItems: await resolveOwners(draft, attendeeIds),
        openQuestions: draft.openQuestions,
        nextAgenda: draft.nextAgenda,
      };
      const ok = await tx(async (t) => {
        const { count } = await t.meeting.updateMany({
          where: { id, status: 'processing' },
          data: { status: 'draft', momJson: doc as unknown as Prisma.InputJsonObject, error: null, approvalRequestedAt: null },
        });
        if (count !== 1) return false;
        await audit.record(t, {
          actorEmpId: null,
          action: 'meeting.processed',
          entity: 'meeting',
          entityId: id,
          after: { actionItems: doc.actionItems.length, needsOwner: doc.actionItems.filter((i) => i.ownerEmpIds.length === 0).length },
          channel: 'system',
        });
        return true;
      });
      if (!ok) return 'skipped';
      const needs = doc.actionItems.filter((i) => i.ownerEmpIds.length === 0).length;
      await notifyPas(
        () => ({
          text: [
            `📝 <b>Minutes drafted — ${escapeHtml(titleOf(m))}</b>`,
            escapeHtml(doc.crux.slice(0, 600)),
            '',
            `${doc.actionItems.length} action item(s)${needs ? `, ${needs} need you to choose the person` : ''}.`,
            `Review and send for approval: ${dashboardUrl}/meetings/${id}`,
          ].join('\n'),
        }),
        NotificationType.MeetingDraftReady,
        { meetingId: id },
      );
      return 'drafted';
    },

    async markFailed(id: number, reason: string): Promise<void> {
      const m = await loadFull(id);
      if (!m || m.status !== 'processing') return;
      await tx(async (t) => {
        await t.meeting.update({ where: { id }, data: { status: 'failed', error: reason.slice(0, 500) } });
        await audit.record(t, { actorEmpId: null, action: 'meeting.failed', entity: 'meeting', entityId: id, after: { reason }, channel: 'system' });
      });
      await notifyPas(
        () => ({ text: `⚠️ Minutes for “${escapeHtml(titleOf(m))}” could not be drafted: ${escapeHtml(reason)}\nRetry: ${dashboardUrl}/meetings/${id}` }),
        NotificationType.MeetingDraftReady,
        { meetingId: id, failed: true },
      );
    },

    async recoverStale(): Promise<number> {
      const stale = await db.meeting.findMany({ where: { status: 'processing' }, select: { id: true, attempts: true } });
      for (const s of stale) await queue.enqueue(s.id, s.attempts + 100);
      return stale.length;
    },

    async saveMinutes(actor: Actor, id: number, doc: MinutesDoc): Promise<void> {
      assertCan(actor, Permission.MomEdit);
      const m = await requireMeeting(id);
      if (m.status !== 'draft') throw new ValidationError('not draft', 'Only draft minutes can be edited.');
      const prev = parseMinutes(m.momJson);
      for (const item of doc.actionItems) {
        const before = prev?.actionItems.find((p) => p.key === item.key);
        item.candidateEmpIds = before?.candidateEmpIds ?? item.candidateEmpIds;
        item.matchKind = before?.matchKind ?? item.matchKind;
      }
      for (const item of doc.actionItems) item.ownerEmpIds = [...new Set(item.ownerEmpIds)];
      const chosen = doc.actionItems.flatMap((i) => i.ownerEmpIds);
      if (chosen.length) await activeEmployees(chosen);
      await tx(async (t) => {
        await t.meeting.update({ where: { id }, data: { momJson: doc as unknown as Prisma.InputJsonObject, editedBy: actor.empId } });
        await audit.record(t, { actorEmpId: actor.empId, action: 'meeting.mom_edited', entity: 'meeting', entityId: id, after: { actionItems: doc.actionItems.length }, channel: 'dashboard' });
      });
    },

    async requestApproval(actor: Actor, id: number): Promise<void> {
      assertCan(actor, Permission.MomEdit);
      const m = await requireMeeting(id);
      if (m.status !== 'draft') throw new ValidationError('not draft', 'Only draft minutes can be sent for approval.');
      const doc = parseMinutes(m.momJson);
      if (!doc) throw new ValidationError('no minutes', 'There are no minutes to approve yet.');
      await validateOwners(doc);
      await tx(async (t) => {
        await t.meeting.update({ where: { id }, data: { approvalRequestedAt: clock() } });
        await audit.record(t, { actorEmpId: actor.empId, action: 'meeting.approval_requested', entity: 'meeting', entityId: id, channel: 'dashboard' });
      });
      const principal = await employees.getPrincipal();
      if (principal && principal.empId !== actor.empId) {
        await notifications.sendToEmployee(
          principal,
          NotificationType.MeetingApprovalRequested,
          {
            text: [
              `📝 <b>Minutes ready for your approval — ${escapeHtml(titleOf(m))}</b>`,
              istLabel(m.scheduledAt),
              '',
              escapeHtml(doc.crux.slice(0, 800)),
              '',
              `${doc.actionItems.length} action item(s). Approve on the dashboard: ${dashboardUrl}/meetings/${id}`,
            ].join('\n'),
          },
          { meetingId: id },
        );
      }
    },

    async approve(actor: Actor, id: number): Promise<{ tasks: number; delivered: number }> {
      assertCan(actor, Permission.MomApprove);
      const m = await requireMeeting(id);
      if (m.status === 'approved') throw new ConflictError('approved', 'These minutes were already approved.');
      if (m.status !== 'draft') throw new ValidationError('not draft', 'Only draft minutes can be approved.');
      const doc = parseMinutes(m.momJson);
      if (!doc) throw new ValidationError('no minutes', 'There are no minutes to approve yet.');
      const owners = await validateOwners(doc);
      const principal = await employees.getPrincipal();
      if (!principal) throw new ValidationError('no principal', 'No active Principal is configured.');
      const issuer = (await employees.getById(actor.empId))!;
      const now = clock();
      const label = `${titleOf(m)} (${istLabel(m.scheduledAt)})`;

      const created = await tx(async (t) => {
        const { count } = await t.meeting.updateMany({
          where: { id, status: 'draft' },
          data: { status: 'approved', approvedBy: actor.empId, approvedAt: now },
        });
        if (count !== 1) throw new ConflictError('approved', 'These minutes were already approved.');
        await t.followup.updateMany({
          where: {
            seriesId: m.seriesId,
            meetingId: { not: id },
            meeting: { scheduledAt: { lt: m.scheduledAt } },
            tasks: { some: { status: { in: OPEN_STATUSES } } },
          },
          data: { carryCount: { increment: 1 } },
        });
        const out = [];
        for (const item of doc.actionItems) {
          const dueAt = item.dueAt ? new Date(item.dueAt) : null;
          for (const ownerEmpId of item.ownerEmpIds) {
          const followup = await t.followup.create({
            data: {
              meetingId: id,
              seriesId: m.seriesId,
              type: 'action_item',
              title: item.title,
              ownerEmpId,
              dueAt,
              priority: item.priority,
            },
          });
          const task = await tasks.create(t, {
            title: item.title,
            description: `From the meeting: ${label}`,
            assignedBy: principal.empId,
            assignedVia: 'meeting',
            createdBy: actor.empId,
            assigneeEmpId: ownerEmpId,
            dueAt,
            priority: item.priority,
            followupId: followup.id,
          });
          await tasks.addUpdate(t, { taskId: task.id, empId: actor.empId, status: 'open', note: `created from meeting #${id}` });
          if (item.ownerName && item.ownerEmpIds.length === 1) await aliases.confirm(t, aliasKey(item.ownerName), ownerEmpId, actor.empId, now);
          await audit.record(t, {
            actorEmpId: actor.empId,
            action: 'task.created',
            entity: 'task',
            entityId: task.id,
            after: { title: task.title, assigneeEmpId: task.assigneeEmpId, meetingId: id, ownerName: item.ownerName, candidates: item.candidateEmpIds },
            channel: 'dashboard',
          });
          out.push({ task, item });
          }
        }
        await audit.record(t, {
          actorEmpId: actor.empId,
          action: 'meeting.approved',
          entity: 'meeting',
          entityId: id,
          after: { tasks: out.length, taskIds: out.map((x) => x.task.id) },
          channel: 'dashboard',
        });
        return out;
      });

      let delivered = 0;
      const meetingInfo = { title: titleOf(m), series: m.series.name, at: istLabel(m.scheduledAt) };
      for (const { task, item } of created) {
        const owner = owners.get(task.assigneeEmpId)!;
        const sharedWith = item.ownerEmpIds.filter((e) => e !== owner.empId).map((e) => owners.get(e)?.name ?? e);
        const r = await notifications.sendToEmployee(
          owner,
          NotificationType.TaskAssigned,
          taskAssignedMessage(task, principal, issuer, { meeting: meetingInfo, sharedWith }),
          { taskId: task.id, meetingId: id },
        );
        if (r.delivered) delivered += 1;
      }
      const text = minutesMessage(m, doc, owners);
      const recipients = new Map(m.attendees.map((a) => [a.employee.empId, a.employee]));
      recipients.set(principal.empId, principal);
      recipients.delete(actor.empId);
      for (const r of recipients.values()) {
        await notifications.sendToEmployee(r, NotificationType.MeetingMinutes, { text }, { meetingId: id });
      }
      logger.info({ meetingId: id, tasks: created.length, delivered }, 'minutes approved');
      return { tasks: created.length, delivered };
    },

    async scheduleNext(actor: Actor, id: number, scheduledAt: Date): Promise<Meeting> {
      assertCan(actor, Permission.MeetingSchedule);
      const m = await requireMeeting(id);
      const doc = parseMinutes(m.momJson);
      const carried = await carriedForwardTasks({ ...m, scheduledAt });
      const agenda = [
        ...(doc?.nextAgenda ?? []),
        ...carried.map((t) => `Follow up: ${t.title} — ${t.assignee.name}${t.dueAt ? ` (due ${formatIst(t.dueAt)})` : ''}`),
      ];
      return this.schedule(
        actor,
        {
          title: titleOf(m),
          seriesName: m.series.name,
          scheduledAt,
          agenda: agenda.length ? agenda.map((a) => `• ${a}`).join('\n') : null,
          attendeeEmpIds: m.attendees.map((a) => a.employee.empId),
          notify: true,
        },
        'dashboard',
      );
    },

    async capturable(actor: Actor): Promise<(Meeting & { series: MeetingSeries })[]> {
      assertCan(actor, Permission.MeetingRecord);
      const now = clock();
      return db.meeting.findMany({
        where: {
          status: { in: ['scheduled', 'recording', 'failed'] },
          scheduledAt: { gte: new Date(now.getTime() - 2 * 86_400_000), lte: new Date(now.getTime() + 86_400_000) },
        },
        include: { series: true },
        orderBy: { scheduledAt: 'asc' },
        take: 8,
      });
    },

    async createAdhoc(actor: Actor): Promise<Meeting> {
      const now = clock();
      return this.schedule(
        actor,
        {
          title: `Meeting on ${DateTime.fromJSDate(now, { zone: IST_ZONE }).toFormat('d LLL, h:mm a')}`,
          seriesName: DEFAULT_SERIES,
          scheduledAt: now,
          agenda: null,
          attendeeEmpIds: [actor.empId],
          notify: false,
        },
        'telegram',
      );
    },

    async beginCapture(actor: Actor, id: number): Promise<MeetingFull> {
      assertCan(actor, Permission.MeetingRecord);
      const m = await requireMeeting(id);
      assertNotApproved(m);
      await kv.set(captureKey(actor.empId), String(id), CAPTURE_TTL_SECONDS);
      return m;
    },

    async capturing(actor: Actor): Promise<number | null> {
      const v = await kv.get(captureKey(actor.empId));
      return v ? Number(v) : null;
    },

    async endCapture(actor: Actor): Promise<void> {
      await kv.del(captureKey(actor.empId));
    },

    async touchCapture(actor: Actor, id: number): Promise<void> {
      await kv.set(captureKey(actor.empId), String(id), CAPTURE_TTL_SECONDS);
    },

    titleOf,
  };
}
