import type { MeDto, ReportDto } from '../../../src/dashboard/contract';
import { DeptChart } from '../components/DeptChart';
import { Chip, Empty, Loadable, PageHead, PersonCell } from '../components/ui';
import { useApi } from '../hooks';

export function ReportsPage(_props: { me: MeDto }) {
  const { data, error, loading } = useApi<ReportDto>('/reports');
  return (
    <>
      <PageHead
        title="Reports"
        sub="Workload, completion and on-time delivery across the campus."
        actions={<a className="btn" href="/api/reports/tasks.csv">⬇ Download all tasks (CSV)</a>}
      />
      <Loadable data={data} error={error} loading={loading}>
        {(r) => {
          const s = r.summary;
          const completion = s.open + s.completedTotal === 0 ? 0 : Math.round((s.completedTotal / (s.open + s.completedTotal)) * 100);
          const tiles = [
            { label: 'Tasks (excl. cancelled)', value: s.total, icon: '📋' },
            { label: 'Completion rate', value: `${completion}%`, icon: '✅' },
            { label: 'Overdue now', value: s.overdue, icon: '⏰' },
            { label: 'Done this week', value: s.completedThisWeek, icon: '📈' },
          ];
          return (
            <div className="stack">
              <div className="stat-grid">
                {tiles.map((t) => (
                  <div key={t.label} className="card stat">
                    <span className="icon-circle" aria-hidden>{t.icon}</span>
                    <div>
                      <div className="stat-value">{t.value}</div>
                      <div className="stat-label">{t.label}</div>
                    </div>
                  </div>
                ))}
              </div>
              <DeptChart departments={r.departments} />
              <div className="card">
                <div className="card-pad" style={{ paddingBottom: 6 }}>
                  <div className="card-title">By person</div>
                  <div className="card-sub">On-time = completed on or before the deadline (tasks with a deadline only)</div>
                </div>
                {r.assignees.length === 0 ? (
                  <Empty icon="📊" title="No tasks yet" />
                ) : (
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Person</th>
                          <th className="num">Total</th>
                          <th className="num">Open</th>
                          <th className="num">Done</th>
                          <th className="num">Overdue</th>
                          <th className="num">On-time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.assignees.map((a) => (
                          <tr key={a.assignee.empId}>
                            <td><PersonCell person={a.assignee} /></td>
                            <td className="num">{a.total}</td>
                            <td className="num">{a.open}</td>
                            <td className="num">{a.done}</td>
                            <td className={`num ${a.overdue ? 'overdue-text' : ''}`}>{a.overdue}</td>
                            <td className="num">
                              {a.onTimeRate === null ? <span className="muted">—</span> : (
                                <Chip tone={a.onTimeRate >= 75 ? 'green' : a.onTimeRate >= 50 ? 'amber' : 'red'}>{a.onTimeRate}%</Chip>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          );
        }}
      </Loadable>
    </>
  );
}
