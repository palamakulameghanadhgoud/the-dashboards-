import type { TaskDto } from '../../../src/dashboard/contract';
import { badgeParts, dueIn } from '../format';
import { Empty } from './ui';

const TONES = ['red', 'teal', 'blue', 'amber'];

export function Deadlines({ tasks, onOpen }: { tasks: TaskDto[]; onOpen: (id: number) => void }) {
  return (
    <div className="card card-pad">
      <div className="card-title" style={{ fontSize: 17, marginBottom: 6 }}>Upcoming deadlines</div>
      {tasks.length === 0 ? (
        <Empty icon="📅" title="Nothing due soon" />
      ) : (
        tasks.map((t, i) => {
          const b = badgeParts(t.dueAt!);
          const tone = t.priority === 'critical' || t.priority === 'high' ? 'red' : TONES[(i % 3) + 1]!;
          return (
            <a
              key={t.id}
              className="date-row"
              href={`/tasks?open=${t.id}`}
              onClick={(e) => {
                e.preventDefault();
                onOpen(t.id);
              }}
            >
              <div className={`date-badge ${tone}`}>
                <b>{b.day}</b>
                <small>{b.month}</small>
              </div>
              <div style={{ minWidth: 0 }}>
                <div className="date-title" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {t.title}
                </div>
                <div className="date-sub">
                  {t.assignee.name} | {t.assignee.department ?? '—'} · {dueIn(t.dueAt)}
                </div>
              </div>
            </a>
          );
        })
      )}
    </div>
  );
}
