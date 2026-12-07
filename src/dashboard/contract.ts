export type RoleDto = 'principal' | 'pa' | 'employee';
export type TaskStatusDto = 'open' | 'ack' | 'in_progress' | 'blocked' | 'done' | 'cancelled';
export type PriorityDto = 'low' | 'medium' | 'high' | 'critical';
export type AssignedViaDto = 'direct' | 'pa' | 'alexa' | 'meeting';
export type IntakeSourceDto = 'telegram_voice' | 'telegram_text' | 'dashboard';
export type IntakeStatusDto = 'received' | 'processing' | 'ready' | 'failed';
export type ProposalStatusDto = 'pending' | 'assigned' | 'rejected';
export type MatchKindDto = 'none' | 'single' | 'multiple';
export type TaskFilterDto = 'open' | 'overdue' | 'blocked' | 'done' | 'cancelled' | 'all';

export interface CapabilitiesDto {
  reviewIntake: boolean;
  submitIntake: boolean;
  manageTasks: boolean;
  postUpdates: boolean;
  viewReports: boolean;
  manageStaff: boolean;
  decideExtensions: boolean;
  editMinutes: boolean;
  approveMinutes: boolean;
  scheduleMeetings: boolean;
  contactStaff: boolean;
  useAgent: boolean;
}

export interface MeDto {
  empId: string;
  name: string;
  role: RoleDto;
  designation: string | null;
  department: string | null;
  can: CapabilitiesDto;
}

export interface PersonDto {
  empId: string;
  name: string;
  department: string | null;
  designation: string | null;
  role: RoleDto;
  telegramLinked: boolean;
  active: boolean;
}

export interface ExtensionDto {
  id: number;
  status: 'pending' | 'approved' | 'rejected';
  newDueAt: string;
  reason: string | null;
  createdAt: string;
  decidedAt: string | null;
  requester: PersonDto;
  decider: PersonDto | null;
  task: TaskDto;
}

export interface StaffDto extends PersonDto {
  phone: string | null;
  email: string | null;
  salutation: string | null;
  editable: boolean;
}

export interface ContactPersonDto extends PersonDto {
  phone: string | null;
  isHod: boolean;
}

export interface ContactsDto {
  people: ContactPersonDto[];
  hods: ContactPersonDto[];
  callsLive: boolean;
  callProvider: string;
  /** The one recorded message every call plays. */
  clips: Record<'message', { recorded: boolean; version: number | null }>;
}

export type CallStatusDto = 'queued' | 'ringing' | 'answered' | 'completed' | 'no_answer' | 'busy' | 'failed' | 'test';

export interface CallDto {
  id: number;
  batchId: string;
  person: PersonDto;
  status: CallStatusDto;
  /** Why the call was made (not spoken; the call plays the recorded message). */
  reason: string;
  taskId: number | null;
  durationSec: number | null;
  error: string | null;
  note: string | null;
  createdAt: string;
}

export interface PlaceCallsDto {
  batchId: string;
  live: boolean;
  calls: CallDto[];
  skipped: { empId: string; name: string; reason: string }[];
}

export interface MessageResultDto {
  delivered: PersonDto[];
  notLinked: PersonDto[];
  failed: PersonDto[];
}

export interface AgentPlanDto {
  planId: string | null;
  reply: string;
  actions: {
    index: number;
    kind: 'message' | 'call' | 'create_task' | 'remind';
    title: string;
    detail: string;
    recipients: { empId: string; name: string; department: string | null }[];
    warning: string | null;
  }[];
}

export interface AgentRunDto {
  results: { index: number; kind: string; ok: boolean; summary: string }[];
}

export interface ImportPlanDto {
  rows: { rowNumber: number; empId: string; name: string; action: 'create' | 'update' | 'unchanged' | 'error'; changes: string[]; message: string | null }[];
  counts: Record<'create' | 'update' | 'unchanged' | 'error', number>;
  created?: string[];
  invites?: { sent: number; noEmail: number; failed: number } | null;
}

export interface InviteResultDto {
  sent: number;
  noEmail: string[];
  alreadyLinked: number;
  failed: number;
}

export interface AuthOptionsDto {
  google: boolean;
  allowedDomains: string[];
  botLink: string | null;
}

export interface DirectoryPersonDto extends PersonDto {
  openTasks: number;
  sameNameCount: number;
}

export interface TaskDto {
  id: number;
  title: string;
  description: string | null;
  status: TaskStatusDto;
  priority: PriorityDto;
  dueAt: string | null;
  createdAt: string;
  completedAt: string | null;
  overdue: boolean;
  assignedVia: AssignedViaDto;
  assignee: PersonDto;
  assignedBy: PersonDto;
  createdBy: PersonDto;
}

