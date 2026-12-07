import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { CallStatus, ContactCall, Employee, Prisma } from '@prisma/client';
import { assertCan, Permission, type Actor } from '../../auth/rbac.js';
import type { Db } from '../../db/prisma.js';
import { startOfIstDay } from '../../utils/dates.js';
import { NotFoundError, ValidationError } from '../../utils/errors.js';
import { escapeHtml } from '../../utils/format.js';
import type { Logger } from '../../utils/logger.js';
import { normalizePhone } from '../../utils/phone.js';
import type { AuditService } from '../audit/service.js';
import type { EmployeeService } from '../employees/service.js';
import type { NotificationService } from '../notifications/service.js';
import { NotificationType } from '../notifications/types.js';
import type { SettingsStore } from '../settings.js';
import { resolveRecipients, type RecipientQuery } from '../contacts/recipients.js';
import type { CallProvider } from './provider.js';

export type ClipKind = 'intro' | 'outro';
export const CLIP_KINDS: ClipKind[] = ['intro', 'outro'];

/** Spoken when no recording has been uploaded yet. */
export const DEFAULT_CLIP_TEXT: Record<ClipKind, string> = {
  intro: "This is a call from the Principal's office.",
  outro: "Please come to the Principal's office right now. Thank you.",
};

const CLIP_TYPES: Record<string, 'mp3' | 'wav'> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
};
const MAX_CLIP_BYTES = 2 * 1024 * 1024;
const MAX_SPOKEN_LINE = 160;
const MAX_CALLS_PER_REQUEST = 150;
const STALE_QUEUE_MS = 10 * 60_000;
const FINAL: CallStatus[] = ['completed', 'no_answer', 'busy', 'failed', 'test'];

interface ClipSetting {
  file: string;
  ext: 'mp3' | 'wav';
  version: number;
}
type ClipSettings = Partial<Record<ClipKind, ClipSetting>>;

export interface CallRequest extends RecipientQuery {
  spokenLine: string;
  taskId?: number | null;
  alsoTelegram?: boolean;
}

export type CallWithPerson = ContactCall & { employee: Employee };

export interface PlaceCallsResult {
  batchId: string;
  calls: CallWithPerson[];
  skipped: { empId: string; name: string; reason: string }[];
  live: boolean;
}

export interface CallServiceDeps {
  db: Db;
  employees: EmployeeService;
  audit: AuditService;
  notifications: NotificationService;
  settings: SettingsStore;
  provider: CallProvider;
  mediaDir: string;
  /** Public https base URL the provider can reach, e.g. https://office.klh.edu.in */
  publicUrl: string | null;
  voice: string;
  callsPerSecond: number;
  dailyLimit: number;
  logger: Logger;
  clock?: () => Date;
}

const escapeXml = (s: string) =>
  s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);

const HONORIFIC_RE = /^(dr|prof|mr|mrs|ms)\.?\s/i;

/** "Dr. Ravi Kumar" — uses the stored title unless the name already starts with one. */
export function spokenName(e: Pick<Employee, 'name' | 'salutation'>): string {
  if (HONORIFIC_RE.test(e.name) || !e.salutation) return e.name;
  return `${e.salutation} ${e.name}`;
}

export function spokenText(e: Pick<Employee, 'name' | 'salutation'>, line: string): string {
  const about = line.trim().replace(/[.\s]+$/, '');
  return `${spokenName(e)}, this is regarding ${about}.`;
}

/** Short spoken description of a task: "the task: Submit the IQAC report". */
export function taskSpokenLine(title: string): string {
  const t = title.trim().replace(/[.\s]+$/, '');
  return `the task: ${t.length > 110 ? `${t.slice(0, 107)}…` : t}`;
}

