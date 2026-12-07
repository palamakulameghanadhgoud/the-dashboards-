import type { FollowupAgent } from '../modules/agent/followups.js';
import type { ReminderService } from '../modules/reminders/service.js';
import type { Logger } from '../utils/logger.js';

export interface JobContext {
  logger: Logger;
  reminders: ReminderService;
  followups: FollowupAgent;
}

export type JobHandler = (ctx: JobContext) => Promise<void>;
