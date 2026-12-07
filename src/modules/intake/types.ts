import type { Employee, IntakeMessage, Priority, TaskProposal } from '@prisma/client';
import type { DeliveryResult } from '../notifications/types.js';
import type { Task } from '../tasks/types.js';

export type { IntakeMessage, TaskProposal };

export interface IntakeQueue {
  enqueue(intakeId: number, attempt: number): Promise<void>;
}

export interface AudioFile {
  data: Buffer;
  filename: string;
  mimeType: string;
}

export interface AudioFetcher {
  download(fileId: string): Promise<AudioFile>;
}

export interface TelegramIntakeInput {
  chatId: bigint;
  messageId: number;
  kind: 'voice' | 'text';
  fileId?: string;
  durationSec?: number;
  text?: string;
}

export type SubmitResult = { kind: 'queued'; intake: IntakeMessage } | { kind: 'duplicate'; intake: IntakeMessage };

export class IntakeProcessingError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'IntakeProcessingError';
  }
}

export interface AliasHit {
  count: number;
  lastConfirmedAt: Date;
}

export interface CandidateView {
  employee: Employee;
  exactName: boolean;
  departmentMatch: boolean;
  alias: AliasHit | null;
}

export interface ProposalView {
  proposal: TaskProposal;
  candidates: CandidateView[];
  assignee: Employee | null;
  reviewer: Employee | null;
}

export interface IntakeView {
  intake: IntakeMessage;
  from: Employee;
  proposals: ProposalView[];
}

export interface ProposalEdit {
  title?: string;
  description?: string | null;
  priority?: Priority;
  dueAt?: Date | null;
}

export interface ManualProposalInput extends ProposalEdit {
  title: string;
  mentionedName?: string | null;
}

export type AssignProposalResult =
  | { kind: 'assigned'; task: Task; assignee: Employee; delivery: DeliveryResult; intakeId: number }
  | { kind: 'already_reviewed'; proposal: TaskProposal };

export type IntakeFilter = 'needs_review' | 'all';
