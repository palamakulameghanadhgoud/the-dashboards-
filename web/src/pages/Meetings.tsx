import { useState } from 'react';
import { api } from '../api';
import { useToast } from '../toast';
import type { MeDto, MeetingDetailDto, MeetingStatusDto, MeetingSummaryDto } from '../../../src/dashboard/contract';
import { ScheduleMeetingDrawer } from '../components/ScheduleMeeting';
import { Chip, Empty, Loadable, PageHead } from '../components/ui';
import { fmtDateTime } from '../format';
import { useApi } from '../hooks';
import { Link, navigate, useLocation } from '../router';

type Tab = 'upcoming' | 'minutes' | 'history';

export const MEETING_STATUS: Record<MeetingStatusDto, { label: string; tone: string }> = {
  scheduled: { label: 'Scheduled', tone: 'grey' },
  recording: { label: 'Recording', tone: 'red' },
  processing: { label: 'Drafting…', tone: 'teal' },
  failed: { label: 'Draft failed', tone: 'red' },
  draft: { label: 'Draft minutes', tone: 'amber' },
  approved: { label: 'Approved', tone: 'green' },
};

export function MeetingStatusChip({ m }: { m: Pick<MeetingSummaryDto, 'status' | 'approvalRequested'> }) {
  if (m.status === 'draft' && m.approvalRequested) return <Chip tone="violet">Awaiting approval</Chip>;
  const s = MEETING_STATUS[m.status];
  return <Chip tone={s.tone}>{s.label}</Chip>;
}

export function MeetingsPage({ me }: { me: MeDto }) {
  const { query } = useLocation();
  const tab = (query.get('tab') as Tab | null) ?? 'upcoming';
  const [scheduling, setScheduling] = useState(false);
  const toast = useToast();
  const startNow = async () => {
    const now = new Date();
    const label = now.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    try {
      const m = await api.post<MeetingDetailDto>('/meetings', {
        title: `Meeting on ${label}`,
        seriesName: 'General meetings',
        scheduledAt: now.toISOString(),
        attendeeEmpIds: [me.empId],
        notify: false,
      });
      navigate(`/meetings/${m.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
  };
  const { data, error, loading } = useApi<MeetingSummaryDto[]>(`/meetings?tab=${tab}`, 15_000);

  const tabs: { key: Tab; label: string }[] = [
    { key: 'upcoming', label: 'Upcoming' },
    { key: 'minutes', label: 'Minutes in progress' },
    { key: 'history', label: 'Approved minutes' },
  ];

  return (
    <>
      <PageHead
        title="Meetings & minutes"
        sub="Record with the mic on the meeting page, on Telegram with /minutes, or upload a file. AI drafts the crux, decisions and action items; the PA checks, the Principal approves, and the action items become tasks."
        actions={
          me.can.scheduleMeetings ? (
            <>
              <button className="btn" onClick={startNow}>🎙️ Start a meeting now</button>
              <button className="btn primary" onClick={() => setScheduling(true)}>＋ Schedule meeting</button>
            </>
          ) : null
        }
      />
      <div className="toolbar">
        <div className="tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t.key} role="tab" aria-selected={tab === t.key} className={`tab ${tab === t.key ? 'active' : ''}`} onClick={() => navigate(`/meetings?tab=${t.key}`)}>
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div className="card">
        <Loadable data={data} error={error} loading={loading}>
          {(rows) =>
            rows.length === 0 ? (
              <Empty icon="🗓️" title={tab === 'upcoming' ? 'No meetings scheduled' : tab === 'minutes' ? 'No minutes in progress' : 'No approved minutes yet'} />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Meeting</th>
                      <th className="num">Attendees</th>
                      <th>Captured</th>
                      <th className="num">Action items</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((m) => (
                      <tr key={m.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/meetings/${m.id}`)}>
                        <td style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(m.scheduledAt)}</td>
                        <td>
                          <Link to={`/meetings/${m.id}`}><span className="cell-title">{m.title}</span></Link>
                          {m.series !== m.title ? <div className="cell-sub">Series: {m.series}</div> : null}
                        </td>
                        <td className="num">{m.attendeeCount}</td>
                        <td className="small">
                          {m.audioParts ? `🎙️ ${m.audioParts} part${m.audioParts > 1 ? 's' : ''}` : ''} {m.hasNotes ? '📝 notes' : ''}
                          {!m.audioParts && !m.hasNotes ? <span className="muted">—</span> : null}
                        </td>
                        <td className="num">{m.actionItems || '—'}</td>
                        <td><MeetingStatusChip m={m} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          }
        </Loadable>
      </div>
      {scheduling ? <ScheduleMeetingDrawer onClose={() => setScheduling(false)} /> : null}
    </>
  );
}
