import { useState } from 'react';
import type { MeDto, UpdateDto } from '../../../src/dashboard/contract';
import { api } from '../api';
import { Avatar, Chip, Empty, Loadable, PageHead } from '../components/ui';
import { fmtDateTime, relative } from '../format';
import { useApi } from '../hooks';
import { useToast } from '../toast';

export function UpdatesPage({ me }: { me: MeDto }) {
  const { data, error, loading, reload } = useApi<UpdateDto[]>('/updates', 60_000);
  const toast = useToast();
  const [body, setBody] = useState('');
  const [important, setImportant] = useState(false);
  const [busy, setBusy] = useState(false);

  return (
    <>
      <PageHead
        title={me.can.postUpdates ? 'Updates for the Principal' : 'Updates from the PA'}
        sub={me.can.postUpdates ? 'Post a short brief. Important updates are also sent to the Principal on Telegram.' : 'Briefs and important notes from the PA.'}
      />
      <div className="stack">
        {me.can.postUpdates ? (
          <div className="card card-pad">
            <textarea className="textarea" placeholder="e.g. NAAC criterion 3 data received from CSE; Mechanical asked for 2 more days." value={body} onChange={(e) => setBody(e.target.value)} />
            <div className="row" style={{ marginTop: 10 }}>
              <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                <input type="checkbox" checked={important} onChange={(e) => setImportant(e.target.checked)} /> Important — also notify the Principal on Telegram
              </label>
              <span className="spacer" />
              <button
                className="btn primary"
                disabled={busy || !body.trim()}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await api.post('/updates', { body, important });
                    setBody('');
                    setImportant(false);
                    toast('Update posted.', 'ok');
                    void reload();
                  } catch (err) {
                    toast(err instanceof Error ? err.message : 'Failed', 'error');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Post update
              </button>
            </div>
          </div>
        ) : null}
        <div className="card card-pad">
          <Loadable data={data} error={error} loading={loading}>
            {(rows) =>
              rows.length === 0 ? (
                <Empty icon="📣" title="No updates yet" />
              ) : (
                rows.map((u) => (
                  <div className="feed-item" key={u.id}>
                    <Avatar name={u.author.name} />
                    <div style={{ flex: 1 }}>
                      <div className="row" style={{ gap: 8 }}>
                        <b>{u.author.name}</b>
                        {u.important ? <Chip tone="red">Important</Chip> : null}
                        <span className="muted small" title={fmtDateTime(u.createdAt)}>{relative(u.createdAt)}</span>
                      </div>
                      <div className="feed-body">{u.body}</div>
                    </div>
                  </div>
                ))
              )
            }
          </Loadable>
        </div>
      </div>
    </>
  );
}
