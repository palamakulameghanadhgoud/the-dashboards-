import { Prisma, type Employee, type IntakeMessage, type MatchKind } from '@prisma/client';
import { ActionItemExtractionError, type ActionItemExtractor } from '../../ai/action-items.js';
import type { SttClient } from '../../ai/stt.js';
import { assertCan, Permission, type Actor } from '../../auth/rbac.js';
import type { Db, TxRunner } from '../../db/prisma.js';
import { NotFoundError, ValidationError } from '../../utils/errors.js';
import type { Logger } from '../../utils/logger.js';
import type { AuditService } from '../audit/service.js';
import type { EmployeeService } from '../employees/service.js';
import type { NotificationService } from '../notifications/service.js';
import { intakeAckMessage, intakeFailedMessage, intakeForReviewMessage } from '../notifications/templates.js';
import { NotificationType } from '../notifications/types.js';
import { aliasKey, type AliasRepository } from './aliases.js';
import type { IntakeRepository } from './repository.js';
import {
  IntakeProcessingError,
  type AudioFetcher,
  type IntakeQueue,
  type SubmitResult,
  type TelegramIntakeInput,
} from './types.js';

export const MAX_VOICE_SECONDS = 15 * 60;
export const MAX_INTAKE_TEXT = 12_000;

export interface IntakeServiceDeps {
  db: Db;
  tx: TxRunner;
  repo: IntakeRepository;
  aliases: AliasRepository;
  employees: EmployeeService;
  audit: AuditService;
  notifications: NotificationService;
  extractor: ActionItemExtractor;
  stt: SttClient | null;
  audio: AudioFetcher;
  queue: IntakeQueue;
  reviewUrl: string;
  logger: Logger;
  clock?: () => Date;
}

export type IntakeService = ReturnType<typeof createIntakeService>;

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

