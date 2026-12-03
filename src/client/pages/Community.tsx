import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, del, mediaUrl, useApi } from '../lib/api';
import { useApp } from '../lib/app';
import { artUrl } from '../lib/theme';
import { fmtDate } from '../lib/format';
import { Avatar, Empty, ErrorState, Icon, Loading, Markdown, Reactions, SectionTitle, Sigil, When } from '../components/ui';
import { Uploader } from '../components/media';

interface Activity {
  id: string;
  kind: string;
  count: number;
  actor_name: string | null;
  actor_avatar: string | null;
  tournament_name: string | null;
  tournament_slug: string | null;
  updated_at: string;
  data: { featured?: boolean; name?: string; matches?: number };
  match: { id: string; a_name: string; b_name: string; winner: string | null; participant_a: string; outcome: string; round_label: string } | null;
  previews: { id: string; alt_text: string | null }[];
  post: { id: string; body: string; kind: string; author_id: string } | null;
  champion: { id: string; display_name: string; avatar_media_id: string | null } | null;
  reactions: { emoji: string; n: number; mine: number }[];
}

function describe(a: Activity) {
  const m = a.match;
  const vs = m ? (
    <Link to={`/matches/${m.id}`}>
      {m.a_name} vs {m.b_name}
    </Link>
  ) : null;
  switch (a.kind) {
    case 'match_completed':
      return (
        <>
          {m?.outcome === 'draw' && !m.winner ? 'Draw' : <strong>{m?.winner === m?.participant_a ? m?.a_name : m?.b_name}</strong>} {m?.outcome === 'draw' && !m?.winner ? 'in' : 'won'} {vs} <span className="muted">· {m?.round_label}</span>
        </>
      );
    case 'screenshots':
      return (
        <>
          <strong>{a.actor_name}</strong> added {a.count} screenshot{a.count > 1 ? 's' : ''} to {vs}
        </>
      );
    case 'replay':
    case 'recording':
    case 'attachment':
      return (
        <>
          <strong>{a.actor_name}</strong> shared {a.count > 1 ? `${a.count} ` : 'a '}
          {a.kind === 'attachment' ? 'file' : a.kind}
          {a.count > 1 ? 's' : ''} for {vs}
        </>
      );
    case 'match_note':
      return (
        <>
          <strong>{a.actor_name}</strong> wrote battle notes on {vs}
        </>
      );
    case 'comment':
      return (
        <>
          <strong>{a.actor_name}</strong> commented on {vs}
        </>
      );
    case 'tournament_launched':
      return (
        <>
          <strong>{a.tournament_name}</strong> has begun!
        </>
      );
    case 'playoffs_generated':
      return (
        <>
          The playoff bracket for <Link to={`/t/${a.tournament_slug}/playoffs`}>{a.tournament_name}</Link> is set
        </>
      );
    case 'late_entry':
      return (
        <>
          <strong>{a.data?.name ?? 'A new player'}</strong> joined {a.tournament_name} late — {a.data?.matches ?? 0} new fixtures added
        </>
      );
    case 'champion_crowned':
      return (
        <>
          <strong className="gold">{a.champion?.display_name}</strong> is crowned champion of {a.tournament_name}
        </>
      );
    case 'showcase':
      return (
        <>
          <strong>{a.actor_name}</strong> updated their army showcase
        </>
      );
    case 'announcement':
      return (
        <>
          <strong>{a.actor_name}</strong> announced
        </>
      );
    default:
      return (
        <>
          <strong>{a.actor_name}</strong> posted
        </>
      );
  }
}

export function ActivityFeed({ items, compact, onChanged }: { items: Activity[]; compact?: boolean; onChanged?: () => void }) {
  const { me, isRole } = useApp();
  if (!items.length) return <p className="muted small">Nothing has happened yet.</p>;
  return (
    <div className="feed">
      {items.map((a) => (
        <article key={a.id} className={`feed-item ${['champion_crowned', 'announcement', 'tournament_launched'].includes(a.kind) || a.data?.featured ? 'big' : ''}`}>
          {a.kind === 'champion_crowned' ? <Avatar mediaId={a.champion?.avatar_media_id} name={a.champion?.display_name} size={compact ? 32 : 40} /> : <Avatar mediaId={a.actor_avatar} name={a.actor_name} size={compact ? 32 : 40} />}
          <div style={{ minWidth: 0 }}>
            <div>{describe(a)}</div>
            <div className="when">
              <When iso={a.updated_at} />
              {a.tournament_name && !compact && ` · ${a.tournament_name}`}
              {(typeof a.data === "object" && a.data?.featured) && <span className="badge gold" style={{ marginLeft: 6 }}>Featured</span>}
            </div>
            {a.post && <Markdown text={a.post.body} />}
            {(a.previews?.length ?? 0) > 0 && (
              <div className="feed-thumbs">
                {a.previews.map((p) => (
                  <Link key={p.id} to={a.match ? `/matches/${a.match.id}` : '#'}>
                    <img src={mediaUrl(p.id, 'thumb')!} alt={p.alt_text ?? 'Screenshot'} loading="lazy" />
                  </Link>
                ))}
              </div>
            )}
            {!compact && (
              <div className="row">
                <Reactions entityType="activity" entityId={a.id} initial={a.reactions ?? []} />
                {isRole('moderator') && (
                  <button className="btn sm ghost" onClick={async () => { await api(`/api/activity/${a.id}/feature`, { body: { featured: !a.data?.featured } }); onChanged?.(); }}>
                    {a.data?.featured ? 'Unfeature' : 'Feature'}
                  </button>
                )}
                {a.post && (a.post.author_id === me?.user?.id || isRole('moderator')) && (
                  <button className="btn sm ghost" onClick={async () => { if (confirm('Delete this post?')) { await del(`/api/posts/${a.post!.id}`); onChanged?.(); } }}>
                    Delete
                  </button>
                )}
              </div>
            )}
          </div>
        </article>
      ))}
    </div>
  );
}

