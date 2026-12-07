import type { ReactNode } from 'react';
import type { PersonDto, PriorityDto, TaskStatusDto } from '../../../src/dashboard/contract';
import { initials, personLine, PRIORITY_TONE, ROLE_LABEL, STATUS_LABEL, STATUS_TONE } from '../format';

export const Spinner = () => <div className="spinner" aria-label="Loading" />;

export function Empty({ icon = '🎉', title, children }: { icon?: string; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="big">{icon}</div>
      <div style={{ fontWeight: 700, color: 'var(--text)' }}>{title}</div>
      {children ? <div style={{ marginTop: 4 }}>{children}</div> : null}
    </div>
  );
}

export const ErrorBox = ({ message }: { message: string }) => <div className="error-box">⚠️ {message}</div>;

export function Loadable<T>({
  data,
  error,
  loading,
  children,
}: {
  data: T | null;
  error: string | null;
  loading: boolean;
  children: (data: T) => ReactNode;
}) {
  if (data !== null) return <>{children(data)}</>;
  if (error) return <ErrorBox message={error} />;
  if (loading) return <Spinner />;
  return null;
}

export const Chip = ({ tone, children }: { tone: string; children: ReactNode }) => (
  <span className={`chip ${tone}`}>{children}</span>
);

export const StatusChip = ({ status }: { status: TaskStatusDto }) => (
  <Chip tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Chip>
);

export const PriorityChip = ({ priority }: { priority: PriorityDto }) => (
  <Chip tone={PRIORITY_TONE[priority]}>{priority[0]!.toUpperCase() + priority.slice(1)}</Chip>
);

export function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  return (
    <div className="avatar" style={{ width: size, height: size, fontSize: size * 0.38 }}>
      {initials(name)}
    </div>
  );
}

export function PersonCell({ person, showId = true }: { person: PersonDto; showId?: boolean }) {
  return (
    <div>
      <div className="cell-title">
        {person.name}
        {showId ? <span className="muted" style={{ fontWeight: 500 }}> · {person.empId}</span> : null}
      </div>
      <div className="cell-sub">{personLine(person)}</div>
    </div>
  );
}

export const RoleChip = ({ role }: { role: PersonDto['role'] }) => (
  <Chip tone={role === 'principal' ? 'violet' : role === 'pa' ? 'teal' : 'grey'}>{ROLE_LABEL[role]}</Chip>
);

export function PageHead({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1 className="page-title">{title}</h1>
        {sub ? <div className="page-sub">{sub}</div> : null}
      </div>
      {actions ? <div className="row">{actions}</div> : null}
    </div>
  );
}