export function createIntakeService(deps: IntakeServiceDeps) {
  const { db, tx, repo, aliases, employees, audit, notifications, extractor, stt, audio, queue, logger } =
    deps;
  const clock = deps.clock ?? (() => new Date());

  async function enqueue(intake: IntakeMessage): Promise<void> {
    try {
      await queue.enqueue(intake.id, intake.attempts);
    } catch (err) {
      logger.error({ err, intakeId: intake.id }, 'failed to enqueue intake; it stays visible as received');
    }
  }

  async function notifyPas(
    build: () => Parameters<NotificationService['sendToEmployee']>[2],
    payload: Prisma.InputJsonObject,
    type: (typeof NotificationType)[keyof typeof NotificationType],
  ) {
    const pas = await employees.listActiveByRole('pa');
    await Promise.all(pas.map((pa) => notifications.sendToEmployee(pa, type, build(), payload)));
  }

  async function transcribe(intake: IntakeMessage): Promise<string> {
    if (intake.transcript !== null) return intake.transcript;
    if (!stt) throw new IntakeProcessingError('Voice transcription is not configured (GROQ_API_KEY).', false);
    if (!intake.telegramFileId)
      throw new IntakeProcessingError('Voice note has no file to transcribe.', false);
    let transcript: string;
    try {
      const file = await audio.download(intake.telegramFileId);
      transcript = await stt.transcribe(file.data, file.filename);
    } catch (err) {
      throw new IntakeProcessingError('Transcription failed. It will be retried.', true, { cause: err });
    }
    await repo.saveTranscript(db, intake.id, transcript);
    return transcript;
  }

  async function buildProposals(intakeId: number, text: string) {
    let extraction;
    try {
      extraction = await extractor.extract(text);
    } catch (err) {
      const retryable = err instanceof ActionItemExtractionError ? err.retryable : true;
      throw new IntakeProcessingError('Could not extract action items from the message.', retryable, {
        cause: err,
      });
    }
    const rows: Prisma.TaskProposalCreateManyInput[] = [];
    let seq = 0;
    for (const item of extraction.items) {
      seq += 1;
      const candidates = await employees.findCandidates(
        { empId: item.assigneeEmpId, name: item.assigneeName },
        item.departmentHint,
      );
      const ids = candidates.map((c) => c.employee.empId);
      if (item.assigneeName) {
        const remembered = await aliases.lookup(db, aliasKey(item.assigneeName));
        for (const empId of remembered.keys()) if (!ids.includes(empId)) ids.push(empId);
      }
      const active = ids.length > 0 ? (await employees.getByIds(ids)).filter((e) => e.active) : [];
      const candidateEmpIds = ids.filter((id) => active.some((e) => e.empId === id));
      const matchKind: MatchKind =
        candidateEmpIds.length === 0 ? 'none' : candidateEmpIds.length === 1 ? 'single' : 'multiple';
      rows.push({
        intakeId,
        seq,
        title: item.title,
        description: item.description,
        mentionedName: item.assigneeName,
        mentionedEmpId: item.assigneeEmpId,
        departmentHint: item.departmentHint,
        duePhrase: item.duePhrase,
        dueAt: item.dueAt,
        priority: item.priority,
        matchKind,
        candidateEmpIds,
      });
    }
    return { summary: extraction.summary, rows };
  }

  async function afterReady(
    intake: IntakeMessage,
    from: Employee,
    rows: Prisma.TaskProposalCreateManyInput[],
  ) {
    const counts = {
      total: rows.length,
      multiple: rows.filter((r) => r.matchKind === 'multiple').length,
      none: rows.filter((r) => r.matchKind === 'none').length,
    };
    if (intake.source !== 'dashboard') {
      if (from.role !== 'pa') {
        await notifications.sendToEmployee(
          from,
          NotificationType.IntakeAck,
          intakeAckMessage(rows.map((r) => ({ title: r.title, mentionedName: r.mentionedName ?? null }))),
          { intakeId: intake.id, items: rows.length },
        );
      }
      await notifyPas(
        () =>
          intakeForReviewMessage(
            from,
            intake.source === 'telegram_voice' ? 'voice' : 'text',
            counts,
            deps.reviewUrl,
          ),
        { intakeId: intake.id, ...counts },
        NotificationType.IntakeForReview,
      );
    }
  }

  return {
    async submitFromTelegram(actor: Actor, input: TelegramIntakeInput): Promise<SubmitResult> {
      assertCan(actor, Permission.IntakeSubmit);
      if (input.kind === 'voice') {
        if (!input.fileId)
          throw new ValidationError('voice without file id', 'That voice note could not be read.');
        if ((input.durationSec ?? 0) > MAX_VOICE_SECONDS) {
          throw new ValidationError(
            'voice note too long',
            `Please keep voice notes under ${MAX_VOICE_SECONDS / 60} minutes, or split them into parts.`,
          );
        }
      } else {
        const text = input.text?.trim() ?? '';
        if (!text) throw new ValidationError('empty text', 'The message is empty.');
        if (text.length > MAX_INTAKE_TEXT)
          throw new ValidationError('text too long', 'That message is too long.');
      }

      const existing = await repo.findByTelegramMessage(db, input.chatId, input.messageId);
      if (existing) return { kind: 'duplicate', intake: existing };

      let intake: IntakeMessage;
      try {
        intake = await tx(async (t) => {
          const created = await repo.create(t, {
            fromEmpId: actor.empId,
            source: input.kind === 'voice' ? 'telegram_voice' : 'telegram_text',
            telegramChatId: input.chatId,
            telegramMessageId: input.messageId,
            telegramFileId: input.fileId ?? null,
            audioDurationSec: input.durationSec ?? null,
            rawText: input.kind === 'text' ? input.text!.trim() : null,
          });
          await audit.record(t, {
            actorEmpId: actor.empId,
            action: 'intake.received',
            entity: 'intake',
            entityId: created.id,
            after: { source: created.source, durationSec: created.audioDurationSec },
            channel: 'telegram',
          });
          return created;
        });
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        const raced = await repo.findByTelegramMessage(db, input.chatId, input.messageId);
        if (!raced) throw err;
        return { kind: 'duplicate', intake: raced };
      }
      await enqueue(intake);
      return { kind: 'queued', intake };
    },

    async submitFromDashboard(actor: Actor, rawText: string): Promise<IntakeMessage> {
      assertCan(actor, Permission.IntakeSubmit);
      const text = rawText.trim();
      if (!text) throw new ValidationError('empty text', 'Type the instructions first.');
      if (text.length > MAX_INTAKE_TEXT) throw new ValidationError('text too long', 'That note is too long.');
      const intake = await tx(async (t) => {
        const created = await repo.create(t, { fromEmpId: actor.empId, source: 'dashboard', rawText: text });
        await audit.record(t, {
          actorEmpId: actor.empId,
          action: 'intake.received',
          entity: 'intake',
          entityId: created.id,
          after: { source: 'dashboard' },
          channel: 'dashboard',
        });
        return created;
      });
      await enqueue(intake);
      return intake;
    },

    async retry(actor: Actor, intakeId: number): Promise<IntakeMessage> {
      assertCan(actor, Permission.IntakeReview);
      const intake = await repo.findById(db, intakeId);
      if (!intake) throw new NotFoundError('message', intakeId);
      if (intake.status !== 'failed') {
        throw new ValidationError('intake not failed', 'Only failed messages can be retried.');
      }
      const reset = await tx(async (t) => {
        const ok = await repo.resetForRetry(t, intakeId);
        if (ok) {
          await audit.record(t, {
            actorEmpId: actor.empId,
            action: 'intake.retried',
            entity: 'intake',
            entityId: intakeId,
            before: { status: 'failed', error: intake.error },
            channel: 'dashboard',
          });
        }
        return ok;
      });
      const latest = (await repo.findById(db, intakeId)) ?? intake;
      if (reset) await enqueue(latest);
      return latest;
    },

    async process(intakeId: number): Promise<'processed' | 'skipped'> {
      const current = await repo.findById(db, intakeId);
      if (!current || current.status === 'ready') return 'skipped';
      const intake = await repo.markProcessing(db, intakeId);
      if (!intake) return 'skipped';
      const from = await employees.getById(intake.fromEmpId);
      if (!from) throw new IntakeProcessingError('Sender no longer exists.', false);

      const text = intake.source === 'telegram_voice' ? await transcribe(intake) : (intake.rawText ?? '');
      const { summary, rows } = text.trim()
        ? await buildProposals(intake.id, text)
        : { summary: 'No speech detected in the voice note.', rows: [] };

      let ready = false;
      try {
        ready = await tx(async (t) => {
          await repo.createProposals(t, rows);
          const ok = await repo.markReady(t, intake.id, summary, clock());
          if (!ok) throw new IntakeProcessingError('intake changed while processing', false);
          await audit.record(t, {
            actorEmpId: null,
            action: 'intake.processed',
            entity: 'intake',
            entityId: intake.id,
            after: {
              items: rows.length,
              multiple: rows.filter((r) => r.matchKind === 'multiple').length,
              none: rows.filter((r) => r.matchKind === 'none').length,
            },
            channel: 'system',
          });
          return true;
        });
      } catch (err) {
        if (isUniqueViolation(err)) return 'skipped';
        throw err;
      }
      if (ready) await afterReady(intake, from, rows);
      return 'processed';
    },

    async markFailed(intakeId: number, reason: string): Promise<void> {
      const intake = await repo.findById(db, intakeId);
      if (!intake || intake.status === 'ready') return;
      await tx(async (t) => {
        await repo.markFailed(t, intakeId, reason);
        await audit.record(t, {
          actorEmpId: null,
          action: 'intake.failed',
          entity: 'intake',
          entityId: intakeId,
          after: { reason, attempts: intake.attempts },
          channel: 'system',
        });
      });
      const from = await employees.getById(intake.fromEmpId);
      if (!from) return;
      await notifyPas(
        () => intakeFailedMessage(from, reason, deps.reviewUrl),
        { intakeId },
        NotificationType.IntakeFailed,
      );
      if (intake.source !== 'dashboard') {
        await notifications.sendToEmployee(
          from,
          NotificationType.IntakeAck,
          { text: "⚠️ I couldn't process that message automatically. The PA has it and will follow up." },
          { intakeId, failed: true },
        );
      }
    },

    async recoverStale(olderThanMs = 60_000): Promise<number> {
      const stale = await repo.listStale(db, new Date(clock().getTime() - olderThanMs), 50);
      for (const intake of stale) await enqueue(intake);
      return stale.length;
    },

    async getAudio(actor: Actor, intakeId: number) {
      assertCan(actor, Permission.DashboardView);
      const intake = await repo.findById(db, intakeId);
      if (!intake?.telegramFileId) throw new NotFoundError('voice note', intakeId);
      return audio.download(intake.telegramFileId);
    },
  };
}
