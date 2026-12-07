import { useEffect, useState, type ReactNode } from 'react';
import { AskAi } from './AskAi';
import type { MeDto, OverviewDto, SummaryDto } from '../../../src/dashboard/contract';
import { ROLE_LABEL } from '../format';
import { useApi } from '../hooks';
import { Link, useLocation } from '../router';
import { Avatar } from './ui';

interface NavItem {
  to: string;
  label: string;
  icon: string;
  badge?: (s: SummaryDto) => { n: number; tone?: 'amber' } | null;
  show?: (me: MeDto) => boolean;
}

interface NavSection {
  title: string;
  items: NavItem[];
}

const isPa = (me: MeDto) => me.can.reviewIntake;
const isPrincipal = (me: MeDto) => me.role === 'principal';

export const NAV: NavSection[] = [
  { title: 'Overview', items: [{ to: '/', label: 'Dashboard', icon: '🏠' }] },
  {
    title: "Principal's messages",
    items: [
      {
        to: '/inbox',
        label: 'Review inbox',
        icon: '📥',
        show: isPa,
        badge: (s) => (s.awaitingReview + s.intakeFailed > 0 ? { n: s.awaitingReview + s.intakeFailed } : null),
      },
    ],
  },
  {
    title: 'Tasks',
    items: [
      { to: '/tasks', label: 'All tasks', icon: '📋' },
      { to: '/follow-ups', label: 'Follow-ups', icon: '⏰', show: isPa, badge: (s) => (s.overdue > 0 ? { n: s.overdue } : null) },
      {
        to: '/tasks?status=overdue',
        label: 'Overdue',
        icon: '⏰',
        show: isPrincipal,
        badge: (s) => (s.overdue > 0 ? { n: s.overdue } : null),
      },
      {
        to: '/tasks?status=blocked',
        label: 'Escalations',
        icon: '🆘',
        show: isPrincipal,
        badge: (s) => (s.blocked > 0 ? { n: s.blocked, tone: 'amber' } : null),
      },
      { to: '/tasks?status=done', label: 'Completed', icon: '✅', show: isPrincipal },
    ],
  },
  {
    title: 'Meetings',
    items: [
      {
        to: '/meetings',
        label: 'Meetings & minutes',
        icon: '🗓️',
        badge: (s) => {
          const n = s.momDrafts + s.momAwaitingApproval;
          return n > 0 ? { n, tone: 'amber' } : null;
        },
      },
    ],
  },
  {
    title: 'Insights',
    items: [
      { to: '/departments', label: 'Departments', icon: '🏛️' },
      { to: '/reports', label: 'Reports', icon: '📊', show: (me) => me.can.viewReports },
    ],
  },
  {
    title: 'Office',
    items: [
      { to: '/contacts', label: 'Call & message', icon: '📞', show: (me) => me.can.contactStaff },
      { to: '/updates', label: 'Updates', icon: '📣' },
      { to: '/directory', label: 'Staff directory', icon: '👥' },
    ],
  },
];

function isActive(item: NavItem, path: string, query: URLSearchParams): boolean {
  const [p, q] = item.to.split('?');
  if (p !== path) return false;
  const want = new URLSearchParams(q ?? '');
  if (p === '/tasks' || p === '/inbox') {
    const key = p === '/tasks' ? 'status' : 'tab';
    return (want.get(key) ?? '') === (query.get(key) ?? '');
  }
  return true;
}

export function Layout({ me, onLogout, children }: { me: MeDto; onLogout: () => void; children: ReactNode }) {
  const { path, query } = useLocation();
  const [open, setOpen] = useState(false);
  const { data } = useApi<OverviewDto>('/overview', 60_000);
  const summary = data?.summary;
  const [ai, setAi] = useState(false);

  useEffect(() => {
    if (!me.can.useAgent) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setAi(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [me.can.useAgent]);

  return (
    <div className="app">
      <nav className={`sidebar ${open ? 'open' : ''}`} aria-label="Main">
        <div className="brand-logo">
          <img src="/klh-logo.png" alt="KLH Deemed to be University, Aziznagar Campus" />
          <div className="brand-sub">Principal’s Office · Campus Assistant</div>
        </div>
        {NAV.map((section) => {
          const items = section.items.filter((i) => !i.show || i.show(me));
          if (items.length === 0) return null;
          return (
            <div key={section.title}>
              <div className="nav-section">{section.title}</div>
              {items.map((item) => {
                const badge = summary && item.badge ? item.badge(summary) : null;
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    className={`nav-item ${isActive(item, path, query) ? 'active' : ''}`}
                    onClick={() => setOpen(false)}
                  >
                    <span className="nav-icon" aria-hidden>{item.icon}</span>
                    {item.label}
                    {badge ? <span className={`nav-badge ${badge.tone ?? ''}`}>{badge.n}</span> : null}
                  </Link>
                );
              })}
            </div>
          );
        })}
        <div className="sidebar-foot">
          <Avatar name={me.name} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="foot-name">{me.name}</div>
            <div className="foot-role">
              {ROLE_LABEL[me.role]} · {me.empId}
            </div>
          </div>
          <button className="link-btn small" onClick={onLogout}>Sign out</button>
        </div>
      </nav>
      <main className="main">
        <div className="topbar">
          <button className="btn small hamburger" onClick={() => setOpen((o) => !o)} aria-label="Menu">☰</button>
          <img className="topbar-logo" src="/klh-logo.png" alt="KLH" style={{ height: 34 }} />
          <span className="spacer" />
          {me.can.useAgent ? (
            <button className="btn ai-btn" onClick={() => setAi(true)} title="Ctrl + K">
              ✨ Ask AI <span className="small" style={{ opacity: 0.8 }}>Ctrl K</span>
            </button>
          ) : null}
        </div>
        {children}
        {ai ? <AskAi onClose={() => setAi(false)} /> : null}
      </main>
    </div>
  );
}
