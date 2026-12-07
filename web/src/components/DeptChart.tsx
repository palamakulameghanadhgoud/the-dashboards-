import type { DepartmentStatDto } from '../../../src/dashboard/contract';
import { Link } from '../router';
import { Empty } from './ui';

export const TARGET = 75;

function tone(rate: number): string {
  if (rate >= TARGET) return 'var(--green)';
  if (rate >= 60) return 'var(--amber)';
  return 'var(--red)';
}

export function DeptChart({ departments, linkMore = true }: { departments: DepartmentStatDto[]; linkMore?: boolean }) {
  const withWork = departments.filter((d) => d.open + d.done > 0);
  const open = withWork.reduce((a, d) => a + d.open, 0);
  const done = withWork.reduce((a, d) => a + d.done, 0);
  const overall = open + done === 0 ? 0 : Math.round((done / (open + done)) * 100);
  const below = withWork.filter((d) => d.completionRate < TARGET).length;

  return (
    <div className="card card-pad">
      <div className="card-head">
        <div>
          <div className="card-title">Department-wise progress</div>
          <div className="card-sub">
            {withWork.length} departments · completion rate of assigned tasks · target {TARGET}%
          </div>
        </div>
        <div className="row">
          <span className="pill green">Overall {overall}%</span>
          {below > 0 ? <span className="pill red">⚠ {below} below {TARGET}%</span> : null}
          {linkMore ? <Link to="/departments">View departments →</Link> : null}
        </div>
      </div>
      {withWork.length === 0 ? (
        <Empty icon="📊" title="No tasks yet">
          Department progress appears once tasks are assigned.
        </Empty>
      ) : (
        <>
          <div className="chart">
            <div className="chart-grid">
              {[100, 50, 25, 0].map((v) => (
                <div key={v} className="chart-line" style={{ top: `${100 - v}%` }}>
                  <span>{v}%</span>
                </div>
              ))}
              <div className="chart-target" style={{ top: `${100 - TARGET}%` }}>
                <span>{TARGET}%</span>
              </div>
            </div>
            <div className="bars">
              {withWork.map((d) => (
                <div className="bar-col" key={d.department} title={`${d.department}: ${d.done} done, ${d.open} open, ${d.overdue} overdue`}>
                  <div className="bar" style={{ height: `${Math.max(d.completionRate, 1)}%`, background: tone(d.completionRate) }}>
                    <div className="bar-val" style={{ color: tone(d.completionRate) }}>
                      {d.completionRate}%
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="bar-labels">
            {withWork.map((d) => (
              <div className="bar-label" key={d.department}>
                <b title={d.department}>{d.department}</b>
                {d.done}/{d.open + d.done}
                {d.overdue > 0 ? <span className="overdue-text"> · {d.overdue}⚠</span> : null}
              </div>
            ))}
          </div>
          <div className="legend">
            <span><i style={{ background: 'var(--green)' }} />On track {TARGET}%+</span>
            <span><i style={{ background: 'var(--amber)' }} />Watch 60–{TARGET}%</span>
            <span><i style={{ background: 'var(--red)' }} />Behind below 60%</span>
            <span>---- {TARGET}% target</span>
            <span className="spacer" />
            <b style={{ color: 'var(--text)' }}>
              {withWork.length - below} of {withWork.length} departments on track
            </b>
          </div>
        </>
      )}
    </div>
  );
}
