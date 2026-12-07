import type { PersonDto, PriorityDto, TaskStatusDto } from '../../src/dashboard/contract';

const ZONE = 'Asia/Kolkata';
const dateTime = new Intl.DateTimeFormat('en-IN', {
  timeZone: ZONE,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
});
const dateOnly = new Intl.DateTimeFormat('en-IN', { timeZone: ZONE, day: 'numeric', month: 'short', year: 'numeric' });
const parts = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export const fmtDateTime = (iso: string | null) => (iso ? dateTime.format(new Date(iso)) : '—');
export const fmtDate = (iso: string | null) => (iso ? dateOnly.format(new Date(iso)) : '—');

function istParts(d: Date) {
  const o: Record<string, string> = {};
  for (const p of parts.formatToParts(d)) o[p.type] = p.value;
  return o;
}

export function istDayKey(d: Date): string {
  const o = istParts(d);
  return `${o.year}-${o.month}-${o.day}`;
}

export function toInputValue(iso: string | null): string {
  if (!iso) return '';
  const o = istParts(new Date(iso));
  return `${o.year}-${o.month}-${o.day}T${o.hour}:${o.minute}`;
}

export function fromInputValue(value: string): string | null {
  return value ? new Date(`${value}:00+05:30`).toISOString() : null;
}

export function badgeParts(iso: string): { day: string; month: string } {
  const d = new Date(iso);
  return {
    day: new Intl.DateTimeFormat('en-IN', { timeZone: ZONE, day: '2-digit' }).format(d),
    month: new Intl.DateTimeFormat('en-IN', { timeZone: ZONE, month: 'short' }).format(d).toUpperCase(),
  };
}

export function relative(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.round(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return days < 30 ? `${days}d ago` : fmtDate(iso);
}

export function dueIn(iso: string | null): string {
  if (!iso) return 'No deadline';
  const diff = new Date(iso).getTime() - Date.now();
  const hours = Math.round(diff / 3_600_000);
  if (diff < 0) {
    const late = Math.abs(hours);
    return late < 24 ? `${late}h overdue` : `${Math.round(late / 24)}d overdue`;
  }
  if (hours < 24) return `in ${Math.max(hours, 1)}h`;
  return `in ${Math.round(hours / 24)}d`;
}

export const STATUS_LABEL: Record<TaskStatusDto, string> = {
  open: 'Open',
  ack: 'Acknowledged',
  in_progress: 'In progress',
  blocked: 'Needs help',
  done: 'Done',
  cancelled: 'Cancelled',
};

export const STATUS_TONE: Record<TaskStatusDto, string> = {
  open: 'blue',
  ack: 'teal',
  in_progress: 'teal',
  blocked: 'red',
  done: 'green',
  cancelled: 'grey',
};

export const PRIORITY_TONE: Record<PriorityDto, string> = {
  low: 'grey',
  medium: 'blue',
  high: 'amber',
  critical: 'red',
};

export const ROLE_LABEL = { principal: 'Principal', pa: 'PA', employee: 'Employee' } as const;

export function personLine(p: PersonDto): string {
  return [p.designation, p.department].filter(Boolean).join(' · ') || ROLE_LABEL[p.role];
}

export function initials(name: string): string {
  const words = name
    .replace(/^(dr|prof|mr|mrs|ms)\.?\s+/i, '')
    .split(/\s+/)
    .filter(Boolean);
  return ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? '')).toUpperCase() || '?';
}
