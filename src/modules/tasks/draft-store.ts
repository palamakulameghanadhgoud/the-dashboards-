import { randomBytes } from 'node:crypto';
import { ASSIGN_DRAFT_RESULT_TTL_SECONDS, ASSIGN_DRAFT_TTL_SECONDS } from '../../config/constants.js';
import type { KeyValueStore } from '../../db/redis.js';
import type { AssignDraft } from './types.js';

const draftKey = (id: string) => `assign:draft:${id}`;
const resultKey = (id: string) => `assign:result:${id}`;
const claimKey = (id: string) => `assign:claim:${id}`;
const CLAIM_TTL_SECONDS = 120;

export interface AssignDraftStore {
  newId(): string;
  save(draft: AssignDraft): Promise<void>;
  get(id: string): Promise<AssignDraft | null>;
  claim(id: string): Promise<boolean>;
  release(id: string): Promise<void>;
  take(id: string): Promise<AssignDraft | null>;
  remove(id: string): Promise<void>;
  markCreated(id: string, taskId: number): Promise<void>;
  getCreatedTaskId(id: string): Promise<number | null>;
}

export function createAssignDraftStore(kv: KeyValueStore): AssignDraftStore {
  const decode = (raw: string | null): AssignDraft | null => (raw ? (JSON.parse(raw) as AssignDraft) : null);
  return {
    newId: () => randomBytes(9).toString('base64url'),
    save: (draft) => kv.set(draftKey(draft.id), JSON.stringify(draft), ASSIGN_DRAFT_TTL_SECONDS),
    get: async (id) => decode(await kv.get(draftKey(id))),
    claim: (id) => kv.setIfAbsent(claimKey(id), '1', CLAIM_TTL_SECONDS),
    release: (id) => kv.del(claimKey(id)),
    take: async (id) => decode(await kv.getDel(draftKey(id))),
    remove: (id) => kv.del(draftKey(id)),
    markCreated: (id, taskId) => kv.set(resultKey(id), String(taskId), ASSIGN_DRAFT_RESULT_TTL_SECONDS),
    async getCreatedTaskId(id) {
      const raw = await kv.get(resultKey(id));
      return raw ? Number(raw) : null;
    },
  };
}
