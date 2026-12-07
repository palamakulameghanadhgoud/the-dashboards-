import type { Followup, FollowupStatus, FollowupType } from '@prisma/client';

export type { Followup, FollowupStatus, FollowupType };

export const STUCK_CARRY_THRESHOLD = 3;

export const OPEN_FOLLOWUP_STATUSES: FollowupStatus[] = ['open', 'ack', 'in_progress', 'blocked'];
