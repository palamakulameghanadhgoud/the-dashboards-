import { useState } from 'react';
import type { IntakeDto, MeDto, OverviewDto } from '../../../src/dashboard/contract';
import { Calendar } from '../components/Calendar';
import { NewTaskDrawer } from '../components/NewTask';
import { Deadlines } from '../components/Deadlines';
import { DeptChart } from '../components/DeptChart';
import { ExtensionRequests } from '../components/Extensions';
import { TaskDrawer } from '../components/TaskDrawer';
import { TaskTable } from '../components/TaskTable';
import { Chip, Empty, Loadable } from '../components/ui';
import { relative } from '../format';
import { useApi } from '../hooks';
import { Link } from '../router';

interface Quick {
  to: string;
  label: string;
  icon: string;
  count?: number;
  onClick?: () => void;
}

function QuickActions({ items }: { items: Quick[] }) {
  return (
    <div>
      <div className="section-title">
        <h2>Quick Actions</h2>
      </div>
      <div className="quick-grid">
        {items.map((q) =>
          q.onClick ? (
            <button key={q.label} type="button" className="quick" onClick={q.onClick} style={{ cursor: 'pointer', font: 'inherit' }}>
              <span className="icon-circle" aria-hidden>{q.icon}</span>
              {q.label}
            </button>
          ) : (
            <Link key={q.label} to={q.to} className="quick">
              {q.count ? <span className="count">{q.count}</span> : null}
              <span className="icon-circle" aria-hidden>{q.icon}</span>
              {q.label}
            </Link>
          ),
        )}
      </div>
    </div>
  );
}

interface Stat {
  to: string;
  icon: string;
  value: number;
  label: string;
  hint: string;
  tone?: 'red' | 'amber' | 'green';
}

