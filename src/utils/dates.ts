import * as chrono from 'chrono-node';
import { DateTime } from 'luxon';
import { IST_OFFSET_MINUTES, IST_ZONE } from '../config/timezone.js';

const parser = chrono.en.GB;

export function nowIst(now: Date = new Date()): DateTime {
  return DateTime.fromJSDate(now, { zone: IST_ZONE });
}

export function resolveDuePhrase(phrase: string, now: Date, defaultHour: number): Date | null {
  const results = parser.parse(phrase, { instant: now, timezone: IST_OFFSET_MINUTES }, { forwardDate: true });
  const first = results[0];
  if (!first) return null;
  const c = first.start;
  const year = c.get('year');
  const month = c.get('month');
  const day = c.get('day');
  if (year === null || month === null || day === null) return null;
  const hasTime = c.isCertain('hour');
  const local = DateTime.fromObject(
    {
      year,
      month,
      day,
      hour: hasTime ? (c.get('hour') ?? defaultHour) : defaultHour,
      minute: hasTime ? (c.get('minute') ?? 0) : 0,
    },
    { zone: IST_ZONE },
  );
  return local.isValid ? local.toJSDate() : null;
}

export function istDateTimeToDate(isoDate: string, time: string | null, defaultHour: number): Date | null {
  const [h, m] = time ? time.split(':').map(Number) : [defaultHour, 0];
  const dt = DateTime.fromISO(isoDate, { zone: IST_ZONE }).set({
    hour: h,
    minute: m,
    second: 0,
    millisecond: 0,
  });
  return dt.isValid ? dt.toJSDate() : null;
}

export function formatIst(date: Date): string {
  return nowIst(date).toFormat('ccc, d LLL yyyy, h:mm a');
}

export function describeNowForPrompt(now: Date): string {
  return nowIst(now).toFormat("cccc, yyyy-LL-dd HH:mm 'IST'");
}

export function startOfIstDay(now: Date): Date {
  return nowIst(now).startOf('day').toJSDate();
}
