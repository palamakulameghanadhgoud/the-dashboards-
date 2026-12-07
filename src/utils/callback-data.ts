import type { TaskAction } from '../modules/tasks/types.js';

export type CallbackPayload =
  | { kind: 'task'; action: TaskAction; taskId: number }
  | { kind: 'assign_confirm'; draftId: string }
  | { kind: 'assign_cancel'; draftId: string }
  | { kind: 'assign_pick'; draftId: string; empId: string }
  | { kind: 'ext_request'; taskId: number }
  | { kind: 'ext_decide'; approve: boolean; requestId: number }
  | { kind: 'meeting_capture'; meetingId: number }
  | { kind: 'meeting_new' }
  | { kind: 'agent'; run: boolean; planId: string };

export const callbackData = {
  task: (action: TaskAction, taskId: number) => `tk:${action}:${taskId}`,
  assignConfirm: (draftId: string) => `as:ok:${draftId}`,
  assignCancel: (draftId: string) => `as:no:${draftId}`,
  assignPick: (draftId: string, empId: string) => `as:pk:${draftId}:${empId}`,
  extRequest: (taskId: number) => `ex:rq:${taskId}`,
  extDecide: (approve: boolean, requestId: number) => `ex:${approve ? 'ok' : 'no'}:${requestId}`,
  meetingCapture: (meetingId: number) => `mt:cap:${meetingId}`,
  meetingNew: () => 'mt:new',
  agent: (run: boolean, planId: string) => `ag:${run ? 'ok' : 'no'}:${planId}`,
};

const AGENT_RE = /^ag:(ok|no):([A-Za-z0-9_-]{8,32})$/;

const EXT_REQ_RE = /^ex:rq:(\d{1,10})$/;
const EXT_DECIDE_RE = /^ex:(ok|no):(\d{1,10})$/;
const MEETING_RE = /^mt:cap:(\d{1,10})$/;

const TASK_RE = /^tk:(ack|help|done):(\d{1,10})$/;
const ASSIGN_RE = /^as:(ok|no):([A-Za-z0-9_-]{8,32})$/;
const PICK_RE = /^as:pk:([A-Za-z0-9_-]{8,32}):([A-Za-z0-9_.-]{1,32})$/;

export function parseCallbackData(data: string): CallbackPayload | null {
  let m = TASK_RE.exec(data);
  if (m) return { kind: 'task', action: m[1] as TaskAction, taskId: Number(m[2]) };
  m = ASSIGN_RE.exec(data);
  if (m)
    return m[1] === 'ok'
      ? { kind: 'assign_confirm', draftId: m[2]! }
      : { kind: 'assign_cancel', draftId: m[2]! };
  m = PICK_RE.exec(data);
  if (m) return { kind: 'assign_pick', draftId: m[1]!, empId: m[2]! };
  m = EXT_REQ_RE.exec(data);
  if (m) return { kind: 'ext_request', taskId: Number(m[1]) };
  m = EXT_DECIDE_RE.exec(data);
  if (m) return { kind: 'ext_decide', approve: m[1] === 'ok', requestId: Number(m[2]) };
  m = MEETING_RE.exec(data);
  if (m) return { kind: 'meeting_capture', meetingId: Number(m[1]) };
  if (data === 'mt:new') return { kind: 'meeting_new' };
  m = AGENT_RE.exec(data);
  if (m) return { kind: 'agent', run: m[1] === 'ok', planId: m[2]! };
  return null;
}
