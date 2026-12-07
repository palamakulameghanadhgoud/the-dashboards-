import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { MeDto } from '../../src/dashboard/contract';
import { api, ApiError, setUnauthorizedHandler } from './api';
import { Layout } from './components/Layout';
import { Spinner } from './components/ui';
import { ContactsPage } from './pages/Contacts';
import { DashboardPage } from './pages/Dashboard';
import { DepartmentsPage } from './pages/Departments';
import { DirectoryPage } from './pages/Directory';
import { FollowUpsPage } from './pages/FollowUps';
import { InboxPage } from './pages/Inbox';
import { LoginPage } from './pages/Login';
import { MeetingDetailPage } from './pages/MeetingDetail';
import { MeetingsPage } from './pages/Meetings';
import { ReportsPage } from './pages/Reports';
import { TasksPage } from './pages/Tasks';
import { UpdatesPage } from './pages/Updates';
import { navigate, useLocation } from './router';
import { ToastProvider } from './toast';
import './styles.css';

function NotAllowed() {
  return <div className="card card-pad">This page is not part of your role’s dashboard.</div>;
}

function App() {
  const [me, setMe] = useState<MeDto | null | undefined>(undefined);
  const { path } = useLocation();

  const loadMe = useCallback(async () => {
    try {
      setMe(await api.get<MeDto>('/me'));
    } catch (err) {
      setMe(err instanceof ApiError && err.status === 401 ? null : null);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => setMe(null));
    if (window.location.pathname !== '/login') void loadMe();
    else setMe(null);
  }, [loadMe]);

  const logout = async () => {
    await api.post('/auth/logout').catch(() => undefined);
    setMe(null);
    navigate('/login');
  };

  if (path === '/login' || me === null) {
    return (
      <LoginPage
        onSignedIn={(m) => {
          setMe(m);
          navigate('/');
        }}
      />
    );
  }
  if (me === undefined) return <Spinner />;

  let page;
  const meetingMatch = /^\/meetings\/(\d+)$/.exec(path);
  if (meetingMatch) {
    page = <MeetingDetailPage key={meetingMatch[1]} me={me} id={Number(meetingMatch[1])} />;
  } else switch (path) {
    case '/':
      page = <DashboardPage me={me} />;
      break;
    case '/inbox':
      page = me.can.reviewIntake ? <InboxPage me={me} /> : <NotAllowed />;
      break;
    case '/tasks':
      page = <TasksPage me={me} />;
      break;
    case '/follow-ups':
      page = me.can.manageTasks ? <FollowUpsPage me={me} /> : <NotAllowed />;
      break;
    case '/departments':
      page = <DepartmentsPage me={me} />;
      break;
    case '/reports':
      page = me.can.viewReports ? <ReportsPage me={me} /> : <NotAllowed />;
      break;
    case '/updates':
      page = <UpdatesPage me={me} />;
      break;
    case '/meetings':
      page = <MeetingsPage me={me} />;
      break;
    case '/contacts':
      page = me.can.contactStaff ? <ContactsPage /> : <NotAllowed />;
      break;
    case '/directory':
      page = <DirectoryPage me={me} />;
      break;
    default:
      page = <div className="card card-pad">Page not found.</div>;
  }

  return (
    <Layout me={me} onLogout={logout}>
      {page}
    </Layout>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </StrictMode>,
);
