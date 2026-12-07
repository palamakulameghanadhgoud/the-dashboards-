import type { JobHandler } from './types.js';

export const runEscalation: JobHandler = async ({ logger }) => {
  logger.info('escalation: scheduled for Phase 2, skipping');
};
