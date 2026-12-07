import type { Employee } from '@prisma/client';

export type { Employee };

export interface AssigneeRef {
  empId: string | null;
  name: string | null;
}

export type AssigneeResolution =
  | { kind: 'found'; employee: Employee }
  | { kind: 'ambiguous'; candidates: Employee[] }
  | { kind: 'not_found'; query: string };

export interface SharedContact {
  phoneNumber: string;
  contactUserId: number | undefined;
}

export type LinkResult =
  | { kind: 'linked'; employee: Employee }
  | { kind: 'already_linked'; employee: Employee }
  | { kind: 'not_own_contact' }
  | { kind: 'no_pending_request' }
  | { kind: 'verification_failed'; attemptsLeft: number }
  | { kind: 'emp_linked_elsewhere' }
  | { kind: 'locked' };

export interface AssigneeCandidate {
  employee: Employee;
  exactName: boolean;
  departmentMatch: boolean;
}