export function Community() {
  const [kind, setKind] = useState('');
  const q = useApi<{ activity: Activity[] }>(`/api/activity${kind ? `?kind=${kind}` : ''}`);
  const { me, isRole, toast, tournaments } = useApp();
  const [text, setText] = useState('');
  const [postKind, setPostKind] = useState<'post' | 'announcement'>('post');
  const [lastPost, setLastPost] = useState<string | null>(null);
  return (
    <div className="shell page stack" style={{ maxWidth: 1000 }}>
      <h1>Community</h1>
      {me?.user && me.user.role !== 'spectator' && (
        <section className="plate">
          <form
            className="stack-sm"
            onSubmit={async (e) => {
              e.preventDefault();
              const r = await api<{ id: string }>('/api/posts', { body: { body: text, kind: postKind, tournamentId: postKind === 'announcement' ? tournaments.find((t) => t.status === 'active')?.id ?? null : null } });
              setText('');
              setLastPost(r.id);
              toast('Posted');
              q.reload();
            }}
          >
            <label htmlFor="post">Share something with the group</label>
            <textarea id="post" value={text} onChange={(e) => setText(e.target.value)} placeholder="A great moment, a challenge, a YouTube link…" maxLength={4000} />
            <div className="row between">
              {isRole('moderator') ? (
                <div className="segmented" role="group" aria-label="Post type">
                  <button type="button" aria-pressed={postKind === 'post'} onClick={() => setPostKind('post')}>
                    Post
                  </button>
                  <button type="button" aria-pressed={postKind === 'announcement'} onClick={() => setPostKind('announcement')}>
                    Announcement
                  </button>
                </div>
              ) : (
                <span />
              )}
              <button className="btn primary" disabled={!text.trim()}>
                Post
              </button>
            </div>
          </form>
          {lastPost && (
            <div style={{ marginTop: '0.75rem' }}>
              <div className="small muted">Add images to your post:</div>
              <Uploader entityType="post" entityId={lastPost} role="gallery" compact pasteTarget={false} onDone={() => q.reload()} />
            </div>
          )}
        </section>
      )}
      <div className="tabs" role="tablist">
        {[
          ['', 'Everything'],
          ['match_completed', 'Results'],
          ['screenshots', 'Screenshots'],
          ['announcement', 'Announcements'],
          ['post', 'Posts'],
          ['champion_crowned', 'Champions'],
        ].map(([k, l]) => (
          <button key={k} role="tab" aria-selected={kind === k} onClick={() => setKind(k)}>
            {l}
          </button>
        ))}
      </div>
      {q.loading ? <Loading /> : q.error ? <ErrorState error={q.error} retry={q.reload} /> : <ActivityFeed items={q.data!.activity} onChanged={q.reload} />}
    </div>
  );
}

