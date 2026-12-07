import type { MeDto, OverviewDto } from '../../../src/dashboard/contract';
import { DeptChart } from '../components/DeptChart';
import { Loadable, PageHead } from '../components/ui';
import { useApi } from '../hooks';
import { Link } from '../router';

export function DepartmentsPage(_props: { me: MeDto }) {
  const { data, error, loading } = useApi<OverviewDto>('/overview');
  return (
    <>
      <PageHead title="Departments" sub="Task progress by the department of the person assigned." />
      <Loadable data={data} error={error} loading={loading}>
        {(o) => (
          <div className="stack">
            <DeptChart departments={o.departments} linkMore={false} />
            <div className="card">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Department</th>
                      <th className="num">Total</th>
                      <th className="num">Open</th>
                      <th className="num">Done</th>
                      <th className="num">Overdue</th>
                      <th className="num">Completion</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {o.departments.map((d) => (
                      <tr key={d.department}>
                        <td className="cell-title">{d.department}</td>
                        <td className="num">{d.total}</td>
                        <td className="num">{d.open}</td>
                        <td className="num">{d.done}</td>
                        <td className={`num ${d.overdue ? 'overdue-text' : ''}`}>{d.overdue}</td>
                        <td className="num">{d.completionRate}%</td>
                        <td className="num">
                          <Link to={`/tasks?status=all&department=${encodeURIComponent(d.department)}`}>Tasks →</Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </Loadable>
    </>
  );
}