function Stats({ title, items }: { title: string; items: Stat[] }) {
  return (
    <div>
      <div className="section-title">
        <h2>{title}</h2>
      </div>
      <div className="stat-grid">
        {items.map((s) => (
          <Link key={s.label} to={s.to} className={`card stat ${s.tone ? `tone-${s.tone}` : ''}`}>
            <span className="icon-circle" aria-hidden>{s.icon}</span>
            <div>
              <div className="stat-value">{s.value}</div>
              <div className="stat-label">{s.label}</div>
              <div className="stat-hint">{s.hint}</div>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

function InboxPreview() {
  const { data, error, loading } = useApi<IntakeDto[]>('/intake?filter=needs_review', 30_000);
  return (
    <div className="card card-pad">
      <div className="card-head">
        <div>
          <div className="card-title">Incoming from the Principal</div>
          <div className="card-sub">Voice notes and messages waiting for your verification</div>
        </div>
        <Link to="/inbox">Open review inbox →</Link>
      </div>
      <Loadable data={data} error={error} loading={loading}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty title="All caught up" icon="📭">New voice notes from the Principal will appear here.</Empty>
          ) : (
            rows.slice(0, 5).map((i) => {
              const pending = i.proposals.filter((p) => p.status === 'pending');
              return (
                <Link key={i.id} to={`/inbox#intake-${i.id}`} className="date-row" >
                  <span className="icon-circle" aria-hidden>{i.source === 'telegram_voice' ? '🎙️' : i.source === 'dashboard' ? '🖥️' : '💬'}</span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="date-title" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {i.summary ?? i.transcript ?? i.rawText ?? (i.status === 'failed' ? 'Could not be processed' : 'Processing…')}
                    </div>
                    <div className="date-sub">
                      {i.from.name} · {relative(i.createdAt)}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    {i.status === 'failed' ? <Chip tone="red">Failed</Chip> : null}
                    {i.status === 'received' || i.status === 'processing' ? <Chip tone="teal">Processing</Chip> : null}
                    {pending.length ? <Chip tone="blue">{pending.length} to verify</Chip> : null}
                  </div>
                </Link>
              );
            })
          )
        }
      </Loadable>
    </div>
  );
}

export function DashboardPage({ me }: { me: MeDto }) {
  const { data, error, loading, reload } = useApi<OverviewDto>('/overview', 60_000);
  const [openTask, setOpenTask] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const principal = me.role === 'principal';

  return (
    <>
      <Loadable data={data} error={error} loading={loading}>
        {(o) => {
          const s = o.summary;
          const quick: Quick[] = principal
            ? [
                { to: '/tasks', label: 'Assign Task', icon: '📝', onClick: () => setCreating(true) },
                { to: '/tasks', label: 'All Tasks', icon: '📋' },
                { to: '/tasks?status=overdue', label: 'Overdue', icon: '⏰', count: s.overdue },
                { to: '/meetings', label: 'Meetings', icon: '🗓️', count: s.momAwaitingApproval },
                { to: '/reports', label: 'Reports', icon: '📊' },
                { to: '/updates', label: 'PA Updates', icon: '📣' },
              ]
            : [
                { to: '/tasks', label: 'Assign Task', icon: '📝', onClick: () => setCreating(true) },
                { to: '/inbox', label: 'Review Inbox', icon: '📥', count: s.awaitingReview },
                { to: '/follow-ups', label: 'Follow-ups', icon: '⏰', count: s.overdue },
                { to: '/meetings', label: 'Meetings', icon: '🗓️', count: s.momDrafts },
                { to: '/tasks', label: 'All Tasks', icon: '📋' },
                { to: '/updates', label: 'Post Update', icon: '📣' },
              ];
          const stats: Stat[] = principal
            ? [
                { to: '/tasks', icon: '📌', value: s.open, label: 'Open tasks', hint: `${s.inProgress} acknowledged / in progress` },
                { to: '/tasks?status=overdue', icon: '⏰', value: s.overdue, label: 'Overdue', hint: 'past their deadline', tone: s.overdue ? 'red' : undefined },
                { to: '/tasks?status=done', icon: '✅', value: s.completedThisWeek, label: 'Done this week', hint: `${s.completedTotal} completed in total`, tone: 'green' },
                { to: '/tasks?status=open&priority=urgent', icon: '🔥', value: s.highPriorityOpen, label: 'High priority', hint: 'high or critical, still open', tone: s.highPriorityOpen ? 'amber' : undefined },
              ]
            : [
                { to: '/inbox', icon: '📥', value: s.awaitingReview, label: 'To verify', hint: `${s.intakeProcessing} message(s) processing`, tone: s.awaitingReview ? 'amber' : undefined },
                { to: '/tasks?status=blocked', icon: '🆘', value: s.blocked, label: 'Asked for help', hint: s.pendingExtensions ? `${s.pendingExtensions} want more time` : 'Tapped “Need help”', tone: s.blocked ? 'amber' : undefined },
                { to: '/follow-ups', icon: '⏰', value: s.overdue, label: 'Overdue tasks', hint: `${s.blocked} need help`, tone: s.overdue ? 'red' : undefined },
                { to: '/follow-ups', icon: '📅', value: s.dueToday, label: 'Due today', hint: `${s.open} open in total` },
              ];
          const note =
            s.overdue > 0
              ? `${s.overdue} task${s.overdue === 1 ? '' : 's'} overdue`
              : principal
                ? `${s.open} open task${s.open === 1 ? '' : 's'}`
                : `${s.awaitingReview} item${s.awaitingReview === 1 ? '' : 's'} to verify`;

          return (
            <div className="grid-main">
              <div className="stack">
                <div className="banner">
                  <h1>Welcome back, {me.name}!</h1>
                  <div className="banner-meta">
                    {me.designation ?? (principal ? 'Principal' : 'Personal Assistant')} | ID {me.empId}
                  </div>
                </div>
                <QuickActions items={quick} />
                <Stats title="At a glance" items={stats} />
                {me.can.decideExtensions && s.pendingExtensions > 0 ? <ExtensionRequests onOpenTask={setOpenTask} hideWhenEmpty /> : null}
                {principal ? <DeptChart departments={o.departments} /> : <InboxPreview />}
                <div className="card card-pad">
                  <div className="card-head">
                    <div>
                      <div className="card-title">{principal ? 'Escalations & high priority' : 'Needs attention'}</div>
                      <div className="card-sub">Overdue, “need help” and high-priority tasks that are still open</div>
                    </div>
                    <Link to="/tasks?status=overdue">View overdue →</Link>
                  </div>
                  <TaskTable tasks={o.attention} onOpen={setOpenTask} compact emptyTitle="Nothing needs attention right now" />
                </div>
                {principal ? null : <DeptChart departments={o.departments} />}
              </div>
              <div className="stack">
                <Deadlines tasks={o.upcoming} onOpen={setOpenTask} />
                <Calendar note={`TODAY: ${note}`} />
                <div className="card card-pad">
                  <div className="card-head">
                    <div className="card-title">{principal ? 'Updates from the PA' : 'Recent updates'}</div>
                    <Link to="/updates">All →</Link>
                  </div>
                  {o.updates.length === 0 ? (
                    <Empty icon="📣" title="No updates yet" />
                  ) : (
                    o.updates.slice(0, 4).map((u) => (
                      <div className="feed-item" key={u.id}>
                        <div style={{ flex: 1 }}>
                          <div className="row" style={{ gap: 6 }}>
                            <b>{u.author.name}</b>
                            {u.important ? <Chip tone="red">Important</Chip> : null}
                            <span className="muted small">{relative(u.createdAt)}</span>
                          </div>
                          <div className="feed-body">{u.body}</div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
                <div className="card card-pad">
                  <div className="card-title" style={{ marginBottom: 6 }}>Recent activity</div>
                  {o.activity.slice(0, 8).map((a) => (
                    <div className="feed-item" key={a.id}>
                      <div style={{ flex: 1 }}>
                        <div className="small">{a.summary}</div>
                        <div className="muted small">
                          {a.actor?.name ?? 'System'} · {relative(a.at)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          );
        }}
      </Loadable>
      {creating ? (
        <NewTaskDrawer onClose={() => setCreating(false)} onCreated={(id) => { void reload(); setOpenTask(id); }} />
      ) : null}
      {openTask !== null ? (
        <TaskDrawer me={me} taskId={openTask} onClose={() => setOpenTask(null)} onChanged={reload} />
      ) : null}
    </>
  );
}
