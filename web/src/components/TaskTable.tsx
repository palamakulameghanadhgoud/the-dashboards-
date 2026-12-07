import type { TaskDto } from '../../../src/dashboard/contract';
import { dueIn, fmtDateTime } from '../format';
import { Empty, PersonCell, PriorityChip, StatusChip } from './ui';

export function TaskTable({
  tasks,
  onOpen,
  emptyTitle = 'No tasks here',
  compact = false,
}: {
  tasks: TaskDto[];
  onOpen: (id: number) => void;
  emptyTitle?: string;
  compact?: boolean;
}) {
  if (tasks.length === 0) return <Empty title={emptyTitle} />;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>#</th>
            <th>Task</th>
            <th>Assigned to</th>
            <th>Priority</th>
            <th>Due</th>
            <th>Status</th>
            {compact ? null : <th>Via</th>}
          </tr>
        </thead>
        <tbody>
          {tasks.map((t) => (
            <tr key={t.id} className="clickable" onClick={() => onOpen(t.id)}>
              <td className="muted">{t.id}</td>
              <td style={{ maxWidth: 340 }}>
                <div className="cell-title">{t.title}</div>
                {t.description && !compact ? (
                  <div className="cell-sub" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {t.description}
                  </div>
                ) : null}
              </td>
              <td>
                <PersonCell person={t.assignee} />
              </td>
              <td>
                <PriorityChip priority={t.priority} />
              </td>
              <td style={{ whiteSpace: 'nowrap' }}>
                <div>{fmtDateTime(t.dueAt)}</div>
                {t.status !== 'done' && t.status !== 'cancelled' && t.dueAt ? (
                  <div className={t.overdue ? 'overdue-text small' : 'cell-sub'}>{dueIn(t.dueAt)}</div>
                ) : null}
              </td>
              <td>
                <StatusChip status={t.status} />
              </td>
              {compact ? null : (
                <td className="cell-sub">{t.assignedVia === 'pa' ? 'via PA' : t.assignedVia === 'direct' ? 'Direct' : t.assignedVia}</td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
