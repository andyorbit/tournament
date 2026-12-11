import { useEffect, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { api, put, useApi, del } from '../lib/api';
import { useApp } from '../lib/app';
import { Avatar, Confirm, ErrorState, Icon, Loading, SectionTitle } from '../components/ui';
import { ImageCropper, uploadBlob } from '../components/media';

interface Profile {
  player: { id: string; display_name: string; nickname: string | null; bio: string | null; avatar_media_id: string | null; banner_media_id: string | null; army_name: string | null; social_links: Record<string, string>; visibility: string; preferred_faction_id?: string | null; favourite_games: string[] | null };
}

export default function ProfilePage() {
  const { me, reloadMe, toast } = useApp();
  const [params] = useSearchParams();
  const q = useApi<Profile>(me?.user?.playerId ? `/api/players/${me.user.playerId}` : null);
  const games = useApi<{ games: { id: string; name: string; status: string }[] }>('/api/games');
  const gameDetail = useApi<{ game: { factions: { id: string; name: string; status: string }[] } }>(games.data?.games[0] ? `/api/games/${games.data.games[0].id}` : null);
  const [f, setF] = useState({ displayName: '', nickname: '', bio: '', armyName: '', visibility: 'community', preferredFactionId: '', links: '' });
  // null = never asked, which counts as open to any game.
  const [myGames, setMyGames] = useState<string[] | null>(null);
  const activeGames = games.data?.games.filter((g) => g.status === 'active') ?? [];
  const [crop, setCrop] = useState<null | 'avatar' | 'banner'>(null);
  const [del1, setDel] = useState(false);
  useEffect(() => {
    if (!q.data) return;
    const p = q.data.player;
    setMyGames(p.favourite_games);
    setF({ displayName: p.display_name, nickname: p.nickname ?? '', bio: p.bio ?? '', armyName: p.army_name ?? '', visibility: p.visibility, preferredFactionId: p.preferred_faction_id ?? '', links: Object.entries(p.social_links ?? {}).map(([k, v]) => `${k} ${v}`).join('\n') });
  }, [q.data]);
  if (!me?.user) return <Navigate to="/login?next=/profile" replace />;
  if (q.loading) return <Loading />;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={q.reload} />;
  const p = q.data.player;
  const changePortrait = async (change: () => Promise<unknown>, done: string) => {
    try {
      await change();
      toast(done);
      await reloadMe();
      q.reload();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  const save = async () => {
    const links = Object.fromEntries(
      f.links
        .split('\n')
        .map((l) => l.trim().split(/\s+/))
        .filter((x) => x.length === 2)
        .map(([k, v]) => [k.slice(0, 20), v]),
    );
    try {
      await put('/api/players/me', { displayName: f.displayName, nickname: f.nickname || null, bio: f.bio || null, armyName: f.armyName || null, visibility: f.visibility, preferredFactionId: f.preferredFactionId || null, socialLinks: links, ...(myGames ? { games: myGames } : {}) });
      toast('Profile saved');
      await reloadMe();
      q.reload();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  return (
    <div className="shell page stack" style={{ maxWidth: 1100 }}>
      {params.get('welcome') && <div className="notice">Welcome! Choose your preferred faction so the others know who they're facing.</div>}
      {!p.avatar_media_id && <div className="notice warn" role="status"><strong>You need a profile picture to enter tournaments.</strong> Upload one below{me.user.identities.some((i) => i.provider === 'discord') ? ', or use your Discord avatar' : ''}.</div>}
      {p.avatar_media_id && params.get('join') && (
        <div className="notice row between" role="status">
          <span>Your picture is set. You can join the tournament now.</span>
          <Link className="btn sm primary" to={`/t/${encodeURIComponent(params.get('join')!)}`}>Back to the tournament</Link>
        </div>
      )}
      {params.get('problem') && <div className="notice bad" role="alert">{params.get('problem')}</div>}
      {params.get('joined') && <div className="notice" role="status">You're entered in {params.get('joined')}.</div>}
      {params.get('linked') && <div className="notice">Discord account linked.</div>}
      <div className="row between">
        <h1 style={{ margin: 0 }}>Your profile</h1>
        <Link to={`/players/${p.id}`} className="btn">
          View public profile
        </Link>
      </div>
      <div className="grid grid-main">
        <div className="stack">
          <section className="plate">
            <SectionTitle as="h3">Identity</SectionTitle>
            <div className="row" style={{ marginBottom: '1rem' }}>
              <Avatar mediaId={p.avatar_media_id} name={p.display_name} size={96} />
              <div className="stack-sm">
                <button className="btn" onClick={() => setCrop('avatar')}>
                  {p.avatar_media_id ? 'Replace portrait' : 'Upload portrait'}
                </button>
                {p.avatar_media_id && (
                  <button className="btn ghost sm" onClick={() => void changePortrait(() => put('/api/players/me', { avatarMediaId: null }), 'Portrait removed')}>
                    Remove portrait
                  </button>
                )}
                {me.user.identities.some((i) => i.provider === 'discord') && (
                  <button className="btn ghost sm" onClick={() => void changePortrait(() => api('/api/players/me/discord-avatar', { body: {} }), 'Imported your Discord avatar')}>
                    Use my Discord avatar
                  </button>
                )}
                <button className="btn ghost sm" onClick={() => setCrop('banner')}>
                  {p.banner_media_id ? 'Replace banner' : 'Upload profile banner'}
                </button>
              </div>
            </div>
            <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
              <div className="grid grid-2">
                <div className="field">
                  <label htmlFor="dn">Display name</label>
                  <input id="dn" type="text" required maxLength={40} value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} />
                </div>
                <div className="field">
                  <label htmlFor="nn">Gaming nickname</label>
                  <input id="nn" type="text" maxLength={40} value={f.nickname} onChange={(e) => setF({ ...f, nickname: e.target.value })} />
                </div>
                <div className="field">
                  <label htmlFor="an">Army name</label>
                  <input id="an" type="text" maxLength={60} value={f.armyName} onChange={(e) => setF({ ...f, armyName: e.target.value })} />
                </div>
                <div className="field">
                  <label htmlFor="pf">Preferred faction</label>
                  <select id="pf" value={f.preferredFactionId} onChange={(e) => setF({ ...f, preferredFactionId: e.target.value })}>
                    <option value="">—</option>
                    {gameDetail.data?.game.factions.filter((x) => x.status === 'active').map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {activeGames.length > 0 && (
                <div className="field" role="group" aria-labelledby="gm">
                  <label id="gm">Games I compete in</label>
                  {activeGames.map((g) => {
                    const on = myGames === null || myGames.includes(g.id);
                    return (
                      <label key={g.id} className="check" style={{ marginTop: 6 }}>
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={(e) => {
                            const cur = myGames ?? activeGames.map((x) => x.id);
                            setMyGames(e.target.checked ? [...cur, g.id] : cur.filter((x) => x !== g.id));
                          }}
                        />
                        {g.name}
                      </label>
                    );
                  })}
                  <div className="hint">Organisers use this to decide who to invite.</div>
                </div>
              )}
              <div className="field">
                <label htmlFor="bio">Biography</label>
                <textarea id="bio" maxLength={2000} value={f.bio} onChange={(e) => setF({ ...f, bio: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="links">Links (one per line: “name https://…”)</label>
                <textarea id="links" value={f.links} onChange={(e) => setF({ ...f, links: e.target.value })} style={{ minHeight: 70 }} />
              </div>
              <div className="field">
                <label htmlFor="vis">Profile visibility</label>
                <select id="vis" value={f.visibility} onChange={(e) => setF({ ...f, visibility: e.target.value })}>
                  <option value="community">Community members</option>
                  <option value="public">Public (if the site allows public viewing)</option>
                  <option value="private">Private (only you and admins)</option>
                </select>
              </div>
              <button className="btn primary">Save profile</button>
            </form>
          </section>
          <Availability />
        </div>
        <aside className="stack">
          <Account />
          <CalendarFeed />
          <section className="plate">
            <SectionTitle as="h3">Your data</SectionTitle>
            <div className="stack-sm">
              <a className="btn block" href="/api/me/export">
                <Icon name="download" /> Download my data
              </a>
              <button className="btn block danger" onClick={() => setDel(true)}>
                Delete my account
              </button>
              <p className="tiny muted">Deleting removes your profile, uploads and contact details. Completed results stay in tournament history under the name “Former player”.</p>
            </div>
          </section>
        </aside>
      </div>
      {crop && (
        <ImageCropper
          title={crop === 'avatar' ? 'Your portrait' : 'Profile banner'}
          aspect={crop === 'avatar' ? 1 : 3}
          outW={crop === 'avatar' ? 512 : 1800}
          onCancel={() => setCrop(null)}
          onSave={async (blob, w, h) => {
            try {
              await uploadBlob(blob, `${crop}.webp`, 'player', p.id, crop, w, h);
              toast(crop === 'avatar' ? 'Portrait updated' : 'Banner updated');
              setCrop(null);
              await reloadMe();
              q.reload();
            } catch (e) {
              toast((e as Error).message, 'error');
            }
          }}
        />
      )}
      {del1 && (
        <Confirm
          title="Delete your account?"
          danger
          typeToConfirm="DELETE"
          confirmText="Delete account"
          body={<p>This cannot be undone. Your results stay in the history anonymously.</p>}
          onConfirm={async () => {
            await api('/api/me/delete', { body: { confirm: 'DELETE' } });
            location.href = '/login';
          }}
          onClose={() => setDel(false)}
        />
      )}
    </div>
  );
}

function Account() {
  const { me, reloadMe, toast } = useApp();
  const [pw, setPw] = useState({ current: '', next: '' });
  const [tz, setTz] = useState(me?.user?.timezone ?? 'Europe/London');
  const zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? ['Europe/London', 'UTC'];
  const u = me!.user!;
  const discord = u.identities.find((i) => i.provider === 'discord');
  return (
    <section className="plate">
      <SectionTitle as="h3">Account & sign-in</SectionTitle>
      <div className="field">
        <label htmlFor="tz">Time zone</label>
        <select
          id="tz"
          value={tz}
          onChange={async (e) => {
            setTz(e.target.value);
            await put('/api/players/me', { timezone: e.target.value });
            await reloadMe();
            toast('Time zone saved');
          }}
        >
          {zones.map((z) => (
            <option key={z}>{z}</option>
          ))}
        </select>
      </div>
      <div className="field">
        <label>Discord</label>
        {discord ? (
          <div className="row">
            <span className="badge ok">Linked · {discord.provider_username}</span>
            {u.hasPassword && <button className="btn sm ghost" onClick={async () => { try { await del('/api/auth/discord'); await reloadMe(); } catch (er) { toast((er as Error).message, 'error'); } }}>
              Unlink
            </button>}
          </div>
        ) : me?.providers.discord ? (
          <a className="btn sm" href="/api/auth/discord/start?mode=link">
            Link Discord
          </a>
        ) : (
          <div className="hint">Discord login isn't configured on this site yet.</div>
        )}
      </div>
      {u.hasPassword && (
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api('/api/auth/password', { body: { current: pw.current || undefined, next: pw.next } });
            toast('Password changed. Other sessions were signed out.');
            setPw({ current: '', next: '' });
          } catch (er) {
            toast((er as Error).message, 'error');
          }
        }}
      >
        <label>Change password</label>
        <input type="password" autoComplete="current-password" placeholder="Current password" aria-label="Current password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} style={{ marginBottom: 6 }} />
        <input type="password" autoComplete="new-password" placeholder="New password (10+ characters)" aria-label="New password" minLength={10} value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
        <button className="btn sm" style={{ marginTop: 6 }} disabled={pw.next.length < 10}>
          Save password
        </button>
      </form>
      )}
      <div className="row" style={{ marginTop: '1rem' }}>
        <button className="btn sm ghost" onClick={async () => { await api('/api/auth/logout', { body: {} }); location.href = '/login'; }}>
          Sign out
        </button>
        <button className="btn sm ghost" onClick={async () => { await api('/api/auth/logout-all', { body: {} }); location.href = '/login'; }}>
          Sign out everywhere
        </button>
      </div>
    </section>
  );
}

function CalendarFeed() {
  const [url, setUrl] = useState<string | null>(null);
  return (
    <section className="plate">
      <SectionTitle as="h3">Calendar subscription</SectionTitle>
      <p className="small muted">Subscribe in Google Calendar, Outlook or Apple Calendar to see your matches automatically. Changed fixtures update in place.</p>
      {url ? (
        <div className="stack-sm">
          <input type="text" readOnly value={url} onFocus={(e) => e.target.select()} aria-label="Private calendar URL" />
          <div className="tiny muted">Keep this link private. Generating a new one disables the old one.</div>
        </div>
      ) : null}
      <button className="btn sm" style={{ marginTop: 8 }} onClick={async () => setUrl((await api<{ url: string }>('/api/me/calendar-token', { body: {} })).url)}>
        {url ? 'Regenerate link' : 'Get my private calendar link'}
      </button>
    </section>
  );
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HOURS = Array.from({ length: 16 }, (_, i) => i + 8); // 08:00–23:00

/** Weekly availability grid (click/drag to paint hours) plus one-off exceptions. */
function Availability() {
  const q = useApi<{ slots: { kind: string; weekday: number | null; date: string | null; start: string; end: string; available: number }[]; timezone: string }>('/api/me/availability');
  const { toast } = useApp();
  const [cells, setCells] = useState<Set<string>>(new Set());
  const [exceptions, setExceptions] = useState<{ date: string; start: string; end: string; available: boolean }[]>([]);
  const [painting, setPainting] = useState<boolean | null>(null);
  useEffect(() => {
    if (!q.data) return;
    const s = new Set<string>();
    for (const x of q.data.slots.filter((y) => y.kind === 'weekly' && y.available)) {
      const a = +x.start.slice(0, 2);
      const b = +x.end.slice(0, 2) || 24;
      for (let h = a; h < b; h++) s.add(`${x.weekday}-${h}`);
    }
    setCells(s);
    setExceptions(q.data.slots.filter((y) => y.kind === 'exception').map((y) => ({ date: y.date!, start: y.start, end: y.end, available: !!y.available })));
  }, [q.data]);
  const toggle = (k: string, on: boolean) => setCells((c) => { const n = new Set(c); if (on) n.add(k); else n.delete(k); return n; });
  const save = async () => {
    const slots: unknown[] = [];
    for (let d = 0; d < 7; d++) {
      let start: number | null = null;
      for (let h = 0; h <= 24; h++) {
        const on = cells.has(`${d}-${h}`);
        if (on && start === null) start = h;
        if (!on && start !== null) {
          slots.push({ kind: 'weekly', weekday: d, start: `${String(start).padStart(2, '0')}:00`, end: h === 24 ? '23:59' : `${String(h).padStart(2, '0')}:00`, available: true });
          start = null;
        }
      }
    }
    for (const e of exceptions) slots.push({ kind: 'exception', date: e.date, start: e.start, end: e.end, available: e.available });
    await put('/api/me/availability', { slots });
    toast('Availability saved');
  };
  return (
    <section className="plate" id="availability">
      <SectionTitle as="h3">Availability</SectionTitle>
      <p className="small muted">Paint the hours you're usually free ({q.data?.timezone}). Organisers use this to suggest match times.</p>
      <div className="avail-grid" onPointerUp={() => setPainting(null)} onPointerLeave={() => setPainting(null)} role="grid" aria-label="Weekly availability">
        <span />
        {[1, 2, 3, 4, 5, 6, 0].map((d) => (
          <span key={d} className="hdr">
            {DAYS[d]}
          </span>
        ))}
        {HOURS.map((h) => (
          <div key={h} style={{ display: 'contents' }}>
            <span className="hdr" style={{ textAlign: 'right', paddingRight: 4 }}>
              {String(h).padStart(2, '0')}:00
            </span>
            {[1, 2, 3, 4, 5, 6, 0].map((d) => {
              const k = `${d}-${h}`;
              const on = cells.has(k);
              return (
                <button
                  key={k}
                  type="button"
                  className={`cell ${on ? 'on' : ''}`}
                  aria-pressed={on}
                  aria-label={`${DAYS[d]} ${h}:00`}
                  onPointerDown={() => { setPainting(!on); toggle(k, !on); }}
                  onPointerEnter={() => painting !== null && toggle(k, painting)}
                  onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && (e.preventDefault(), toggle(k, !on))}
                />
              );
            })}
          </div>
        ))}
      </div>
      <h3 className="ui small muted" style={{ marginTop: '1rem' }}>
        Exceptions
      </h3>
      {exceptions.map((e, i) => (
        <div key={i} className="row" style={{ marginBottom: 6 }}>
          <input type="date" value={e.date} onChange={(ev) => setExceptions((x) => x.map((y, j) => (j === i ? { ...y, date: ev.target.value } : y)))} style={{ width: 'auto' }} aria-label="Date" />
          <input type="time" value={e.start} onChange={(ev) => setExceptions((x) => x.map((y, j) => (j === i ? { ...y, start: ev.target.value } : y)))} style={{ width: 'auto' }} aria-label="From" />
          <input type="time" value={e.end} onChange={(ev) => setExceptions((x) => x.map((y, j) => (j === i ? { ...y, end: ev.target.value } : y)))} style={{ width: 'auto' }} aria-label="To" />
          <select value={e.available ? '1' : '0'} onChange={(ev) => setExceptions((x) => x.map((y, j) => (j === i ? { ...y, available: ev.target.value === '1' } : y)))} style={{ width: 'auto' }} aria-label="Availability">
            <option value="1">Available</option>
            <option value="0">Unavailable</option>
          </select>
          <button className="icon-btn" aria-label="Remove exception" onClick={() => setExceptions((x) => x.filter((_, j) => j !== i))}>
            <Icon name="trash" />
          </button>
        </div>
      ))}
      <div className="row">
        <button className="btn sm" onClick={() => setExceptions((x) => [...x, { date: new Date().toISOString().slice(0, 10), start: '19:00', end: '23:00', available: false }])}>
          Add exception
        </button>
        <button className="btn primary" onClick={save}>
          Save availability
        </button>
      </div>
    </section>
  );
}
