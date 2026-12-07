import { useEffect, useMemo, useState } from 'react';
import type { MeDto, TaskDto, TaskFilterDto } from '../../../src/dashboard/contract';
import { qs } from '../api';
import { NewTaskButton } from '../components/NewTask';
import { TaskDrawer } from '../components/TaskDrawer';
import { TaskTable } from '../components/TaskTable';
import { Loadable, PageHead } from '../components/ui';
import { useApi } from '../hooks';
import { navigate, useLocation } from '../router';

const TABS: { key: TaskFilterDto; label: string }[] = [
  { key: 'open', label: 'Open' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'blocked', label: 'Needs help' },
  { key: 'done', label: 'Completed' },
  { key: 'cancelled', label: 'Cancelled' },
  { key: 'all', label: 'All' },
];

export function TasksPage({ me }: { me: MeDto }) {
  const { query } = useLocation();
  const status = (TABS.find((t) => t.key === query.get('status'))?.key ?? 'open') as TaskFilterDto;
  const priority = query.get('priority') ?? '';
  const department = query.get('department') ?? '';
  const assignee = query.get('assignee') ?? '';
  const [search, setSearch] = useState(query.get('q') ?? '');
  const [debounced, setDebounced] = useState(search);
  const [openTask, setOpenTask] = useState<number | null>(query.get('open') ? Number(query.get('open')) : null);

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(search), 250);
    return () => window.clearTimeout(t);
  }, [search]);

  const path = `/tasks${qs({ status, priority: priority === 'urgent' ? undefined : priority, department, assignee, q: debounced })}`;
  const { data, error, loading, reload } = useApi<TaskDto[]>(path, 60_000);
  const { data: departments } = useApi<string[]>('/departments');
  const rows = useMemo(
    () => (data && priority === 'urgent' ? data.filter((t) => t.priority === 'high' || t.priority === 'critical') : data),
    [data, priority],
  );

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(window.location.search);
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete('open');
    navigate(`/tasks?${next.toString()}`);
  };

  return (
    <>
      <PageHead
        title="Tasks"
        sub={me.can.manageTasks ? 'Every task across the campus. Open one to edit, reassign, remind or cancel it.' : 'Every task across the campus, with its full history.'}
        actions={<NewTaskButton onCreated={(id) => { void reload(); setOpenTask(id); }} />}
      />
      <div className="toolbar">
        <div className="tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.key} className={`tab ${status === t.key ? 'active' : ''}`} onClick={() => setParam('status', t.key)}>
              {t.label}
            </button>
          ))}
        </div>
        <input className="input" placeholder="Search title, person or #id" value={search} onChange={(e) => setSearch(e.target.value)} style={{ minWidth: 220 }} />
        <select className="select" value={department} onChange={(e) => setParam('department', e.target.value)} aria-label="Department">
          <option value="">All departments</option>
          {(departments ?? []).map((d) => (
            <option key={d} value={d}>{d}</option>
          ))}
        </select>
        {assignee ? (
          <button className="btn small" onClick={() => setParam('assignee', '')}>
            Person {assignee} ✕
          </button>
        ) : null}
        <select className="select" value={priority} onChange={(e) => setParam('priority', e.target.value)} aria-label="Priority">
          <option value="">Any priority</option>
          <option value="urgent">High + critical</option>
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>
      </div>
      <div className="card">
        <Loadable data={rows} error={error} loading={loading}>
          {(tasks) => <TaskTable tasks={tasks} onOpen={setOpenTask} emptyTitle="No tasks match these filters" />}
        </Loadable>
      </div>
      {openTask !== null ? <TaskDrawer me={me} taskId={openTask} onClose={() => setOpenTask(null)} onChanged={reload} /> : null}
    </>
  );
}
