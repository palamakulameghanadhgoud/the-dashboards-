import { useEffect, useState } from 'react';
import type { InviteResultDto, MeDto, StaffDto } from '../../../src/dashboard/contract';
import { api } from '../api';
import { useToast } from '../toast';
import { Chip } from './ui';

export function StaffDrawer({
  me,
  person,
  departments,
  onClose,
  onSaved,
}: {
  me: MeDto;
  person: StaffDto | null;
  departments: string[];
  onClose: () => void;
  onSaved: (p: StaffDto) => void;
}) {
  const toast = useToast();
  const isNew = person === null;
  const [empId, setEmpId] = useState(person?.empId ?? '');
  const [name, setName] = useState(person?.name ?? '');
  const [department, setDepartment] = useState(person?.department ?? '');
  const [designation, setDesignation] = useState(person?.designation ?? '');
  const [phone, setPhone] = useState(person?.phone ?? '');
  const [email, setEmail] = useState(person?.email ?? '');
  const [salutation, setSalutation] = useState(person?.salutation ?? '');
  const [role, setRole] = useState<'employee' | 'pa'>(person?.role === 'pa' ? 'pa' : 'employee');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const phoneDigits = phone.replace(/\D/g, '');
  const phoneOk = phoneDigits.length >= 10;
  const canSetRole = me.role === 'principal' && person?.role !== 'principal';

  const run = async (fn: () => Promise<StaffDto>, ok: string) => {
    setBusy(true);
    try {
      const saved = await fn();
      toast(ok, 'ok');
      onSaved(saved);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    const body = {
      name,
      department: department.trim() || null,
      designation: designation.trim() || null,
      phone,
      email: email.trim() || null,
      salutation: salutation || null,
      ...(canSetRole || isNew ? { role } : {}),
    };
    return isNew
      ? run(() => api.post<StaffDto>('/staff', { ...body, empId, role }), `${name} (${empId}) added. Use “Send bot invite” so they get the Telegram link by email.`)
      : run(() => api.patch<StaffDto>(`/staff/${encodeURIComponent(person.empId)}`, body), 'Saved.');
  };

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={isNew ? 'Add staff' : 'Edit staff'}>
        <div className="drawer-head">
          <div style={{ flex: 1 }}>
            <h2 style={{ fontSize: 19 }}>{isNew ? 'Add a staff member' : `Edit ${person.name}`}</h2>
            <div className="muted small">
              The college email is used for Google sign-in and for the code that links their Telegram. The mobile number is used for calls.
            </div>
          </div>
          <button className="btn small" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="drawer-body">
          <div className="row">
            <div className="field">
              <label htmlFor="st-id">Employee ID</label>
              <input id="st-id" className="input" value={empId} disabled={!isNew} onChange={(e) => setEmpId(e.target.value)} maxLength={32} placeholder="e.g. 2049" />
            </div>
            <div className="field">
              <label htmlFor="st-phone">Mobile number</label>
              <input id="st-phone" className="input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} placeholder="10-digit mobile" />
            </div>
          </div>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <div className="field" style={{ width: 96 }}>
              <label htmlFor="st-sal">Title</label>
              <select id="st-sal" className="select" value={salutation} onChange={(e) => setSalutation(e.target.value)}>
                <option value="">—</option>
                {['Dr.', 'Prof.', 'Mr.', 'Ms.', 'Mrs.'].map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label htmlFor="st-name">Full name</label>
              <input id="st-name" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="e.g. Ravi Kumar" />
            </div>
          </div>
          <div className="field">
            <label htmlFor="st-email">College email</label>
            <input id="st-email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} placeholder="name@klh.edu.in or name@kluniversity.in" />
          </div>
          <div className="row">
            <div className="field">
              <label htmlFor="st-dept">Department</label>
              <input id="st-dept" className="input" list="st-depts" value={department} onChange={(e) => setDepartment(e.target.value)} maxLength={100} />
              <datalist id="st-depts">
                {departments.map((d) => (
                  <option key={d} value={d} />
                ))}
              </datalist>
            </div>
            <div className="field">
              <label htmlFor="st-desig">Designation</label>
              <input id="st-desig" className="input" value={designation} onChange={(e) => setDesignation(e.target.value)} maxLength={100} placeholder="e.g. Professor" />
            </div>
          </div>
          {me.role === 'principal' && person?.role !== 'principal' ? (
            <div className="field">
              <label htmlFor="st-role">Role</label>
              <select id="st-role" className="select" value={role} onChange={(e) => setRole(e.target.value as 'employee' | 'pa')}>
                <option value="employee">Staff</option>
                <option value="pa">PA (can review and assign)</option>
              </select>
            </div>
          ) : null}
          {!isNew ? (
            <div className="field">
              <label>Telegram</label>
              <div className="row" style={{ alignItems: 'center' }}>
                {person.telegramLinked ? <Chip tone="green">Linked</Chip> : <Chip tone="grey">Not linked yet</Chip>}
                <span className="spacer" />
                {person.telegramLinked ? (
                  <button
                    className="btn small"
                    disabled={busy}
                    onClick={() =>
                      window.confirm(`Remove ${person.name}'s Telegram account? They will need to link again with their employee ID and an email code.`) &&
                      run(() => api.post<StaffDto>(`/staff/${encodeURIComponent(person.empId)}/unlink-telegram`), 'Telegram unlinked.')
                    }
                  >
                    Remove Telegram account
                  </button>
                ) : person.email ? (
                  <button
                    className="btn small"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        const r = await api.post<InviteResultDto>('/staff/invite', { empIds: [person.empId] });
                        toast(r.sent ? `Bot link emailed to ${person.email}.` : 'Could not send the invite.', r.sent ? 'ok' : 'error');
                      } catch (err) {
                        toast(err instanceof Error ? err.message : 'Failed', 'error');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    📧 Send bot invite
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          <div className="row">
            {!isNew && person.role !== 'principal' && person.empId !== me.empId ? (
              <button
                className={`btn small ${person.active ? 'danger' : ''}`}
                disabled={busy}
                onClick={() =>
                  (!person.active || window.confirm(`Deactivate ${person.name}? They will no longer appear for new tasks.`)) &&
                  run(
                    () => api.patch<StaffDto>(`/staff/${encodeURIComponent(person.empId)}`, { active: !person.active }),
                    person.active ? 'Deactivated.' : 'Re-activated.',
                  )
                }
              >
                {person.active ? 'Deactivate' : 'Re-activate'}
              </button>
            ) : null}
            <span className="spacer" />
            <button className="btn" onClick={onClose}>Cancel</button>
            <button className="btn primary" disabled={busy || !name.trim() || !phoneOk || (isNew && !empId.trim())} onClick={save}>
              {isNew ? 'Add staff member' : 'Save changes'}
            </button>
          </div>
          {phone && !phoneOk ? <div className="muted small">Enter a 10-digit mobile number.</div> : null}
        </div>
      </aside>
    </>
  );
}