export function createCallService(deps: CallServiceDeps) {
  const { db, employees, audit, notifications, settings, provider, publicUrl, voice, logger } = deps;
  const clock = deps.clock ?? (() => new Date());
  const clipDir = path.resolve(deps.mediaDir, 'calls');
  const queue: number[] = [];
  let draining = false;

  const live = provider.live && !!publicUrl;
  const clips = async () => (await settings.get<ClipSettings>('calls.clips')) ?? {};

  async function finish(id: number, status: CallStatus, extra: Partial<ContactCall> = {}) {
    await db.contactCall.updateMany({
      where: { id, status: { notIn: FINAL } },
      data: { status, endedAt: clock(), ...extra },
    });
  }

  async function dial(id: number) {
    const call = await db.contactCall.findUnique({ where: { id }, include: { employee: true } });
    if (!call || call.status !== 'queued') return;
    const phone = normalizePhone(call.employee.phone);
    if (!phone) return finish(id, 'failed', { error: 'No valid mobile number on record.' });
    try {
      const base = publicUrl ?? 'http://localhost';
      const { providerCallId } = await provider.place({
        to: phone,
        answerUrl: `${base}/voice/answer/${call.token}`,
        hangupUrl: `${base}/voice/hangup/${call.token}`,
        ringTimeoutSec: 30,
      });
      if (!live) {
        await finish(id, 'test', { providerCallId, hangupCause: 'Test mode: no real call was placed.' });
      } else {
        await db.contactCall.updateMany({ where: { id, status: 'queued' }, data: { status: 'ringing', providerCallId } });
      }
    } catch (err) {
      logger.warn({ err, callId: id }, 'call placement failed');
      await finish(id, 'failed', { error: err instanceof Error ? err.message.slice(0, 300) : 'Call could not be placed.' });
    }
  }

  async function drain() {
    if (draining) return;
    draining = true;
    try {
      while (queue.length > 0) {
        const id = queue.shift()!;
        await dial(id);
        if (queue.length > 0) await new Promise((r) => setTimeout(r, Math.ceil(1000 / deps.callsPerSecond)));
      }
    } finally {
      draining = false;
    }
  }

  function clipXml(kind: ClipKind, setting: ClipSetting | undefined): string {
    if (setting && publicUrl) {
      return `<Play>${escapeXml(`${publicUrl}/voice/clips/${kind}.${setting.ext}?v=${setting.version}`)}</Play>`;
    }
    return `<Speak voice="${escapeXml(voice)}">${escapeXml(DEFAULT_CLIP_TEXT[kind])}</Speak>`;
  }

  return {
    live,
    providerName: provider.name,

    async clipStatus(): Promise<Record<ClipKind, { recorded: boolean; version: number | null }>> {
      const c = await clips();
      return {
        intro: { recorded: !!c.intro, version: c.intro?.version ?? null },
        outro: { recorded: !!c.outro, version: c.outro?.version ?? null },
      };
    },

    async saveClip(actor: Actor, kind: ClipKind, data: Buffer, mime: string): Promise<void> {
      assertCan(actor, Permission.ContactStaff);
      const ext = CLIP_TYPES[mime.split(';')[0]!.trim().toLowerCase()];
      if (!ext) throw new ValidationError('clip type', 'Upload an MP3 or WAV recording (or record it here).');
      if (data.length === 0 || data.length > MAX_CLIP_BYTES) throw new ValidationError('clip size', 'The recording must be under 2 MB (about a minute).');
      await mkdir(clipDir, { recursive: true });
      const file = `${kind}-${Date.now()}-${randomBytes(3).toString('hex')}.${ext}`;
      await writeFile(path.join(clipDir, file), data);
      const current = await clips();
      const version = (current[kind]?.version ?? 0) + 1;
      await settings.set('calls.clips', { ...current, [kind]: { file, ext, version } } as unknown as Prisma.InputJsonValue);
      await audit.record(db, { actorEmpId: actor.empId, action: 'calls.clip_saved', entity: 'setting', entityId: kind, after: { version }, channel: 'dashboard' });
    },

    /** Served publicly (the provider fetches it while the call plays). */
    async readClip(kind: string): Promise<{ data: Buffer; mime: string } | null> {
      if (!CLIP_KINDS.includes(kind as ClipKind)) return null;
      const setting = (await clips())[kind as ClipKind];
      if (!setting) return null;
      const abs = path.resolve(clipDir, setting.file);
      if (!abs.startsWith(clipDir + path.sep)) return null;
      return { data: await readFile(abs), mime: setting.ext === 'mp3' ? 'audio/mpeg' : 'audio/wav' };
    },

    async place(actor: Actor, req: CallRequest): Promise<PlaceCallsResult> {
      assertCan(actor, Permission.ContactStaff);
      const line = req.spokenLine.trim().slice(0, MAX_SPOKEN_LINE);
      if (!line) throw new ValidationError('no line', 'Say what the call is about (e.g. “the NAAC report”).');
      const people = resolveRecipients(await employees.listActive(), req, actor.empId);
      if (people.length === 0) throw new ValidationError('nobody', 'Pick at least one person or department.');
      if (people.length > MAX_CALLS_PER_REQUEST) {
        throw new ValidationError('too many', `That is ${people.length} people. Call at most ${MAX_CALLS_PER_REQUEST} at once.`);
      }
      const today = await db.contactCall.count({ where: { createdAt: { gte: startOfIstDay(clock()) }, status: { not: 'test' } } });
      if (live && today + people.length > deps.dailyLimit) {
        throw new ValidationError('daily limit', `Daily call limit reached (${deps.dailyLimit}). ${Math.max(0, deps.dailyLimit - today)} calls left today.`);
      }
      if (req.taskId) {
        const task = await db.task.findUnique({ where: { id: req.taskId } });
        if (!task) throw new NotFoundError('task', req.taskId);
      }

      const batchId = randomBytes(8).toString('base64url');
      const skipped: PlaceCallsResult['skipped'] = [];
      const ids: number[] = [];
      for (const e of people) {
        if (!normalizePhone(e.phone)) {
          skipped.push({ empId: e.empId, name: e.name, reason: 'No valid mobile number' });
          continue;
        }
        const call = await db.contactCall.create({
          data: {
            batchId,
            empId: e.empId,
            requestedBy: actor.empId,
            taskId: req.taskId ?? null,
            spokenText: spokenText(e, line),
            provider: provider.name,
            token: randomBytes(24).toString('base64url'),
          },
        });
        ids.push(call.id);
        if (req.alsoTelegram !== false) {
          await notifications.sendToEmployee(
            e,
            NotificationType.CallNotice,
            {
              text: [
                `📞 <b>Call from the Principal’s office</b>`,
                `Regarding ${escapeHtml(line.replace(/[.\s]+$/, ''))}.`,
                '',
                '<b>Please come to the Principal’s office right now.</b>',
              ].join('\n'),
            },
            { batchId, taskId: req.taskId ?? null },
          );
        }
      }
      await audit.record(db, {
        actorEmpId: actor.empId,
        action: 'calls.placed',
        entity: 'call_batch',
        entityId: batchId,
        after: { people: ids.length, skipped: skipped.length, line, taskId: req.taskId ?? null, live },
        channel: 'dashboard',
      });
      queue.push(...ids);
      void drain();
      // Test mode finishes almost instantly; give it a moment so the result shows final statuses.
      if (!live) await new Promise((r) => setTimeout(r, 50 + ids.length * 5));
      const calls = await db.contactCall.findMany({ where: { batchId }, include: { employee: true }, orderBy: { id: 'asc' } });
      return { batchId, calls, skipped, live };
    },

    async recent(actor: Actor, limit = 100): Promise<CallWithPerson[]> {
      assertCan(actor, Permission.ContactStaff);
      return db.contactCall.findMany({ include: { employee: true }, orderBy: { id: 'desc' }, take: Math.min(limit, 300) });
    },

    /** Plivo XML played when the person answers. */
    async answerXml(token: string): Promise<string> {
      const call = await db.contactCall.findUnique({ where: { token } });
      if (!call || FINAL.includes(call.status)) return '<Response><Hangup/></Response>';
      await db.contactCall.updateMany({ where: { id: call.id, status: { in: ['queued', 'ringing'] } }, data: { status: 'answered' } });
      const c = await clips();
      const speak = `<Speak voice="${escapeXml(voice)}">${escapeXml(call.spokenText)}</Speak>`;
      const once = `${clipXml('intro', c.intro)}${speak}${clipXml('outro', c.outro)}`;
      return `<?xml version="1.0" encoding="UTF-8"?><Response>${once}<Wait length="1"/>${speak}${clipXml('outro', c.outro)}</Response>`;
    },

    /** Provider callback when the call ends. */
    async hangup(token: string, form: Record<string, unknown>): Promise<void> {
      const call = await db.contactCall.findUnique({ where: { token } });
      if (!call) return;
      const providerStatus = String(form.CallStatus ?? '').toLowerCase();
      const duration = Number(form.Duration ?? form.BillDuration ?? 0) || 0;
      const status: CallStatus =
        call.status === 'answered' || (providerStatus === 'completed' && duration > 0)
          ? 'completed'
          : providerStatus === 'busy'
            ? 'busy'
            : ['no-answer', 'timeout', 'cancel', 'canceled', 'cancelled'].includes(providerStatus)
              ? 'no_answer'
              : providerStatus === 'completed'
                ? 'no_answer'
                : 'failed';
      await finish(call.id, status, {
        durationSec: duration || null,
        hangupCause: String(form.HangupCause ?? form.HangupCauseName ?? '').slice(0, 120) || null,
        providerCallId: call.providerCallId ?? (typeof form.CallUUID === 'string' ? form.CallUUID : null),
      });
    },

    /** Calls that were waiting in memory when the server stopped. */
    async recoverStale(): Promise<number> {
      const r = await db.contactCall.updateMany({
        where: { status: 'queued', createdAt: { lt: new Date(clock().getTime() - STALE_QUEUE_MS) } },
        data: { status: 'failed', error: 'The server restarted before this call was placed.', endedAt: clock() },
      });
      const pending = await db.contactCall.findMany({ where: { status: 'queued' }, select: { id: true }, orderBy: { id: 'asc' } });
      queue.push(...pending.map((p) => p.id));
      void drain();
      return r.count;
    },
  };
}

export type CallService = ReturnType<typeof createCallService>;
