import { useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { api, put, del, useApi } from '../../lib/api';
import { useApp } from '../../lib/app';
import { bytes, fmtDateTime } from '../../lib/format';
import { Confirm, ErrorState, Icon, Loading, SectionTitle, When } from '../../components/ui';
import { AdminTournaments, TournamentWizard, TournamentManage } from './AdminTournaments';
import { AdminGames, GameEditor } from './AdminGames';
import { Branding, MediaLibrary } from './AdminBranding';
import { inviteNeverExpires, inviteUsedUp } from '../../../shared/invites';
import { AdminNotifications } from './AdminNotifications';

export default function Admin() {
  const { isRole, me } = useApp();
  if (!me?.user) return <Navigate to="/login?next=/admin" replace />;
  if (!isRole('moderator')) return <div className="shell state"><h2>Not permitted</h2><p>Administration is for organisers.</p></div>;
  const links: [string, string, boolean][] = [
    ['/admin', 'Overview', true],
    ['/admin/tournaments', 'Tournaments', isRole('moderator')],
    ['/admin/games', 'Games', isRole('admin')],
    ['/admin/people', 'Players & access', isRole('admin')],
    ['/admin/media', 'Media library', isRole('admin')],
    ['/admin/branding', 'Branding', isRole('admin')],
    ['/admin/notifications', 'Notifications', isRole('admin')],
    ['/admin/settings', 'Settings & backups', isRole('owner')],
    ['/admin/audit', 'Audit history', isRole('admin')],
  ];
  return (
    <div className="shell admin-layout">
      <nav className="admin-nav" aria-label="Administration">
        {links
          .filter((l) => l[2])
          .map(([to, label]) => (
            <NavLink key={to} to={to} end={to === '/admin'}>
              {label}
            </NavLink>
          ))}
      </nav>
      <div style={{ minWidth: 0 }}>
        <Routes>
          <Route index element={<Overview />} />
          <Route path="tournaments" element={<AdminTournaments />} />
          <Route path="tournaments/new" element={<TournamentWizard />} />
          <Route path="tournaments/:id" element={<TournamentManage />} />
          <Route path="games" element={<AdminGames />} />
          <Route path="games/:id" element={<GameEditor />} />
          <Route path="people" element={<People />} />
          <Route path="media" element={<MediaLibrary />} />
          <Route path="branding" element={<Branding />} />
          <Route path="notifications" element={<AdminNotifications />} />
          <Route path="settings" element={<Settings />} />
          <Route path="audit" element={<Audit />} />
        </Routes>
      </div>
    </div>
  );
}

function Overview() {
  const q = useApi<{ counts: Record<string, number>; issues: { level: string; text: string; link: string }[]; integrations: Record<string, string>; lastEventProcessed: string | null }>('/api/admin/overview', { poll: 30000 });
  const { tournaments } = useApp();
  if (q.loading) return <Loading />;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={q.reload} />;
  const d = q.data;
  const blockers = d.issues.filter((i) => i.level === 'blocker');
  const warnings = d.issues.filter((i) => i.level === 'warning');
  return (
    <div className="stack">
      <div className="row between">
        <h1 style={{ margin: 0, fontSize: '2rem' }}>Command overview</h1>
        <Link className="btn primary" to="/admin/tournaments/new">
          New tournament
        </Link>
      </div>
      <div className="grid grid-3">
        {[
          ['Players', d.counts.players],
          ['Tournaments', d.counts.tournaments],
          ['Media files', `${d.counts.media} · ${bytes(d.counts.bytes)}`],
        ].map(([k, v]) => (
          <div key={k} className="plate kpi">
            <b>{v}</b>
            <span>{k}</span>
          </div>
        ))}
      </div>
      <section className="plate">
        <SectionTitle right={<span className={`badge ${blockers.length ? 'bad' : warnings.length ? 'warn' : 'ok'}`}>{blockers.length ? `${blockers.length} blocker(s)` : warnings.length ? `${warnings.length} warning(s)` : 'All clear'}</span>}>Needs attention</SectionTitle>
        {!d.issues.length && <p className="muted">Nothing needs you right now — go and play.</p>}
        <div className="stack-sm">
          {[...blockers, ...warnings].map((i, n) => (
            <div key={n} className={`issue ${i.level === 'blocker' ? 'blocker' : ''}`}>
              <span className={`badge ${i.level === 'blocker' ? 'bad' : 'warn'}`}>{i.level === 'blocker' ? 'Blocker' : 'Warning'}</span>
              <span className="grow">{i.text}</span>
              <Link to={i.link} className="btn sm">
                Resolve
              </Link>
            </div>
          ))}
        </div>
      </section>
      <div className="grid grid-2">
        <section className="plate">
          <SectionTitle as="h3">Integrations</SectionTitle>
          <table className="data">
            <tbody>
              {Object.entries(d.integrations).map(([k, v]) => (
                <tr key={k}>
                  <td className="ui small">{k.replace(/([A-Z])/g, ' $1')}</td>
                  <td>
                    <span className={`badge ${/^configured|present/.test(v) ? 'ok' : /not/.test(v) ? 'warn' : ''}`}>{v}</span>
                  </td>
                </tr>
              ))}
              <tr>
                <td className="ui small">Notification dispatcher</td>
                <td>
                  {d.lastEventProcessed ? (
                    <>
                      last ran <When iso={d.lastEventProcessed} />
                    </>
                  ) : (
                    'no events yet'
                  )}{' '}
                  · {d.counts.pending} pending · {d.counts.failed} failed
                </td>
              </tr>
            </tbody>
          </table>
          <p className="tiny muted">See README → “Configuring integrations” for exactly what each one needs.</p>
        </section>
        <section className="plate">
          <SectionTitle as="h3">Tournaments</SectionTitle>
          {tournaments.map((t) => (
            <div key={t.id} className="row between" style={{ padding: '0.3rem 0', borderBottom: '1px solid var(--line-soft)' }}>
              <Link to={`/admin/tournaments/${t.id}`}>{t.name}</Link>
              <span className="badge">{t.status.replace(/_/g, ' ')}</span>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}

interface UserRow {
  id: string;
  role: string;
  has_password: number;
  status: string;
  created_at: string;
  player_id: string;
  display_name: string;
  last_seen: string | null;
  providers: string | null;
}

function People() {
  const q = useApi<{ users: UserRow[]; unclaimed: { id: string; display_name: string }[] }>('/api/admin/users');
  const inv = useApi<{ invitations: { id: string; role: string; tournament: string | null; player: string | null; expires_at: string; uses: number; max_uses: number; revoked_at: string | null }[] }>('/api/admin/invitations');
  const { me, toast, tournaments } = useApp();
  const [newName, setNewName] = useState('');
  const [form, setForm] = useState({ role: 'player', tournamentId: '', playerId: '', days: 14, maxUses: 1 });
  const [link, setLink] = useState<string | null>(null);
  if (q.loading) return <Loading />;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={q.reload} />;
  return (
    <div className="stack">
      <h1 style={{ fontSize: '2rem' }}>Players & access</h1>
      <section className="plate">
        <SectionTitle as="h3">Invite someone</SectionTitle>
        <form
          className="grid grid-3"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const r = await api<{ url: string }>('/api/admin/invitations', { body: { role: form.role, tournamentId: form.tournamentId || null, playerId: form.playerId || null, days: form.days, maxUses: form.maxUses } });
              setLink(r.url);
              inv.reload();
            } catch (er) {
              toast((er as Error).message, 'error');
            }
          }}
        >
          <div className="field">
            <label htmlFor="ir">Role</label>
            <select id="ir" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="player">Player</option>
              <option value="spectator">Spectator</option>
              <option value="moderator">Moderator</option>
              {me?.user?.role === 'owner' && <option value="admin">Administrator</option>}
            </select>
          </div>
          <div className="field">
            <label htmlFor="it">Join tournament (optional)</label>
            <select id="it" value={form.tournamentId} onChange={(e) => setForm({ ...form, tournamentId: e.target.value })}>
              <option value="">None — just sign up to the site</option>
              {tournaments.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="ip">Claims player record (optional)</label>
            <select id="ip" value={form.playerId} onChange={(e) => setForm({ ...form, playerId: e.target.value })}>
              <option value="">— new player —</option>
              {q.data.unclaimed.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.display_name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="id">Expires after (days)</label>
            <input id="id" type="number" min={0} max={365} value={form.days} onChange={(e) => setForm({ ...form, days: +e.target.value })} />
            <div className="hint">{form.days === 0 ? 'Never expires' : '0 = never expires'}</div>
          </div>
          <div className="field">
            <label htmlFor="iu">Uses</label>
            <input id="iu" type="number" min={0} max={500} value={form.maxUses} onChange={(e) => setForm({ ...form, maxUses: +e.target.value })} />
            <div className="hint">{form.maxUses === 0 ? 'Unlimited uses' : '0 = unlimited'}</div>
          </div>
          <button className="btn primary">Create invitation link</button>
        </form>
        {link && (
          <div className="notice" style={{ marginTop: '0.75rem' }}>
            <div className="small">Copy this link now and send it privately — it won't be shown again:</div>
            <input type="text" readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Invitation link" />
            <button className="btn sm" style={{ marginTop: 6 }} onClick={() => { navigator.clipboard.writeText(link); toast('Copied'); }}>
              Copy
            </button>
          </div>
        )}
      </section>
      <section className="plate">
        <SectionTitle as="h3">Members</SectionTitle>
        {(() => {
          const none = q.data.users.filter((u) => u.status === 'active' && !u.providers?.includes('discord'));
          return none.length ? (
            <p className="small notice warn">
              No Discord linked: <strong>{none.map((u) => u.display_name).join(', ')}</strong>. Discord can't mention them, and they still sign in with a password. Ask them to sign in and press Link Discord.
            </p>
          ) : null;
        })()}
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Player</th>
                <th>Sign-in</th>
                <th>Role</th>
                <th>Last seen</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {q.data.users.map((u) => (
                <tr key={u.id}>
                  <td>
                    <Link to={`/players/${u.player_id}`}>{u.display_name}</Link>
                  </td>
                  <td className="small">{u.providers?.includes('discord') ? <span className="badge ok">Discord</span> : <span className="badge warn">Password only</span>}</td>
                  <td>
                    <select
                      value={u.role}
                      aria-label={`Role for ${u.display_name}`}
                      disabled={u.id === me?.user?.id && u.role === 'owner'}
                      onChange={async (e) => {
                        try {
                          await put(`/api/admin/users/${u.id}`, { role: e.target.value });
                          toast('Role updated');
                          q.reload();
                        } catch (er) {
                          toast((er as Error).message, 'error');
                        }
                      }}
                      style={{ width: 'auto' }}
                    >
                      {['spectator', 'player', 'moderator', 'admin', 'owner'].map((r) => (
                        <option key={r}>{r}</option>
                      ))}
                    </select>
                  </td>
                  <td className="small muted">{u.last_seen ? <When iso={u.last_seen} /> : 'never'}</td>
                  <td>
                    {u.id !== me?.user?.id && (
                      <button className="btn sm" onClick={async () => { await put(`/api/admin/users/${u.id}`, { status: u.status === 'active' ? 'suspended' : 'active' }); q.reload(); }}>
                        {u.status === 'active' ? 'Suspend' : 'Reinstate'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <div className="grid grid-2">
        <section className="plate">
          <SectionTitle as="h3">Players without accounts</SectionTitle>
          <p className="small muted">Create a player now (e.g. to seed a tournament), then send an invitation that lets them claim it.</p>
          <form
            className="row nowrap"
            onSubmit={async (e) => {
              e.preventDefault();
              await api('/api/players', { body: { displayName: newName } });
              setNewName('');
              q.reload();
            }}
          >
            <input type="text" placeholder="Display name" aria-label="New player name" value={newName} onChange={(e) => setNewName(e.target.value)} required maxLength={40} />
            <button className="btn">Add</button>
          </form>
          <ul>
            {q.data.unclaimed.map((p) => (
              <li key={p.id}>{p.display_name}</li>
            ))}
          </ul>
        </section>
        <section className="plate">
          <SectionTitle as="h3">Invitations</SectionTitle>
          {inv.data?.invitations.map((i) => {
            const live = !i.revoked_at && i.expires_at > new Date().toISOString() && !inviteUsedUp(i.uses, i.max_uses);
            return (
              <div key={i.id} className="row between small" style={{ padding: '0.3rem 0', borderBottom: '1px solid var(--line-soft)' }}>
                <span>
                  {i.role} {i.tournament ? `· ${i.tournament}` : i.player ? '' : '· general sign-up'} {i.player ? `· claims ${i.player}` : ''}
                  <div className="tiny muted">
                    {i.max_uses === 0 ? `${i.uses} used · unlimited` : `${i.uses}/${i.max_uses} used`} · {inviteNeverExpires(i.expires_at) ? 'never expires' : `expires ${fmtDateTime(i.expires_at)}`}
                  </div>
                </span>
                {live ? (
                  <button className="btn sm" onClick={async () => { await del(`/api/admin/invitations/${i.id}`); inv.reload(); }}>
                    Revoke
                  </button>
                ) : (
                  <span className="badge">{i.revoked_at ? 'revoked' : inviteUsedUp(i.uses, i.max_uses) ? 'used' : 'expired'}</span>
                )}
              </div>
            );
          })}
        </section>
      </div>
    </div>
  );
}

function Settings() {
  const { site, reloadSite, toast } = useApp();
  const lim = useApi<Record<string, number | boolean>>('/api/site/limits');
  const [mode, setMode] = useState(site?.community.access_mode ?? 'private');
  const [name, setName] = useState(site?.community.name ?? '');
  const [terms, setTerms] = useState(site?.terms ?? '');
  const [demo, setDemo] = useState(false);
  const [limits, setLimits] = useState<Record<string, number | boolean> | null>(null);
  const l = limits ?? lim.data;
  return (
    <div className="stack">
      <h1 style={{ fontSize: '2rem' }}>Settings & backups</h1>
      <section className="plate">
        <SectionTitle as="h3">Community</SectionTitle>
        <div className="grid grid-2">
          <div className="field">
            <label htmlFor="cn">Community name</label>
            <input id="cn" type="text" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="am">Access</label>
            <select id="am" value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="private">Private — invitation only, sign-in required to view</option>
              <option value="public_view">Public viewing — anyone can view public tournaments; joining by invitation</option>
              <option value="open">Open registration (not recommended)</option>
            </select>
          </div>
        </div>
        <div className="field">
          <label htmlFor="terms">Privacy information & community terms (Markdown)</label>
          <textarea id="terms" value={terms} onChange={(e) => setTerms(e.target.value)} style={{ minHeight: 200 }} />
        </div>
        <button className="btn primary" onClick={async () => { await put('/api/site/settings', { name, accessMode: mode, terms }); await reloadSite(); toast('Saved'); }}>
          Save
        </button>
      </section>
      {l && (
        <section className="plate">
          <SectionTitle as="h3">Storage & upload limits</SectionTitle>
          <div className="grid grid-3">
            {(
              [
                ['imageMaxBytes', 'Max image (MB)'],
                ['attachmentMaxBytes', 'Max attachment (MB)'],
                ['videoMaxBytes', 'Max video (MB, ≤ 95)'],
                ['playerQuotaBytes', 'Per-player allowance (MB)'],
                ['storageWarnBytes', 'Warn when total exceeds (MB)'],
              ] as const
            ).map(([k, label]) => (
              <div className="field" key={k}>
                <label htmlFor={k}>{label}</label>
                <input id={k} type="number" min={1} value={Math.round(Number(l[k]) / 1e6)} onChange={(e) => setLimits({ ...l, [k]: +e.target.value * 1e6 })} />
              </div>
            ))}
            <label className="check">
              <input type="checkbox" checked={!!l.videoEnabled} onChange={(e) => setLimits({ ...l, videoEnabled: e.target.checked })} /> Allow video uploads (uses storage quickly)
            </label>
          </div>
          <p className="tiny muted">Cloudflare R2's free tier includes 10 GB. The warning threshold is a reminder in this dashboard — it is not a billing cap.</p>
          <button className="btn primary" onClick={async () => { await put('/api/site/settings', { limits: l }); toast('Limits saved'); }}>
            Save limits
          </button>
        </section>
      )}
      <section className="plate">
        <SectionTitle as="h3">Backups</SectionTitle>
        <ul className="small">
          <li>
            <strong>Database:</strong> Cloudflare D1 keeps 30 days of point-in-time history (Time Travel). Restore with <code>wrangler d1 time-travel restore tournament-db --timestamp=…</code>. See README → Backups.
          </li>
          <li>
            <strong>Per tournament:</strong> export JSON from each tournament's admin page; snapshots are taken automatically before every destructive change.
          </li>
          <li>
            <strong>Media:</strong> <a href="/api/media/inventory.csv">download the media inventory</a> and run <code>npm run backup:media</code> to copy R2 originals locally.
          </li>
        </ul>
      </section>
      <section className="plate">
        <SectionTitle as="h3">Demonstration data</SectionTitle>
        <p className="small muted">Removes tournaments and players created by the development seed (marked as demo). Real data is untouched.</p>
        <button className="btn danger" onClick={() => setDemo(true)}>
          Remove demo data
        </button>
      </section>
      {demo && (
        <Confirm
          title="Remove demonstration data?"
          danger
          typeToConfirm="REMOVE DEMO"
          body="Deletes demo tournaments, their matches and demo players permanently."
          onConfirm={async () => {
            const r = await api<{ tournaments: number; players: number }>('/api/admin/demo/remove', { body: {} });
            toast(`Removed ${r.tournaments} tournaments and ${r.players} players`);
          }}
          onClose={() => setDemo(false)}
        />
      )}
    </div>
  );
}

function Audit() {
  const q = useApi<{ entries: { id: string; actor: string | null; action: string; entity_type: string | null; entity_id: string | null; before: string | null; after: string | null; created_at: string }[] }>('/api/admin/audit');
  if (q.loading) return <Loading />;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={q.reload} />;
  return (
    <div className="stack">
      <h1 style={{ fontSize: '2rem' }}>Audit history</h1>
      <section className="plate">
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>Action</th>
                <th>Change</th>
              </tr>
            </thead>
            <tbody>
              {q.data.entries.map((e) => (
                <tr key={e.id}>
                  <td className="small">{fmtDateTime(e.created_at)}</td>
                  <td>{e.actor ?? 'system'}</td>
                  <td>
                    <code>{e.action}</code> <span className="tiny muted">{e.entity_type}</span>
                  </td>
                  <td className="tiny" style={{ maxWidth: 420, wordBreak: 'break-word' }}>
                    {e.before && <div className="muted">before: {e.before.slice(0, 200)}</div>}
                    {e.after && <div>after: {e.after.slice(0, 200)}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <Icon name="archive" />
    </div>
  );
}
