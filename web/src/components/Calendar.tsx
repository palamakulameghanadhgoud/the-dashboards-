import { useMemo, useState } from 'react';
import type { CalendarDayDto } from '../../../src/dashboard/contract';
import { useApi } from '../hooks';
import { istDayKey } from '../format';
import { navigate } from '../router';

const DOW = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

function monthKey(year: number, month: number): string {
  return `${year}-${String(month + 1).padStart(2, '0')}`;
}

export function Calendar({ note }: { note?: string }) {
  const todayKey = istDayKey(new Date());
  const [y0, m0] = todayKey.split('-').map(Number) as [number, number];
  const [cursor, setCursor] = useState({ year: y0, month: m0 - 1 });
  const key = monthKey(cursor.year, cursor.month);
  const { data } = useApi<CalendarDayDto[]>(`/calendar?month=${key}`);
  const byDay = useMemo(() => new Map((data ?? []).map((d) => [d.date, d])), [data]);

  const first = new Date(Date.UTC(cursor.year, cursor.month, 1));
  const startDow = first.getUTCDay();
  const daysInMonth = new Date(Date.UTC(cursor.year, cursor.month + 1, 0)).getUTCDate();
  const prevDays = new Date(Date.UTC(cursor.year, cursor.month, 0)).getUTCDate();
  const cells: { label: number; key: string | null }[] = [];
  for (let i = startDow - 1; i >= 0; i--) cells.push({ label: prevDays - i, key: null });
  for (let d = 1; d <= daysInMonth; d++) cells.push({ label: d, key: `${key}-${String(d).padStart(2, '0')}` });
  while (cells.length % 7 !== 0) cells.push({ label: cells.length - startDow - daysInMonth + 1, key: null });

  const title = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(first);
  const move = (delta: number) =>
    setCursor((c) => {
      const m = c.month + delta;
      return { year: c.year + Math.floor(m / 12), month: ((m % 12) + 12) % 12 };
    });

  return (
    <div className="card card-pad">
      <div className="cal-head">
        <div className="cal-title">🗓️ {title}</div>
        <div>
          <button className="cal-nav" aria-label="Previous month" onClick={() => move(-1)}>‹</button>
          <button className="cal-nav" aria-label="Next month" onClick={() => move(1)}>›</button>
        </div>
      </div>
      <div className="cal-grid">
        {DOW.map((d) => (
          <div key={d} className="cal-dow">{d}</div>
        ))}
        {cells.map((c, i) => {
          const day = c.key ? byDay.get(c.key) : undefined;
          const cls = ['cal-day', c.key ? '' : 'other', c.key === todayKey ? 'today' : ''].join(' ');
          const tip = day ? `${day.due} due · ${day.overdue} overdue · ${day.done} done` : undefined;
          return (
            <div
              key={i}
              className={cls}
              title={tip}
              style={day ? { cursor: 'pointer' } : undefined}
              onClick={day ? () => navigate(day.overdue ? '/tasks?status=overdue' : '/tasks?status=open') : undefined}
            >
              <span className="num">{c.label}</span>
              {day ? (
                <span className="cal-dots">
                  {day.overdue ? <i className="dot-red" /> : null}
                  {day.due ? <i className="dot-blue" /> : null}
                  {day.done ? <i className="dot-green" /> : null}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
      {note ? <div className="cal-note">● {note}</div> : null}
      <div className="legend">
        <span><i className="dot-red" style={{ borderRadius: '50%' }} />Overdue</span>
        <span><i className="dot-blue" style={{ borderRadius: '50%' }} />Due</span>
        <span><i className="dot-green" style={{ borderRadius: '50%' }} />Completed</span>
      </div>
    </div>
  );
}
