import { useMemo, useState } from 'react';
import type { MeDto, TaskDto } from '../../../src/dashboard/contract';
import { api } from '../api';
import { ExtensionRequests } from '../components/Extensions';
import { TaskDrawer } from '../components/TaskDrawer';
import { Empty, Loadable, PageHead, PersonCell, PriorityChip, StatusChip } from '../components/ui';
import { dueIn, fmtDateTime } from '../format';
import { useApi } from '../hooks';
import { useToast } from '../toast';

function Section({ title, sub, tasks, onOpen }: { title: string; sub: string; tasks: TaskDto[]; onOpen: (id: number) => void }) {
  const toast = useToast();
  const [sent, setSent] = useState<Set<number>>(new Set());
  const nudge = async (t: TaskDto) => {
    try {
      const r = await api.post<{ delivered: boolean; reason?: string }>(`/tasks/${t.id}/nudge`, { note: null });
      if (r.delivered) {
        setSent((s) => new Set(s).add(t.id));
        toast(`Reminder sent to ${t.assignee.name}.`, 'ok');
      } else {
        toast(
          r.reason === 'cooldown'
            ? 'Already reminded in the last 10 minutes.'
            : r.reason === 'not_linked'
              ? `${t.assignee.name} is not on Telegram yet.`
              : 'Could not deliver the reminder.',
          'error',
        );
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
  };
  return (
    <div className="card card-pad">
      <div className="card-head">
        <div>
          <div className="card-title">{title} <span className="muted">({tasks.length})</span></div>
          <div className="card-sub">{sub}</div>
        </div>
      </div>
      {tasks.length === 0 ? (
        <Empty title="Nothing here" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <tbody>
              {tasks.map((t) => (
                <tr key={t.id}>
                  <td className="muted">#{t.id}</td>
                  <td style={{ cursor: 'pointer' }} onClick={() => onOpen(t.id)}>
                    <div className="cell-title">{t.title}</div>
                    <div className={t.overdue ? 'overdue-text small' : 'cell-sub'}>
                      {fmtDateTime(t.dueAt)} · {dueIn(t.dueAt)}
                    </div>
                  </td>
                  <td><PersonCell person={t.assignee} /></td>
                  <td><PriorityChip priority={t.priority} /></td>
                  <td><StatusChip status={t.status} /></td>
                  <td className="num">
                    <button className="btn small" disabled={sent.has(t.id) || !t.assignee.telegramLinked} title={t.assignee.telegramLinked ? 'Send a Telegram reminder' : 'Not on Telegram'} onClick={() => nudge(t)}>
                      {sent.has(t.id) ? '✓ Sent' : '⏰ Remind'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function FollowUpsPage({ me }: { me: MeDto }) {
  const { data, error, loading, reload } = useApi<TaskDto[]>('/tasks?status=open', 60_000);
  const [openTask, setOpenTask] = useState<number | null>(null);
  const groups = useMemo(() => {
    if (!data) return null;
    const soon = Date.now() + 48 * 3_600_000;
    return {
      overdue: data.filter((t) => t.overdue),
      blocked: data.filter((t) => t.status === 'blocked' && !t.overdue),
      dueSoon: data.filter((t) => !t.overdue && t.status !== 'blocked' && t.dueAt && new Date(t.dueAt).getTime() <= soon),
      unacked: data.filter((t) => t.status === 'open' && !t.overdue && Date.now() - new Date(t.createdAt).getTime() > 24 * 3_600_000),
    };
  }, [data]);
  return (
    <>
      <PageHead title="Follow-ups" sub="Requests for more time, overdue work, people who asked for help, deadlines in the next 48 hours, and tasks nobody has acknowledged." />
      <Loadable data={groups} error={error} loading={loading}>
        {(g) => (
          <div className="stack">
            {me.can.decideExtensions ? <ExtensionRequests onOpenTask={setOpenTask} /> : null}
            <Section title="Overdue" sub="Past the deadline and not done" tasks={g.overdue} onOpen={setOpenTask} />
            <Section title="Asked for help" sub="The assignee tapped “Need help”" tasks={g.blocked} onOpen={setOpenTask} />
            <Section title="Due in the next 48 hours" sub="A gentle reminder now avoids an overdue later" tasks={g.dueSoon} onOpen={setOpenTask} />
            <Section title="Not acknowledged for 24h+" sub="Assigned more than a day ago, still not acknowledged" tasks={g.unacked} onOpen={setOpenTask} />
          </div>
        )}
      </Loadable>
      {openTask !== null ? <TaskDrawer me={me} taskId={openTask} onClose={() => setOpenTask(null)} onChanged={reload} /> : null}
    </>
  );
}
