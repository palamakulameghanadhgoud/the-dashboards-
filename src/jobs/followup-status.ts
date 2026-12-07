import type { JobHandler } from './types.js';

export const runFollowupStatus: JobHandler = async ({ logger }) => {
  logger.info('followup-status: scheduled for Phase 2, skipping');
};