export function Archive() {
  const { tournaments } = useApp();
  const [tid, setTid] = useState('');
  const q = useApi<{ matches: { id: string; title: string | null; cover: string | null; a_name: string; b_name: string; a_avatar: string | null; b_avatar: string | null; winner: string | null; participant_a: string; outcome: string; tournament_name: string; round_label: string; completed_at: string; shots: number; a_preset: string | null; b_preset: string | null; a_colour: string | null; b_colour: string | null }[] }>(`/api/archive${tid ? `?tournament=${tid}` : ''}`);
  const { site } = useApp();
  return (
    <div className="shell page stack">
      <div className="row between">
        <h1 style={{ margin: 0 }}>Match archive</h1>
        <select value={tid} onChange={(e) => setTid(e.target.value)} style={{ width: 'auto' }} aria-label="Filter by tournament">
          <option value="">All tournaments</option>
          {tournaments.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </div>
      {q.loading ? (
        <Loading />
      ) : q.error ? (
        <ErrorState error={q.error} retry={q.reload} />
      ) : !q.data!.matches.length ? (
        <Empty title="No battles recorded yet" icon="archive" />
      ) : (
        <div className="grid grid-cards">
          {q.data!.matches.map((m) => {
            const win = m.outcome === 'draw' && !m.winner ? 'Draw' : `${m.winner === m.participant_a ? m.a_name : m.b_name} won`;
            return (
              <Link key={m.id} to={`/matches/${m.id}`} className="cover-card">
                {m.cover ? <img src={mediaUrl(m.cover, 'medium')!} alt="" loading="lazy" /> : <div className="art" style={{ backgroundImage: `url(${artUrl(site?.theme.heroArt)})` }} />}
                <div className="ov" />
                <div className="txt">
                  <div className="row" style={{ gap: 6 }}>
                    <Avatar mediaId={m.a_avatar} name={m.a_name} size={26} ring={m.a_colour} />
                    <Sigil preset={m.a_preset} colour={m.a_colour} size={14} />
                    <span className="ui small muted">vs</span>
                    <Sigil preset={m.b_preset} colour={m.b_colour} size={14} />
                    <Avatar mediaId={m.b_avatar} name={m.b_name} size={26} ring={m.b_colour} />
                  </div>
                  <div className="t">{m.title || `${m.a_name} vs ${m.b_name}`}</div>
                  <div className="small">
                    <span className="gold">{win}</span> <span className="muted">· {m.tournament_name} · {fmtDate(m.completed_at)}</span>
                  </div>
                  {m.shots > 0 && (
                    <div className="tiny muted">
                      <Icon name="image" size={12} /> {m.shots}
                    </div>
                  )}
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function HallOfFame() {
  const q = useApi<{ champions: { id: string; slug: string; name: string; game_name: string; starts_at: string | null; ends_at: string | null; player_id: string; champion: string; champion_avatar: string | null; faction: string | null; faction_preset: string | null; faction_colour: string | null; runner_up: string | null; runner_up_avatar: string | null; cover: string | null; final_id: string | null; games_a: number | null; games_b: number | null }[]; titles: { id: string; display_name: string; avatar_media_id: string | null; titles: number }[] }>('/api/hall-of-fame');
  const { site } = useApp();
  if (q.loading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.reload} />;
  return (
    <>
      <section className="hero small">
        <div className="art" style={{ backgroundImage: `url(${artUrl(site?.theme.victoryArt ?? 'art:victory')})` }} />
        <div className="shell">
          <div className="kicker">Eternal glory</div>
          <h1>Hall of Fame</h1>
        </div>
      </section>
      <div className="shell page stack">
        {!q.data!.champions.length && <Empty title="No champions crowned yet" icon="crown">The first name in the hall is still to be written.</Empty>}
        {q.data!.champions.map((c) => (
          <section key={c.id} className="plate champion" style={{ padding: '1.5rem 2rem' }}>
            <div className="bgart" style={{ backgroundImage: `url(${c.cover ? mediaUrl(c.cover, 'medium') : artUrl(site?.theme.victoryArt ?? 'art:victory')})` }} />
            <img className="trophy" src={artUrl(site?.theme.trophyArt ?? 'art:trophy')} alt="" />
            <div className="stack-sm">
              <div className="ui gold">
                {c.name} · {c.game_name} {c.ends_at ? `· ${fmtDate(c.ends_at, { month: 'long', year: 'numeric' })}` : ''}
              </div>
              <Link to={`/players/${c.player_id}`} className="row" style={{ color: 'var(--text)' }}>
                <Avatar mediaId={c.champion_avatar} name={c.champion} size={72} ring={c.faction_colour} />
                <span>
                  <h2 style={{ margin: 0, fontSize: '2rem' }}>{c.champion}</h2>
                  <span className="row small muted">
                    <Sigil preset={c.faction_preset} colour={c.faction_colour} size={16} /> {c.faction}
                  </span>
                </span>
              </Link>
              {c.runner_up && (
                <div className="small muted">
                  Defeated {c.runner_up} in the Grand Final{c.games_a != null ? ` (${Math.max(c.games_a, c.games_b ?? 0)}–${Math.min(c.games_a, c.games_b ?? 0)})` : ''}
                </div>
              )}
              <div className="row">
                {c.final_id && (
                  <Link className="btn sm" to={`/matches/${c.final_id}`}>
                    Final battle report
                  </Link>
                )}
                <Link className="btn sm ghost" to={`/t/${c.slug}`}>
                  Tournament
                </Link>
              </div>
            </div>
          </section>
        ))}
        {q.data!.titles.length > 0 && (
          <section className="plate">
            <SectionTitle>Most titles</SectionTitle>
            <div className="row" style={{ gap: '1.5rem' }}>
              {q.data!.titles.map((t) => (
                <Link key={t.id} to={`/players/${t.id}`} className="who" style={{ color: 'var(--text)' }}>
                  <Avatar mediaId={t.avatar_media_id} name={t.display_name} size={44} />
                  <span>
                    <strong>{t.display_name}</strong>
                    <span className="small gold" style={{ display: 'block' }}>
                      {'👑'.repeat(Math.min(t.titles, 5))} {t.titles}
                    </span>
                  </span>
                </Link>
              ))}
            </div>
          </section>
        )}
      </div>
    </>
  );
}
