import { useEffect, useMemo, useState } from 'react';
import type { DirectoryPersonDto, MeDto, StaffDto } from '../../../src/dashboard/contract';
import { NewTaskButton } from '../components/NewTask';
import { StaffDrawer } from '../components/StaffDrawer';
import { Chip, Loadable, PageHead, RoleChip } from '../components/ui';
import { useApi } from '../hooks';
import { Link } from '../router';

type Row = DirectoryPersonDto & { phone?: string | null; editable?: boolean };

export function DirectoryPage({ me }: { me: MeDto }) {
  const manage = me.can.manageStaff;
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<StaffDto | null | 'new'>(null);
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(q), 250);
    return () => window.clearTimeout(t);
  }, [q]);
  const people = useApi<DirectoryPersonDto[]>(`/people?q=${encodeURIComponent(debounced)}`);
  const staff = useApi<StaffDto[]>(manage ? `/staff?q=${encodeURIComponent(debounced)}&inactive=${showInactive ? '1' : '0'}` : null);
  const departments = useApi<string[]>(manage ? '/departments' : null);

  const rows = useMemo<Row[] | null>(() => {
    if (!manage) return people.data;
    if (!staff.data || !people.data) return null;
    const open = new Map(people.data.map((p) => [p.empId, p.openTasks]));
    return staff.data.map((s) => ({ ...s, openTasks: open.get(s.empId) ?? 0, sameNameCount: 0 }));
  }, [manage, people.data, staff.data]);

  const reload = () => {
    void people.reload();
    void staff.reload();
    void departments.reload();
  };

  return (
    <>
      <PageHead
        title={manage ? 'Staff directory' : 'Directory'}
        sub="Everyone the office can assign work to. Each person has a unique employee ID."
        actions={manage ? <button className="btn primary" onClick={() => setEditing('new')}>＋ Add staff</button> : null}
      />
      <div className="toolbar">
        <input className="input" placeholder="Search name, ID, department, designation or phone" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 320 }} />
        {manage ? (
          <label className="small muted" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show deactivated
          </label>
        ) : null}
      </div>
      <div className="card">
        <Loadable data={rows} error={people.error ?? staff.error} loading={people.loading || staff.loading}>
          {(list) => (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>ID</th>
                    <th>Department</th>
                    <th>Designation</th>
                    <th>Role</th>
                    {manage ? <th>Mobile</th> : null}
                    <th>Telegram</th>
                    <th className="num">Open tasks</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {list.map((p) => (
                    <tr key={p.empId} style={p.active ? undefined : { opacity: 0.55 }}>
                      <td>
                        <div className="cell-title">{p.name}</div>
                        {!p.active ? <Chip tone="grey">Deactivated</Chip> : null}
                      </td>
                      <td><b>{p.empId}</b></td>
                      <td>{p.department ?? '—'}</td>
                      <td>{p.designation ?? '—'}</td>
                      <td><RoleChip role={p.role} /></td>
                      {manage ? <td>{p.phone ? `••••••${p.phone.slice(-4)}` : <Chip tone="amber">Missing</Chip>}</td> : null}
                      <td>{p.telegramLinked ? <Chip tone="green">Linked</Chip> : <Chip tone="grey">Not linked</Chip>}</td>
                      <td className="num">
                        {p.openTasks > 0 ? <Link to={`/tasks?status=open&assignee=${encodeURIComponent(p.empId)}`}>{p.openTasks}</Link> : 0}
                      </td>
                      <td className="num" style={{ whiteSpace: 'nowrap' }}>
                        {manage && p.editable ? (
                          <button className="btn small" style={{ marginRight: 6 }} onClick={() => setEditing(p as StaffDto)}>Edit</button>
                        ) : null}
                        {p.active ? <NewTaskButton small preset={p} /> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Loadable>
      </div>
      {editing !== null ? (
        <StaffDrawer
          me={me}
          person={editing === 'new' ? null : editing}
          departments={departments.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            reload();
            setEditing(editing === 'new' ? null : saved);
          }}
        />
      ) : null}
    </>
  );
}