export interface SummaryDto {
  open: number;
  inProgress: number;
  blocked: number;
  overdue: number;
  dueToday: number;
  highPriorityOpen: number;
  completedThisWeek: number;
  completedTotal: number;
  total: number;
  awaitingReview: number;
  ambiguous: number;
  noMatch: number;
  intakeFailed: number;
  intakeProcessing: number;
  momDrafts: number;
  momAwaitingApproval: number;
  pendingExtensions: number;
}

export interface DepartmentStatDto {
  department: string;
  total: number;
  open: number;
  done: number;
  overdue: number;
  completionRate: number;
}

export interface ActivityDto {
  id: number;
  at: string;
  actor: { empId: string; name: string } | null;
  action: string;
  entity: string;
  entityId: string;
  channel: string;
  summary: string;
}

export interface UpdateDto {
  id: number;
  author: PersonDto;
  body: string;
  important: boolean;
  taskId: number | null;
  createdAt: string;
}

export interface OverviewDto {
  summary: SummaryDto;
  departments: DepartmentStatDto[];
  upcoming: TaskDto[];
  attention: TaskDto[];
  updates: UpdateDto[];
  activity: ActivityDto[];
}

export interface CalendarDayDto {
  date: string;
  due: number;
  overdue: number;
  done: number;
}

export interface CandidateDto extends PersonDto {
  exactName: boolean;
  departmentMatch: boolean;
  previousChoices: number;
  lastChosenAt: string | null;
}

export interface ProposalDto {
  id: number;
  intakeId: number;
  seq: number;
  title: string;
  description: string | null;
  mentionedName: string | null;
  mentionedEmpId: string | null;
  departmentHint: string | null;
  duePhrase: string | null;
  dueAt: string | null;
  priority: PriorityDto;
  status: ProposalStatusDto;
  matchKind: MatchKindDto;
  candidates: CandidateDto[];
  assignee: PersonDto | null;
  taskId: number | null;
  rejectReason: string | null;
  reviewedBy: PersonDto | null;
  reviewedAt: string | null;
}

export interface IntakeDto {
  id: number;
  source: IntakeSourceDto;
  status: IntakeStatusDto;
  from: PersonDto;
  rawText: string | null;
  transcript: string | null;
  summary: string | null;
  hasAudio: boolean;
  audioDurationSec: number | null;
  error: string | null;
  createdAt: string;
  processedAt: string | null;
  proposals: ProposalDto[];
}

export interface TaskHistoryDto {
  task: TaskDto;
  history: ActivityDto[];
  source: { intakeId: number; proposalId: number; mentionedName: string | null; transcript: string | null } | null;
}

export interface AssigneeStatDto {
  assignee: PersonDto;
  total: number;
  open: number;
  done: number;
  overdue: number;
  onTimeRate: number | null;
}

export interface ReportDto {
  summary: SummaryDto;
  departments: DepartmentStatDto[];
  assignees: AssigneeStatDto[];
}

export interface ProposalInputDto {
  title?: string;
  description?: string | null;
  priority?: PriorityDto;
  dueAt?: string | null;
}

export interface AssignProposalDto extends ProposalInputDto {
  assigneeEmpId: string;
}

export interface ApiErrorDto {
  error: string;
  message: string;
}

export type MeetingStatusDto = 'scheduled' | 'recording' | 'processing' | 'failed' | 'draft' | 'approved';

export interface MinutesItemDto {
  key: string;
  title: string;
  ownerName: string | null;
  ownerEmpIds: string[];
  matchKind: MatchKindDto;
  candidateEmpIds: string[];
  departmentHint: string | null;
  duePhrase: string | null;
  dueAt: string | null;
  priority: PriorityDto;
}

export interface MinutesDocDto {
  crux: string;
  keyPoints: string[];
  decisions: string[];
  actionItems: MinutesItemDto[];
  openQuestions: string[];
  nextAgenda: string[];
}

export interface MeetingSummaryDto {
  id: number;
  title: string;
  series: string;
  scheduledAt: string;
  status: MeetingStatusDto;
  attendeeCount: number;
  audioParts: number;
  hasNotes: boolean;
  actionItems: number;
  approvalRequested: boolean;
  approvedAt: string | null;
}

export interface MeetingCandidateDto extends PersonDto {
  attendee: boolean;
  exactName: boolean;
  departmentMatch: boolean;
  previousChoices: number;
}

export interface MeetingDetailDto extends MeetingSummaryDto {
  agenda: string | null;
  notes: string | null;
  transcript: string | null;
  error: string | null;
  attendees: PersonDto[];
  minutes: MinutesDocDto | null;
  candidates: Record<string, MeetingCandidateDto>;
  carriedForward: TaskDto[];
  tasksCreated: TaskDto[];
  editedBy: PersonDto | null;
  approvedBy: PersonDto | null;
  previous: MeetingSummaryDto[];
}
