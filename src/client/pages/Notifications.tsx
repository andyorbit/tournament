import { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { api, put, useApi } from '../lib/api';
import { useApp } from '../lib/app';
import { Empty, ErrorState, Loading, SectionTitle, When } from '../components/ui';

interface Prefs {
  preferences: { channels: Record<string, boolean>; categories: Record<string, boolean>; quietStart: string | null; quietEnd: string | null; mutedUntil: string | null; communityActivity: boolean; digest: string };
  adminDefaults: { name: string; trigger: string; offset_minutes: number; channels: string[]; enabled: number }[];
  availability: { email: boolean; emailVerified: boolean; discordLinked: boolean; push: boolean };
  triggers: string[];
}

const CATS: [string, string][] = [
  ['match_scheduled', 'A match is scheduled'],
  ['match_upcoming', 'Upcoming match reminders'],
  ['match_rescheduled', 'Rescheduled matches'],
  ['match_cancelled', 'Cancelled matches'],
  ['opponent_ready', 'Opponent is ready'],
  ['match_completed', 'Results of my matches'],
  ['playoffs_generated', 'Playoffs announced'],
  ['champion_crowned', 'Champion crowned'],
  ['rules_changed', 'Rule changes'],
];

export default function Notifications() {
  const { me, toast } = useApp();
  const inbox = useApi<{ items: { id: string; title: string; body: string | null; url: string | null; read_at: string | null; created_at: string }[] }>(me?.user ? '/api/inbox' : null);
  const prefs = useApi<Prefs>(me?.user ? '/api/me/notification-preferences' : null);
  const [p, setP] = useState<Prefs['preferences'] | null>(null);
  const [test, setTest] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    if (prefs.data) setP(prefs.data.preferences);
  }, [prefs.data]);
  if (!me?.user) return <Navigate to="/login?next=/notifications" replace />;
  const save = async (patch: Partial<Prefs['preferences']>) => {
    const next = { ...p!, ...patch };
    setP(next);
    await put('/api/me/notification-preferences', { channels: next.channels, categories: next.categories, quietStart: next.quietStart || null, quietEnd: next.quietEnd || null, mutedUntil: next.mutedUntil, communityActivity: next.communityActivity });
    toast('Preferences saved');
  };
  return (
    <div className="shell page stack">
      <h1>Notifications</h1>
      <div className="grid grid-main">
        <section className="plate">
          <SectionTitle
            right={
              <button className="btn sm" onClick={async () => { await api('/api/inbox/read', { body: {} }); inbox.reload(); }}>
                Mark all read
              </button>
            }
          >
            Inbox
          </SectionTitle>
          {inbox.loading ? (
            <Loading />
          ) : inbox.error ? (
            <ErrorState error={inbox.error} />
          ) : !inbox.data!.items.length ? (
            <Empty title="All quiet" icon="bell" />
          ) : (
            <div className="feed">
              {inbox.data!.items.map((n) => (
                <article key={n.id} className={`feed-item ${n.read_at ? '' : 'big'}`} style={{ gridTemplateColumns: '1fr' }}>
                  <div>
                    <div className="row between">
                      <strong>{n.url ? <Link to={n.url} onClick={() => api('/api/inbox/read', { body: { ids: [n.id] } })}>{n.title}</Link> : n.title}</strong>
                      {!n.read_at && <span className="badge gold">New</span>}
                    </div>
                    {n.body && <div className="small">{n.body}</div>}
                    <div className="when">
                      <When iso={n.created_at} />
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
        <aside className="stack" id="preferences">
          {!p || !prefs.data ? (
            <Loading />
          ) : (
            <>
              <section className="plate">
                <SectionTitle as="h3">Channels</SectionTitle>
                {(
                  [
                    ['inbox', 'Website inbox', true, ''],
                    ['email', 'Email', prefs.data.availability.email && prefs.data.availability.emailVerified, !prefs.data.availability.email ? 'Email sending is not configured on this site.' : !prefs.data.availability.emailVerified ? 'Verify your email in your profile first.' : ''],
                    ['discord', 'Discord mentions', prefs.data.availability.discordLinked, prefs.data.availability.discordLinked ? '' : 'Link Discord in your profile to be mentioned.'],
                    ['push', 'Browser / phone push', prefs.data.availability.push, 'Web Push is not available on this site yet.'],
                  ] as const
                ).map(([k, l, avail, why]) => (
                  <div key={k} style={{ marginBottom: 8 }}>
                    <label className="check">
                      <input type="checkbox" checked={p.channels[k] !== false} disabled={!avail} onChange={(e) => save({ channels: { ...p.channels, [k]: e.target.checked } })} />
                      {l}
                    </label>
                    {why && <div className="tiny muted" style={{ marginLeft: 26 }}>{why}</div>}
                  </div>
                ))}
                <button className="btn sm" onClick={async () => setTest((await api<{ results: Record<string, string> }>('/api/me/test-notification', { body: {} })).results)}>
                  Send me a test
                </button>
                {test && (
                  <ul className="small">
                    {Object.entries(test).map(([k, v]) => (
                      <li key={k}>
                        <strong>{k}:</strong> {v}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section className="plate">
                <SectionTitle as="h3">What to tell me about</SectionTitle>
                {CATS.map(([k, l]) => (
                  <label key={k} className="check" style={{ marginBottom: 6 }}>
                    <input type="checkbox" checked={p.categories[k] !== false} onChange={(e) => save({ categories: { ...p.categories, [k]: e.target.checked } })} />
                    {l}
                  </label>
                ))}
                <label className="check" style={{ marginTop: 10 }}>
                  <input type="checkbox" checked={p.communityActivity} onChange={(e) => save({ communityActivity: e.target.checked })} />
                  Also tell me about tournament-wide events I'm not playing in
                </label>
                <p className="tiny muted">The inbox always records everything relevant to you; these switches control email, Discord and push.</p>
              </section>
              <section className="plate">
                <SectionTitle as="h3">Quiet hours & muting</SectionTitle>
                <div className="row">
                  <label>
                    From
                    <input type="time" value={p.quietStart ?? ''} onChange={(e) => setP({ ...p, quietStart: e.target.value })} />
                  </label>
                  <label>
                    To
                    <input type="time" value={p.quietEnd ?? ''} onChange={(e) => setP({ ...p, quietEnd: e.target.value })} />
                  </label>
                  <button className="btn sm" style={{ alignSelf: 'flex-end' }} onClick={() => save({})}>
                    Save
                  </button>
                </div>
                <div className="row" style={{ marginTop: 10 }}>
                  {p.mutedUntil && p.mutedUntil > new Date().toISOString() ? (
                    <button className="btn sm" onClick={() => save({ mutedUntil: null })}>
                      Unmute
                    </button>
                  ) : (
                    <>
                      <button className="btn sm" onClick={() => save({ mutedUntil: new Date(Date.now() + 8 * 3600e3).toISOString() })}>
                        Mute 8 h
                      </button>
                      <button className="btn sm" onClick={() => save({ mutedUntil: new Date(Date.now() + 7 * 86400e3).toISOString() })}>
                        Mute 1 week
                      </button>
                    </>
                  )}
                </div>
              </section>
              <section className="plate">
                <SectionTitle as="h3">Organiser defaults</SectionTitle>
                <p className="tiny muted">These reminders are set by the organisers. Your switches above decide which channels reach you; they never add extra copies.</p>
                <ul className="small">
                  {prefs.data.adminDefaults
                    .filter((r) => r.enabled)
                    .map((r) => (
                      <li key={r.name}>
                        {r.name} — {r.channels.join(', ')}
                      </li>
                    ))}
                </ul>
              </section>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
