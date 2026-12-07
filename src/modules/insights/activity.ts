import type { AuditRow } from './repository.js';

const STATUS_WORD: Record<string, string> = {
  open: 'open',
  ack: 'acknowledged',
  in_progress: 'in progress',
  blocked: 'needs help',
  done: 'done',
  cancelled: 'cancelled',
};

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

export function describeActivity(row: AuditRow): string {
  const after = obj(row.after);
  const before = obj(row.before);
  const id = row.entityId;
  switch (row.action) {
    case 'task.created':
      return `Created task #${id}: ${String(after.title ?? '')}`;
    case 'task.status_changed':
      return `Task #${id} marked ${STATUS_WORD[String(after.status)] ?? String(after.status)}${after.note ? ` — “${String(after.note)}”` : ''}`;
    case 'task.reassigned':
      return `Reassigned task #${id} from ${String(before.assigneeEmpId)} to ${String(after.assigneeEmpId)}${after.note ? ` — “${String(after.note)}”` : ''}`;
    case 'task.updated':
      return `Updated task #${id} (${Object.keys(after).join(', ')})`;
    case 'task.cancelled':
      return `Cancelled task #${id}${after.reason ? ` — “${String(after.reason)}”` : ''}`;
    case 'task.nudged':
      return `Sent a reminder for task #${id}${after.delivered === false ? ' (not delivered)' : ''}`;
    case 'intake.received':
      return `New ${after.source === 'telegram_voice' ? 'voice note' : 'message'} #${id} received`;
    case 'intake.processed':
      return `Extracted ${String(after.items ?? 0)} action item(s) from message #${id}`;
    case 'intake.failed':
      return `Message #${id} could not be processed: ${String(after.reason ?? '')}`;
    case 'intake.retried':
      return `Retried message #${id}`;
    case 'proposal.assigned':
      return `Verified item #${id} and assigned it to ${String(after.assigneeEmpId)} as task #${String(after.taskId)}${after.fromCandidates === false ? ' (chosen outside the suggested matches)' : ''}`;
    case 'proposal.rejected':
      return `Dismissed item #${id}${after.reason ? ` — “${String(after.reason)}”` : ''}`;
    case 'proposal.edited':
      return `Edited item #${id}`;
    case 'proposal.added':
      return `Added item #${id} by hand`;
    case 'employee.telegram_linked':
      return `Linked Telegram for ${id}`;
    case 'update.posted':
      return `Posted an update${after.important ? ' (important)' : ''}`;
    case 'employee.created':
      return `Added staff member ${String(after.name ?? '')} (${id})`;
    case 'employee.updated':
      return `Updated staff details for ${id}${before.active === true && after.active === false ? ' (deactivated)' : before.active === false && after.active === true ? ' (re-activated)' : ''}`;
    case 'employee.telegram_unlinked':
      return `Reset the Telegram link for ${id}`;
    case 'extension.requested':
      return `Asked for more time on task #${id}${after.reason ? ` — “${String(after.reason)}”` : ''}`;
    case 'extension.approved':
      return `Approved more time on task #${id}`;
    case 'extension.rejected':
      return `Declined more time on task #${id}`;
    case 'meeting.scheduled':
      return `Scheduled meeting #${id}: ${String(after.title ?? '')}`;
    case 'meeting.captured':
      return `Added ${String(after.kind ?? 'notes')} to meeting #${id}`;
    case 'meeting.processed':
      return `Drafted minutes for meeting #${id} (${String(after.actionItems ?? 0)} action item(s))`;
    case 'meeting.failed':
      return `Minutes for meeting #${id} could not be drafted: ${String(after.reason ?? '')}`;
    case 'meeting.mom_edited':
      return `Edited the minutes of meeting #${id}`;
    case 'meeting.approval_requested':
      return `Sent the minutes of meeting #${id} for approval`;
    case 'meeting.approved':
      return `Approved the minutes of meeting #${id} (${String(after.tasks ?? 0)} task(s) created)`;
    case 'dashboard.login':
      return 'Signed in to the dashboard';
    default:
      return `${row.action} ${row.entity} ${id}`;
  }
}
