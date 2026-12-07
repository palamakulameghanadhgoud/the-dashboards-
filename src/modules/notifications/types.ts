export interface OutboundButton {
  text: string;
  data: string;
}

export interface OutboundMessage {
  text: string;
  buttons?: OutboundButton[][];
}

export interface MessageSender {
  send(chatId: bigint, message: OutboundMessage): Promise<{ messageId: number }>;
}

export const NotificationType = {
  TaskAssigned: 'task.assigned',
  TaskStatusChanged: 'task.status_changed',
  TaskUpdated: 'task.updated',
  TaskReassigned: 'task.reassigned',
  TaskCancelled: 'task.cancelled',
  TaskNudge: 'task.nudge',
  IntakeAck: 'intake.ack',
  IntakeForReview: 'intake.for_review',
  IntakeFailed: 'intake.failed',
  OfficeUpdate: 'office.update',
  DashboardLogin: 'dashboard.login',
  ExtensionRequested: 'extension.requested',
  ExtensionDecided: 'extension.decided',
  ReminderDue: 'reminder.due',
  DailyBrief: 'brief.daily',
  MeetingMinutes: 'meeting.minutes',
  MeetingDraftReady: 'meeting.draft_ready',
  MeetingApprovalRequested: 'meeting.approval_requested',
  DirectMessage: 'contact.message',
  CallNotice: 'contact.call',
  AgentFollowup: 'agent.followup',
  AgentSummary: 'agent.summary',
} as const;

export type NotificationType = (typeof NotificationType)[keyof typeof NotificationType];

export type DeliveryResult =
  { delivered: true; messageId: number } | { delivered: false; reason: 'not_linked' | 'send_failed' };
