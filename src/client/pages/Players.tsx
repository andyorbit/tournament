import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { mediaUrl, put, useApi } from '../lib/api';
import { useApp } from '../lib/app';
import { artUrl } from '../lib/theme';
import { fmtDate } from '../lib/format';
import { Avatar, Crumbs, Empty, ErrorState, FormGuide, Icon, Loading, Markdown, SectionTitle, Sigil } from '../components/ui';
import { Gallery, ImageCropper, Uploader, uploadBlob } from '../components/media';
import type { MediaItem } from '../lib/types';

interface PlayerRow {
  id: string;
  display_name: string;
  nickname: string | null;
  avatar_media_id: string | null;
  army_name: string | null;
  faction_name: string | null;
  faction_colour: string | null;
  faction_preset: string | null;
  titles: number;
  registered: number;
  record: { w: number; d: number; l: number };
}

export function PlayersList() {
  const { data, error, loading, reload } = useApi<{ players: PlayerRow[] }>('/api/players');
  const { site } = useApp();
  if (loading) return <Loading />;
  if (error) return <ErrorState error={error} retry={reload} />;
  return (
    <div className="shell page stack">
      <h1>Commanders</h1>
      {!data!.players.length && <Empty title="No players yet" />}
      <div className="portrait-grid">
        {data!.players.map((p) => (
          <Link key={p.id} to={`/players/${p.id}`} className="portrait" style={{ ['--ring' as string]: p.faction_colour ?? undefined }}>
            <img className="pic" src={p.avatar_media_id ? mediaUrl(p.avatar_media_id, 'medium')! : artUrl(site?.theme.defaultAvatar ?? 'art:avatar')} alt="" loading="lazy" />
            <span className="shade" />
            <span className="bar" />
            <span className="tags">
              {p.titles > 0 && (
                <span className="badge gold">
                  <Icon name="crown" size={12} /> {p.titles}
                </span>
              )}
              {!p.registered && <span className="badge">Not yet joined</span>}
            </span>
            <span className="info">
              <h3>{p.display_name}</h3>
              <span className="meta">
                {p.faction_name && <Sigil preset={p.faction_preset} colour={p.faction_colour} size={14} />} {p.faction_name ?? 'No preferred faction'}
              </span>
              <span className="rec">
                <span className="num">
                  <span className="gold">{p.record.w}</span>W · {p.record.d}D · {p.record.l}L
                </span>
                {p.army_name && <span className="small muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '55%' }}>{p.army_name}</span>}
              </span>
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}

interface PlayerData {
  player: { id: string; display_name: string; nickname: string | null; bio: string | null; avatar_media_id: string | null; banner_media_id: string | null; army_name: string | null; social_links: Record<string, string>; created_at: string; isSelf: boolean; discord: { provider_username: string } | null; visibility: string };
  stats: { played: number; wins: number; draws: number; losses: number; winRate: number | null; currentStreak: number; bestStreak: number; averageDuration: number | null; form: ('W' | 'D' | 'L')[]; byFaction: Rec[]; byHero: Rec[]; byMap: Rec[]; byOpponent: Rec[]; elo: number | null; scope: string };
  games: { id: string; name: string }[];
  matches: { id: string; tournament_name: string; round_label: string; opp_name: string; opp_player: string; result: 'W' | 'D' | 'L' | null; completed_at: string; my_faction_name: string | null; hero_name: string | null; map_name: string | null }[];
  tournaments: { id: string; slug: string; name: string; status: string; faction: string | null; army_name: string | null; place: string | null; leaguePosition: number | null }[];
  achievements: { key: string; name: string; description: string; detail: string }[];
  gallery: MediaItem[];
  showcase: (MediaItem & { category: string; original_filename: string; size: number })[];
}
interface Rec {
  name: string;
  w: number;
  d: number;
  l: number;
}

function RecTable({ title, rows }: { title: string; rows: Rec[] }) {
  if (!rows.length) return null;
  return (
    <div>
      <h3 className="ui small muted">{title}</h3>
      <table className="data">
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td>{r.name}</td>
              <td className="n num">
                {r.w}-{r.d}-{r.l}
              </td>
              <td className="n num muted">{Math.round((r.w / Math.max(1, r.w + r.d + r.l)) * 100)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PlayerPage() {
  const { id } = useParams();
  const [game, setGame] = useState('');
  const q = useApi<PlayerData>(`/api/players/${id}${game ? `?game=${game}` : ''}`);
  const { site, isRole, toast } = useApp();
  const [crop, setCrop] = useState(false);
  if (q.loading && !q.data) return <Loading />;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={q.reload} />;
  const { player: p, stats: s } = q.data;
  const staff = isRole('moderator') && !p.isSelf;
  return (
    <>
      <section className="hero small" style={{ minHeight: 280 }}>
        <div className="art" style={{ backgroundImage: `url(${p.banner_media_id ? mediaUrl(p.banner_media_id, 'original') : artUrl(site?.theme.heroArt)})` }} />
        <div className="shell">
          <Crumbs items={[{ to: '/players', label: 'Players' }, { label: p.display_name }]} />
          <div className="row nowrap" style={{ gap: '1.25rem', alignItems: 'flex-end' }}>
            <div className="stack-sm" style={{ alignItems: 'center' }}>
              <Avatar mediaId={p.avatar_media_id} name={p.display_name} size={180} />
              {staff && (
                <div className="row" style={{ gap: 6 }}>
                  <button className="btn sm" onClick={() => setCrop(true)}>
                    {p.avatar_media_id ? 'Change portrait' : 'Upload portrait'}
                  </button>
                  {p.avatar_media_id && (
                    <button
                      className="btn sm ghost"
                      onClick={async () => {
                        if (!window.confirm(`Remove ${p.display_name}'s portrait?`)) return;
                        await put(`/api/players/${p.id}`, { avatarMediaId: null }).catch((e) => toast((e as Error).message, 'error'));
                        q.reload();
                      }}
                    >
                      Remove
                    </button>
                  )}
                </div>
              )}
            </div>
            <div style={{ minWidth: 0 }}>
              <h1 style={{ margin: 0 }}>{p.display_name}</h1>
              <div className="row small muted">
                {p.nickname && <span>“{p.nickname}”</span>}
                {p.army_name && <span>{p.army_name}</span>}
                <span>Member since {fmtDate(p.created_at, { month: 'long', year: 'numeric' })}</span>
                {p.discord && (
                  <span>
                    <Icon name="discord" size={14} /> {p.discord.provider_username}
                  </span>
                )}
              </div>
              {p.isSelf && (
                <Link to="/profile" className="btn sm" style={{ marginTop: 8 }}>
                  Edit profile
                </Link>
              )}
            </div>
          </div>
        </div>
      </section>
      <div className="shell page stack">
        <div className="row between">
          <div className="stat-strip" style={{ marginTop: 0 }}>
            <div>
              <b>{s.played}</b>
              <span>Matches</span>
            </div>
            <div>
              <b className="gold">{s.wins}</b>
              <span>Wins</span>
            </div>
            <div>
              <b>{s.draws}</b>
              <span>Draws</span>
            </div>
            <div>
              <b>{s.losses}</b>
              <span>Losses</span>
            </div>
            <div>
              <b>{s.winRate === null ? '—' : `${Math.round(s.winRate * 100)}%`}</b>
              <span>Win rate</span>
            </div>
            <div>
              <b>{s.bestStreak}</b>
              <span>Best streak</span>
            </div>
            {s.elo !== null && (
              <div>
                <b>{Math.round(s.elo)}</b>
                <span>Elo</span>
              </div>
            )}
          </div>
          {q.data.games.length > 0 && (
            <label className="row" style={{ margin: 0 }}>
              Scope
              <select value={game} onChange={(e) => setGame(e.target.value)} style={{ width: 'auto' }}>
                <option value="">Lifetime (all games)</option>
                {q.data.games.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <p className="tiny muted">Statistics count matches (not individual games). Abandoned matches are excluded; forfeits count in the record but not in Elo. Elo is calculated per game from the full history.</p>
        <div className="grid grid-main">
          <div className="stack">
            {p.bio && (
              <section className="plate">
                <SectionTitle as="h3">Biography</SectionTitle>
                <Markdown text={p.bio} />
              </section>
            )}
            <section className="plate">
              <SectionTitle as="h3" right={<FormGuide form={s.form} />}>Match history</SectionTitle>
              {!q.data.matches.length && <p className="muted">No matches yet.</p>}
              <table className="data">
                <tbody>
                  {q.data.matches.map((m) => (
                    <tr key={m.id}>
                      <td style={{ width: 30 }}>{m.result && <span className={`res ${m.result}`}>{m.result}</span>}</td>
                      <td>
                        <Link to={`/matches/${m.id}`}>vs {m.opp_name}</Link>
                        <div className="tiny muted">
                          {m.tournament_name} · {m.round_label}
                        </div>
                      </td>
                      <td className="small muted hide-mobile">{[m.my_faction_name, m.hero_name, m.map_name].filter(Boolean).join(' · ')}</td>
                      <td className="small muted">{fmtDate(m.completed_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
            {(q.data.showcase.length > 0 || p.isSelf) && (
              <section className="plate">
                <SectionTitle as="h3">Army showcase</SectionTitle>
                <Gallery items={q.data.showcase.filter((x) => x.category === 'image')} onChanged={q.reload} canManage={() => p.isSelf} />
                {q.data.showcase
                  .filter((x) => x.category !== 'image')
                  .map((f) => (
                    <div key={f.id}>
                      <a href={`${mediaUrl(f.id, 'original')}?download=1`}>
                        <Icon name="download" size={14} /> {f.original_filename}
                      </a>
                    </div>
                  ))}
                {p.isSelf && (
                  <div style={{ marginTop: '0.75rem' }}>
                    <Uploader entityType="player" entityId={p.id} role="showcase" accept="image/*,.json,.txt,.pdf,.xml,.zip" label="Add to showcase" compact pasteTarget={false} onDone={() => q.reload()} />
                    <p className="tiny muted">Screenshots of your army, plus paint-scheme or army configuration files.</p>
                  </div>
                )}
              </section>
            )}
            {q.data.gallery.length > 0 && (
              <section className="plate">
                <SectionTitle as="h3">Screenshots</SectionTitle>
                <Gallery items={q.data.gallery} style="grid" />
              </section>
            )}
          </div>
          <aside className="stack">
            {q.data.achievements.length > 0 && (
              <section className="plate">
                <SectionTitle as="h3">Honours</SectionTitle>
                <div className="stack-sm">
                  {q.data.achievements.map((a, i) => (
                    <div key={i} className="row nowrap">
                      <span className="badge solid">
                        <Icon name={a.key === 'champion' ? 'crown' : 'star'} size={12} />
                      </span>
                      <span>
                        <strong>{a.name}</strong> <span className="small muted">— {a.detail}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}
            <section className="plate">
              <SectionTitle as="h3">Tournaments</SectionTitle>
              {q.data.tournaments.map((t) => (
                <div key={t.id} className="row between" style={{ padding: '0.35rem 0', borderBottom: '1px solid var(--line-soft)' }}>
                  <span>
                    <Link to={`/t/${t.slug}`}>{t.name}</Link>
                    <div className="tiny muted">
                      {t.faction} {t.army_name ? `· ${t.army_name}` : ''}
                    </div>
                  </span>
                  <span>{t.place ? <span className="badge gold">{t.place}</span> : t.leaguePosition ? <span className="badge">League #{t.leaguePosition}</span> : null}</span>
                </div>
              ))}
            </section>
            <section className="plate stack">
              <RecTable title="By faction" rows={s.byFaction} />
              <RecTable title="By commander" rows={s.byHero} />
              <RecTable title="By map" rows={s.byMap} />
              <RecTable title="Head-to-head" rows={s.byOpponent} />
            </section>
            {Object.keys(p.social_links ?? {}).length > 0 && (
              <section className="plate">
                <SectionTitle as="h3">Links</SectionTitle>
                {Object.entries(p.social_links).map(([k, v]) => (
                  <div key={k}>
                    <a href={v} target="_blank" rel="noopener noreferrer nofollow">
                      {k}
                    </a>
                  </div>
                ))}
              </section>
            )}
          </aside>
        </div>
      </div>
      {crop && (
        <ImageCropper
          title={`${p.display_name}'s portrait`}
          aspect={1}
          outW={512}
          onCancel={() => setCrop(false)}
          onSave={async (blob, w, h) => {
            try {
              await uploadBlob(blob, 'avatar.webp', 'player', p.id, 'avatar', w, h);
              toast('Portrait updated');
              setCrop(false);
              q.reload();
            } catch (e) {
              toast((e as Error).message, 'error');
            }
          }}
        />
      )}
    </>
  );
}
