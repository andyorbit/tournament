import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useApp } from '../lib/app';
import { useApi, mediaUrl, api } from '../lib/api';
import { capacity } from '../../shared/invites';
import type { Match, Participant, TournamentDetail, TournamentSummary } from '../lib/types';
import { Avatar, Countdown, Crumbs, Empty, ErrorState, Loading, Markdown, MatchCard, PartAvatar, SectionTitle, Sigil, StatusBadge, statusLabel, When } from '../components/ui';
import { Bracket, heroArt, StandingsTable, TournamentProgress, useTournament } from './tournamentShared';
import { computeStandings } from '../../shared/engine/standings';
import type { LeagueStageConfig, Outcome } from '../../shared/engine/types';
import { fmtDate, fmtDateTime, fmtTime, tzAbbr } from '../lib/format';
import { ActivityFeed } from './Community';
import { artUrl } from '../lib/theme';

export function TournamentList() {
  const { data, error, loading, reload } = useApi<{ tournaments: TournamentSummary[] }>('/api/tournaments');
  const { isRole } = useApp();
  if (loading) return <Loading />;
  if (error) return <ErrorState error={error} retry={reload} />;
  const groups: [string, TournamentSummary[]][] = [
    ['In progress', data!.tournaments.filter((t) => ['active', 'paused', 'scheduled', 'registration_open', 'registration_closed'].includes(t.status) && !t.isSandbox)],
    ['Completed', data!.tournaments.filter((t) => ['completed', 'archived'].includes(t.status) && !t.isSandbox)],
    ['Drafts & sandboxes', data!.tournaments.filter((t) => t.status === 'draft' || t.isSandbox || t.status === 'cancelled')],
  ];
  return (
    <div className="shell page stack">
      <div className="row between">
        <h1 style={{ margin: 0 }}>Tournaments</h1>
        {isRole('admin') && (
          <Link className="btn primary" to="/admin/tournaments/new">
            Create tournament
          </Link>
        )}
      </div>
      {!data!.tournaments.length && <Empty title="No tournaments yet">{isRole('admin') ? <Link to="/admin/tournaments/new">Create the first one</Link> : 'Check back soon.'}</Empty>}
      {groups
        .filter(([, list]) => list.length)
        .map(([title, list]) => (
          <section key={title}>
            <SectionTitle>{title}</SectionTitle>
            <div className="grid grid-cards">
              {list.map((t) => (
                <Link key={t.id} to={`/t/${t.slug}`} className="cover-card" style={{ aspectRatio: '16/8' }}>
                  <div className="art" style={{ backgroundImage: `url(${t.heroMediaId ? mediaUrl(t.heroMediaId) : artUrl(t.theme?.heroArt ?? (t.status === 'completed' ? 'art:victory' : 'art:battlefield'))})` }} />
                  <div className="ov" />
                  <div className="txt">
                    <div className="row" style={{ gap: 6, marginBottom: 4 }}>
                      <span className={`badge ${t.status === 'active' ? 'live' : t.status === 'completed' ? 'gold' : ''}`}>{statusLabel(t.status)}</span>
                      {t.isSandbox && <span className="badge warn">Sandbox</span>}
                    </div>
                    <div className="t">{t.name}</div>
                    <div className="small muted">
                      {t.gameName} · {t.participantCount} players · {t.played}/{t.totalMatches} matches
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          </section>
        ))}
    </div>
  );
}

function Hero({ d, small }: { d: TournamentDetail; small?: boolean }) {
  const { site } = useApp();
  const t = d.tournament;
  const champ = t.championParticipantId ? d.participants.find((p) => p.id === t.championParticipantId) : null;
  return (
    <section className={`hero ${small ? 'small' : ''}`}>
      <div className="art" style={{ backgroundImage: `url(${heroArt(d, site?.theme.heroArt)})` }} role="img" aria-label="Tournament artwork" />
      <div className="shell">
        <div className="kicker">
          <span>{d.game?.name}</span>
          <span className={`badge ${t.status === 'active' ? 'live' : t.status === 'completed' ? 'gold' : ''}`}>{statusLabel(t.status)}</span>
          {t.isSandbox && <span className="badge warn">Simulation sandbox</span>}
        </div>
        <h1>{t.name}</h1>
        {!small && t.description && <p className="lede">{t.description}</p>}
        {!small && (
          <div className="stat-strip">
            <div>
              <b>{d.participants.filter((p) => p.status === 'active').length}</b>
              <span>{d.tournament.config.teamSize > 1 ? 'Teams' : 'Commanders'}</span>
            </div>
            <div>
              <b>{d.matches.filter((m) => m.status === 'completed').length}</b>
              <span>Battles fought</span>
            </div>
            <div>
              <b>{d.matches.filter((m) => !['completed', 'cancelled', 'bye'].includes(m.status)).length}</b>
              <span>Remaining</span>
            </div>
            {champ && (
              <div>
                <b className="gold">{champ.display_name}</b>
                <span>Champion</span>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

export function TournamentHome() {
  const { slug } = useParams();
  const { data: d, error, loading, reload, byId } = useTournament(slug, 30000);
  const feed = useApi<{ activity: unknown[] }>(d ? `/api/activity?tournament=${d.tournament.id}` : null);
  const shots = useApi<{ matches: { id: string; cover: string | null; a_name: string; b_name: string }[] }>(d ? `/api/archive?tournament=${d.tournament.id}` : null);
  if (loading) return <Loading />;
  if (error || !d) return <ErrorState error={error} retry={reload} />;
  const live = d.matches.filter((m) => m.status === 'in_progress');
  const upcoming = d.matches.filter((m) => ['pending', 'scheduled'].includes(m.status) && m.participant_a && m.participant_b).sort((a, b) => (a.scheduled_at ?? '9').localeCompare(b.scheduled_at ?? '9') || a.round - b.round);
  const recent = d.matches.filter((m) => m.status === 'completed').sort((a, b) => (b.completed_at ?? '').localeCompare(a.completed_at ?? '')).slice(0, 6);
  const featured = live[0] ?? upcoming.find((m) => m.bracket_key === 'F') ?? upcoming.find((m) => m.scheduled_at) ?? upcoming[0];
  const champ = d.tournament.championParticipantId ? byId.get(d.tournament.championParticipantId) : null;
  const covers = (shots.data?.matches ?? []).filter((m) => m.cover).slice(0, 6);
  return (
    <>
      <Hero d={d} />
      <div className="shell page stack">
        {d.tournament.isSandbox && <div className="sim-banner">Simulation sandbox — results here never affect real standings and no notifications are sent.</div>}
        {d.tournament.status === 'registration_open' ? <JoinPanel d={d} onJoined={reload} /> : <TournamentProgress d={d} />}
        {d.tournament.status !== 'registration_open' && d.lateEntry?.open && (d.lateEntry.selfJoin || d.myInvite === 'invited') && !d.participants.some((p) => p.isMe && p.status === 'active') && <JoinPanel d={d} onJoined={reload} late />}
        {d.tournament.config.teamSize > 1 && <MyTeamPanel d={d} onChanged={reload} />}
        {champ && <ChampionBanner p={champ} d={d} />}
        {featured && <FeaturedMatch m={featured} byId={byId} d={d} />}
        <div className="grid grid-main">
          <div className="stack">
            {d.standings && (
              <section className="plate">
                <SectionTitle right={<Link to={`/t/${d.tournament.slug}/standings`} className="small">Full table →</Link>}>Standings</SectionTitle>
                <StandingsTable rows={d.standings.rows} byId={byId} qualifyCount={d.standings.qualifyCount} compact />
              </section>
            )}
            <section className="plate">
              <SectionTitle as="h3">Recent results</SectionTitle>
              {recent.length ? (
                <div className="mlist">
                  {recent.map((m) => (
                    <MatchCard key={m.id} m={m} byId={byId} />
                  ))}
                </div>
              ) : (
                <p className="muted small">No results yet.</p>
              )}
            </section>
            {d.bracket && d.matches.some((m) => m.bracket_key) && (
              <section className="plate">
                <SectionTitle right={<Link to={`/t/${d.tournament.slug}/playoffs`} className="small">Bracket →</Link>}>Playoffs</SectionTitle>
                <Bracket d={d} byId={byId} />
              </section>
            )}
            {covers.length > 0 && (
              <section>
                <SectionTitle>Featured battles</SectionTitle>
                <div className="cards-strip">
                  {covers.map((m) => (
                    <Link key={m.id} to={`/matches/${m.id}`} className="cover-card">
                      <img src={mediaUrl(m.cover, 'medium')!} alt={`${m.a_name} vs ${m.b_name}`} loading="lazy" />
                      <div className="ov" />
                      <div className="txt">
                        <div className="t">
                          {m.a_name} vs {m.b_name}
                        </div>
                      </div>
                    </Link>
                  ))}
                </div>
              </section>
            )}
          </div>
          <aside className="stack">
            {live.length > 0 && (
              <section className="plate accent">
                <SectionTitle as="h3" right={<Link to={`/t/${d.tournament.slug}/live`} className="small">Live Centre →</Link>}>Live now</SectionTitle>
                <div className="mlist">
                  {live.map((m) => (
                    <MatchCard key={m.id} m={m} byId={byId} />
                  ))}
                </div>
              </section>
            )}
            <section className="plate">
              <SectionTitle as="h3" right={<Link to={`/t/${d.tournament.slug}/fixtures`} className="small">All →</Link>}>Upcoming</SectionTitle>
              {upcoming.length ? (
                <div className="mlist">
                  {upcoming.slice(0, 6).map((m) => (
                    <MatchCard key={m.id} m={m} byId={byId} />
                  ))}
                </div>
              ) : (
                <p className="muted small">No upcoming fixtures.</p>
              )}
            </section>

            {(d.tournament.discord.guildUrl || d.tournament.discord.rooms.some((r) => r.url)) && (
              <section className="plate">
                <SectionTitle as="h3">Discord</SectionTitle>
                <div className="stack-sm">
                  {d.tournament.discord.guildUrl && (
                    <a className="btn block" href={d.tournament.discord.guildUrl} target="_blank" rel="noopener noreferrer">
                      Open the server
                    </a>
                  )}
                  {d.tournament.discord.rooms
                    .filter((r) => r.url)
                    .map((r) => (
                      <a key={r.name} className="btn sm block" href={r.url} target="_blank" rel="noopener noreferrer">
                        {r.name}
                      </a>
                    ))}
                </div>
              </section>
            )}
            <section className="plate">
              <SectionTitle as="h3">Activity</SectionTitle>
              {feed.data ? <ActivityFeed items={(feed.data.activity as never[]).slice(0, 8)} compact /> : <Loading />}
            </section>
          </aside>
        </div>
      </div>
    </>
  );
}

function ChampionBanner({ p, d }: { p: Participant; d: TournamentDetail }) {
  const { site } = useApp();
  const final = d.matches.find((m) => m.bracket_key === 'F');
  return (
    <section className="plate champion" style={{ padding: '1.5rem 2rem' }}>
      <div className="bgart" style={{ backgroundImage: `url(${artUrl(site?.theme.victoryArt ?? 'art:victory')})` }} />
      <img className="trophy" src={artUrl(site?.theme.trophyArt ?? 'art:trophy')} alt="" />
      <div>
        <div className="ui gold">Champion of {d.tournament.name}</div>
        <div className="row" style={{ marginTop: 8 }}>
          <PartAvatar p={p} size={64} />
          <div>
            <h2 style={{ margin: 0, fontSize: '2rem' }}>{p.display_name}</h2>
            <div className="row small muted">
              <Sigil preset={p.faction_preset} colour={p.faction_colour} size={18} /> {p.faction_name} {p.army_name ? `· ${p.army_name}` : ''}
            </div>
          </div>
        </div>
        {final && (
          <Link to={`/matches/${final.id}`} className="small">
            Read the Grand Final battle report →
          </Link>
        )}
      </div>
    </section>
  );
}

function FeaturedMatch({ m, byId, d }: { m: Match; byId: Map<string, Participant>; d: TournamentDetail }) {
  const a = m.participant_a ? byId.get(m.participant_a) : null;
  const b = m.participant_b ? byId.get(m.participant_b) : null;
  return (
    <Link to={`/matches/${m.id}`} className="plate flush" style={{ display: 'block', color: 'var(--text)', textDecoration: 'none' }} aria-label={`Featured match: ${a?.display_name} versus ${b?.display_name}`}>
      <div className="row between" style={{ padding: '0.8rem 1.25rem 0', gap: '0.5rem' }}>
        <span className="ui small gold">{m.status === 'in_progress' ? 'Battle underway' : m.bracket_key === 'F' ? 'The Grand Final' : 'Next featured battle'}</span>
        <span className="row small muted">
          <StatusBadge m={m} /> {m.round_label} {m.room ? `· ${m.room}` : ''}
        </span>
      </div>
      <div className="versus big" style={{ ['--ca' as string]: a?.faction_colour ?? '#445', ['--cb' as string]: b?.faction_colour ?? '#544' }}>
        <div className="side a">
          <PartAvatar p={a} size={96} />
          <div style={{ minWidth: 0 }}>
            <div className="pname">{a?.display_name ?? 'TBD'}</div>
            <div className="meta">
              <Sigil preset={a?.faction_preset} colour={a?.faction_colour} size={16} /> {a?.faction_name}
            </div>
          </div>
        </div>
        <div className="center">
          <div className="vs">VS</div>
          {m.scheduled_at && m.status !== 'in_progress' && (
            <div className="small muted" style={{ marginTop: 6 }}>
              {fmtDate(m.scheduled_at)} · {fmtTime(m.scheduled_at)} {tzAbbr()}
              <div style={{ marginTop: 6 }}>
                <Countdown to={m.scheduled_at} />
              </div>
            </div>
          )}
        </div>
        <div className="side b">
          <PartAvatar p={b} size={96} />
          <div style={{ minWidth: 0 }}>
            <div className="pname">{b?.display_name ?? 'TBD'}</div>
            <div className="meta">
              {b?.faction_name} <Sigil preset={b?.faction_preset} colour={b?.faction_colour} size={16} />
            </div>
          </div>
        </div>
      </div>
      <span className="sr-only">{d.tournament.name}</span>
    </Link>
  );
}

export function Standings() {
  const { slug } = useParams();
  const { data: d, error, loading, reload, byId } = useTournament(slug, 60000);
  const [whatIf, setWhatIf] = useState(false);
  if (loading) return <Loading />;
  if (error || !d) return <ErrorState error={error} retry={reload} />;
  return (
    <>
      <Hero d={d} small />
      <div className="shell page stack">
        <Crumbs items={[{ to: '/tournaments', label: 'Tournaments' }, { to: `/t/${d.tournament.slug}`, label: d.tournament.name }, { label: 'Standings' }]} />
        {!d.standings ? (
          <Empty title="This tournament has no league stage" />
        ) : (
          <>
            <section className="plate">
              <SectionTitle right={<a className="btn sm" href={`/api/tournaments/${d.tournament.id}/export/standings.csv`}>Export CSV</a>}>League table</SectionTitle>
              <StandingsTable rows={d.standings.rows} byId={byId} qualifyCount={d.standings.qualifyCount} sortable />
              <p className="small muted" style={{ marginTop: '0.75rem' }}>
                Top {d.standings.qualifyCount} qualify. Ties are separated by: {(d.stages.find((s) => s.type === 'round_robin')?.config as unknown as LeagueStageConfig)?.tiebreakers.map((t) => t.replace(/_/g, ' ')).join(' → ') || 'points only'}. Unresolved ties are shown with “=” and decided by the organiser — never alphabetically.
              </p>
              {d.adjustments.length > 0 && (
                <div className="small">
                  <strong>Point adjustments:</strong>{' '}
                  {d.adjustments.map((a) => (
                    <span key={a.id}>
                      {a.display_name} {a.points > 0 ? '+' : ''}
                      {a.points} ({a.reason}){' '}
                    </span>
                  ))}
                </div>
              )}
            </section>
            <button className="btn" onClick={() => setWhatIf((x) => !x)} aria-expanded={whatIf}>
              {whatIf ? 'Close what-if calculator' : 'What-if calculator'}
            </button>
            {whatIf && <WhatIf d={d} byId={byId} />}
          </>
        )}
      </div>
    </>
  );
}

/** Client-side simulation using the same engine as the server. Nothing is saved. */
function WhatIf({ d, byId }: { d: TournamentDetail; byId: Map<string, Participant> }) {
  const stage = d.stages.find((s) => s.type === 'round_robin')!;
  const cfg = stage.config as unknown as LeagueStageConfig;
  const remaining = d.matches.filter((m) => m.stage_id === stage.id && !['completed', 'cancelled'].includes(m.status) && m.participant_a && m.participant_b);
  const [picks, setPicks] = useState<Record<string, Outcome | ''>>({});
  const rows = useMemo(() => {
    const ms = d.matches
      .filter((m) => m.stage_id === stage.id)
      .map((m) => {
        const p = picks[m.id];
        const base = { id: m.id, a: m.participant_a, b: m.participant_b, status: m.status, outcome: m.outcome as Outcome | null, winner: m.winner, scoreA: m.score_a, scoreB: m.score_b, completedAt: m.completed_at };
        return p ? { ...base, status: 'completed' as const, outcome: p, winner: p === 'a_win' ? m.participant_a : p === 'b_win' ? m.participant_b : null, completedAt: '9999' } : base;
      });
    return computeStandings(d.participants.filter((p) => p.status === 'active').map((p) => p.id), ms, cfg, d.adjustments.map((a) => ({ participantId: a.participant_id, points: a.points })), (id) => byId.get(id)?.display_name ?? id);
  }, [picks, d, stage.id, cfg, byId]);
  return (
    <section className="plate" aria-label="What-if calculator">
      <div className="sim-banner" style={{ marginBottom: '1rem' }}>
        Simulation — not real results
      </div>
      {!remaining.length ? (
        <p className="muted">All league matches are complete.</p>
      ) : (
        <div className="grid grid-main">
          <div className="mlist">
            {remaining.map((m) => (
              <div key={m.id} className="row between" style={{ padding: '0.4rem 0', borderBottom: '1px solid var(--line-soft)' }}>
                <span className="small">
                  {byId.get(m.participant_a!)?.display_name} vs {byId.get(m.participant_b!)?.display_name}
                </span>
                <div className="segmented" role="group" aria-label="Simulated outcome">
                  {(
                    [
                      ['a_win', byId.get(m.participant_a!)?.display_name?.slice(0, 10) ?? 'A'],
                      ['draw', 'Draw'],
                      ['b_win', byId.get(m.participant_b!)?.display_name?.slice(0, 10) ?? 'B'],
                    ] as const
                  ).map(([v, l]) => (
                    <button key={v} aria-pressed={picks[m.id] === v} onClick={() => setPicks((p) => ({ ...p, [m.id]: p[m.id] === v ? '' : v }))}>
                      {l}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            <button className="btn sm ghost" onClick={() => setPicks({})}>
              Reset simulation
            </button>
          </div>
          <StandingsTable rows={rows} byId={byId} qualifyCount={cfg.qualifyCount} compact simulated />
        </div>
      )}
    </section>
  );
}

export function Fixtures() {
  const { slug } = useParams();
  const { data: d, error, loading, reload, byId } = useTournament(slug, 60000);
  const [view, setView] = useState<'list' | 'calendar'>('list');
  const [filter, setFilter] = useState<'all' | 'mine' | 'open' | 'done'>('all');
  if (loading) return <Loading />;
  if (error || !d) return <ErrorState error={error} retry={reload} />;
  const matches = d.matches.filter((m) => {
    const mine = (m.participant_a && byId.get(m.participant_a)?.isMe) || (m.participant_b && byId.get(m.participant_b)?.isMe);
    if (filter === 'mine' && !mine) return false;
    if (filter === 'open' && ['completed', 'cancelled', 'bye'].includes(m.status)) return false;
    if (filter === 'done' && m.status !== 'completed') return false;
    return true;
  });
  const groups = new Map<string, Match[]>();
  for (const m of matches) {
    const stage = d.stages.find((s) => s.id === m.stage_id);
    const flat = stage?.type === 'round_robin' && (stage.config as { flat?: boolean }).flat;
    const k = flat
      ? `${stage?.name ?? ''} · ${m.status === 'completed' ? 'Played' : 'Open — play whenever you are both free'}`
      : `${stage?.name ?? ''} · ${m.bracket_key ? m.round_label?.replace(/ \(.*\)| \d+$/g, '') : m.round_label ?? `Round ${m.round}`}`;
    groups.set(k, [...(groups.get(k) ?? []), m]);
  }
  return (
    <>
      <Hero d={d} small />
      <div className="shell page stack">
        <Crumbs items={[{ to: '/tournaments', label: 'Tournaments' }, { to: `/t/${d.tournament.slug}`, label: d.tournament.name }, { label: 'Fixtures' }]} />
        <div className="row between">
          <div className="segmented" role="group" aria-label="Filter">
            {(['all', 'mine', 'open', 'done'] as const).map((f) => (
              <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                {{ all: 'All', mine: 'Mine', open: 'To play', done: 'Played' }[f]}
              </button>
            ))}
          </div>
          <div className="row">
            <div className="segmented" role="group" aria-label="View">
              <button aria-pressed={view === 'list'} onClick={() => setView('list')}>
                List
              </button>
              <button aria-pressed={view === 'calendar'} onClick={() => setView('calendar')}>
                Calendar
              </button>
            </div>
            <a className="btn sm" href={`/api/tournaments/${d.tournament.id}/export/fixtures.csv`}>
              CSV
            </a>
          </div>
        </div>
        <p className="small muted">Times shown in {tzAbbr()}. Matches can be played early — just agree a time and report the result.</p>
        {!matches.length && <Empty title="No fixtures match this filter" />}
        {view === 'list' ? (
          <div className="grid grid-2">
            {[...groups.entries()].map(([k, ms]) => (
              <section key={k} className="plate tight">
                <h3 className="ui small muted">{k}</h3>
                <div className="mlist">
                  {ms.map((m) => (
                    <MatchCard key={m.id} m={m} byId={byId} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        ) : (
          <FixtureCalendar matches={matches} byId={byId} onChanged={reload} />
        )}
      </div>
    </>
  );
}

/** Month calendar. Moderators can drag a fixture onto another day (time of day is kept). */
export function FixtureCalendar({ matches, byId, onChanged }: { matches: Match[]; byId: Map<string, Participant>; onChanged: () => void }) {
  const { isRole, toast } = useApp();
  const first = matches.filter((m) => m.scheduled_at).sort((a, b) => a.scheduled_at!.localeCompare(b.scheduled_at!))[0];
  const [month, setMonth] = useState(() => {
    const d = first ? new Date(first.scheduled_at!) : new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const start = new Date(month);
  start.setDate(1 - ((start.getDay() + 6) % 7));
  const days = Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const byDay = new Map<string, Match[]>();
  for (const m of matches.filter((x) => x.scheduled_at)) {
    const k = new Date(m.scheduled_at!).toLocaleDateString('en-CA', { timeZone: undefined });
    byDay.set(k, [...(byDay.get(k) ?? []), m]);
  }
  const unscheduled = matches.filter((m) => !m.scheduled_at && !['completed', 'cancelled', 'bye'].includes(m.status));
  const canDrag = isRole('moderator');
  const move = async (id: string, day: string) => {
    const m = matches.find((x) => x.id === id)!;
    const old = m.scheduled_at ? new Date(m.scheduled_at) : null;
    const [y, mo, dd] = day.split('-').map(Number);
    const at = new Date(y, mo - 1, dd, old?.getHours() ?? 21, old?.getMinutes() ?? 0);
    try {
      await api(`/api/matches/${id}/schedule`, { body: { at: at.toISOString(), confirmed: true } });
      toast('Fixture moved');
      onChanged();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  const label = (m: Match) => `${fmtTime(m.scheduled_at)} ${byId.get(m.participant_a ?? '')?.display_name ?? 'TBD'} v ${byId.get(m.participant_b ?? '')?.display_name ?? 'TBD'}`;
  return (
    <section className="plate">
      <div className="row between" style={{ marginBottom: '0.75rem' }}>
        <button className="btn sm" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} aria-label="Previous month">
          ‹
        </button>
        <h2 style={{ margin: 0 }}>{month.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</h2>
        <button className="btn sm" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} aria-label="Next month">
          ›
        </button>
      </div>
      <div className="calendar-grid" role="grid" aria-label="Fixture calendar">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
          <div key={d} className="ui tiny muted center">
            {d}
          </div>
        ))}
        {days.map((d) => {
          const k = key(d);
          const today = k === key(new Date());
          return (
            <div
              key={k}
              className={`cal-day ${today ? 'today' : ''} ${over === k ? 'drop' : ''}`}
              style={{ opacity: d.getMonth() === month.getMonth() ? 1 : 0.4 }}
              onDragOver={(e) => {
                if (!canDrag) return;
                e.preventDefault();
                setOver(k);
              }}
              onDragLeave={() => setOver(null)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(null);
                if (dragId) void move(dragId, k);
              }}
            >
              <div className="d">{d.getDate()}</div>
              {(byDay.get(k) ?? []).map((m) => (
                <Link key={m.id} to={`/matches/${m.id}`} className="ev" draggable={canDrag && m.status !== 'completed'} onDragStart={() => setDragId(m.id)} title={label(m)}>
                  {m.status === 'completed' ? '✓ ' : ''}
                  {label(m)}
                </Link>
              ))}
            </div>
          );
        })}
      </div>
      {unscheduled.length > 0 && (
        <div style={{ marginTop: '1rem' }}>
          <h3 className="ui small muted">Unscheduled — play any time</h3>
          <div className="row">
            {unscheduled.map((m) => (
              <Link key={m.id} to={`/matches/${m.id}`} className="badge" draggable={canDrag} onDragStart={() => setDragId(m.id)}>
                {byId.get(m.participant_a ?? '')?.display_name} v {byId.get(m.participant_b ?? '')?.display_name}
              </Link>
            ))}
          </div>
          {canDrag && <p className="tiny muted">Drag a fixture onto a day to schedule it (moderators). Or open the match to set an exact time.</p>}
        </div>
      )}
    </section>
  );
}

export function Playoffs() {
  const { slug } = useParams();
  const { data: d, error, loading, reload, byId } = useTournament(slug, 60000);
  if (loading) return <Loading />;
  if (error || !d) return <ErrorState error={error} retry={reload} />;
  const generated = d.matches.some((m) => m.bracket_key);
  const cfg = d.bracket?.cfg;
  return (
    <>
      <Hero d={d} small />
      <div className="shell page stack">
        <Crumbs items={[{ to: '/tournaments', label: 'Tournaments' }, { to: `/t/${d.tournament.slug}`, label: d.tournament.name }, { label: 'Playoffs' }]} />
        {!d.bracket ? (
          <Empty title="No playoff stage in this tournament" />
        ) : (
          <section className="plate">
            <SectionTitle>{generated ? 'Playoff bracket' : 'Bracket preview'}</SectionTitle>
            {!generated && <div className="notice small" style={{ marginBottom: '1rem' }}>The bracket fills in automatically once the league is complete. Placeholders show where each qualifier will go.</div>}
            <Bracket d={d} byId={byId} />
            {cfg && (
              <p className="small muted" style={{ marginTop: '1rem' }}>
                {cfg.format === 'wildcard_six' && (
                  <>
                    Quarter-finals 1v6, 2v5, 3v4. {cfg.wildcardCriterion === 'best_ranked_loser' ? 'The highest league-ranked eliminated player returns as the wildcard.' : `Wildcard: ${cfg.wildcardCriterion.replace(/_/g, ' ')}.`}{' '}
                    {cfg.semiPairing === 'top_vs_wildcard' ? 'The top-ranked winner faces the wildcard; the other two winners meet.' : `Semi-final pairing: ${cfg.semiPairing}.`}
                  </>
                )}
                {cfg.format === 'top_two_bye' && 'The top two league finishers wait in the semi-finals; 3v6 and 4v5 play qualifiers.'} Knockout draws are never decided by time alone — {cfg.drawResolution === 'rematch' ? 'the game is replayed.' : cfg.drawResolution === 'score' ? 'the higher valid in-game score wins.' : 'a moderator decides.'}
              </p>
            )}
          </section>
        )}
      </div>
    </>
  );
}

export function Rules() {
  const { slug } = useParams();
  const { data: d, error, loading, reload } = useTournament(slug);
  const hist = useApi<{ versions: { version: number; applies: string; note: string | null; created_at: string }[] }>(d ? `/api/tournaments/${d.tournament.id}/rules/history` : null);
  if (loading) return <Loading />;
  if (error || !d) return <ErrorState error={error} retry={reload} />;
  const c = d.tournament.config;
  const league = c.stages.find((s) => s.type === 'round_robin') as LeagueStageConfig | undefined;
  return (
    <>
      <Hero d={d} small />
      <div className="shell page stack" style={{ maxWidth: 1100 }}>
        <Crumbs items={[{ to: `/t/${d.tournament.slug}`, label: d.tournament.name }, { label: 'Rules' }]} />
        <section className="plate">
          <SectionTitle right={<span className="badge">Version {d.tournament.rulesVersion}</span>}>Rules of engagement</SectionTitle>
          <div className="grid grid-2">
            <div className="stack-sm">
              <h3>Format</h3>
              <ul>
                <li>{c.matchType} matches · up to {c.concurrency} at the same time</li>
                {c.stages.map((s) => (
                  <li key={s.key}>
                    <strong>{s.name}:</strong>{' '}
                    {s.type === 'round_robin'
                      ? `${s.encounters === 1 ? 'Single' : s.encounters === 2 ? 'Double' : `${s.encounters}×`} round robin, best of ${s.bestOf}. Win ${s.scoring.win} · Draw ${s.scoring.draw} · Loss ${s.scoring.loss}. ${s.qualifyCount} qualify.`
                      : `${s.format === 'wildcard_six' ? 'Six-player playoffs with a wildcard' : s.format === 'top_two_bye' ? 'Six-player playoffs, top two receive byes' : 'Single elimination'}. Semi-finals best of ${s.semiBestOf}, final best of ${s.finalBestOf}.`}
                  </li>
                ))}
                {league && <li>League games: {league.maxDurationMinutes}-minute limit{league.timeLimitIsDraw ? ', reaching it without a winner is a draw' : ''}.</li>}
                <li>Factions {c.factionLock ? 'are locked for the whole tournament' : 'may change between matches'}; heroes {c.heroLock ? 'are locked' : 'may change between matches'}.</li>
                <li>
                  Preferred hours: {c.schedule.start}–{c.schedule.end} ({c.schedule.timezone}).
                </li>
              </ul>
            </div>
            <div className="stack-sm">
              <h3>Policies</h3>
              {Object.entries(c.policies).map(([k, v]) => (
                <div key={k}>
                  <div className="ui small gold">{k.replace(/([A-Z])/g, ' $1')}</div>
                  <Markdown text={v} />
                </div>
              ))}
            </div>
          </div>
        </section>
        {hist.data && hist.data.versions.length > 1 && (
          <section className="plate">
            <SectionTitle as="h3">Rule history</SectionTitle>
            <ul>
              {hist.data.versions.map((v) => (
                <li key={v.version}>
                  Version {v.version} · {fmtDateTime(v.created_at)} · {v.applies === 'retrospective' ? 'applied to all matches' : 'future matches'} {v.note ? `— ${v.note}` : ''} <When iso={v.created_at} />
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}

/** Sign-up panel shown while registration is open, or for late entry while the league is under way. */
/** The answer to an organiser's invitation. Accepting is the join button of the panel itself. */
function InviteAnswer({ d, onDone }: { d: TournamentDetail; onDone: () => void }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  if (d.participants.some((p) => p.isMe && p.status === 'active')) return null;
  if (d.myInvite === 'declined') return <div className="notice" style={{ marginBottom: '0.75rem' }}>You declined this invitation. Changed your mind? You can still join below while there's room.</div>;
  if (d.myInvite !== 'invited') return null;
  return (
    <div className="notice row between" style={{ marginBottom: '0.75rem' }}>
      <span>
        <strong>You're invited.</strong> Join below to accept.
      </span>
      <button
        className="btn sm ghost"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await api(`/api/tournaments/${d.tournament.id}/decline`, { body: {} });
            toast('Invitation declined');
            onDone();
          } catch (e) {
            toast((e as Error).message, 'error');
          } finally {
            setBusy(false);
          }
        }}
      >
        Decline
      </button>
    </div>
  );
}

/** Shown in place of the join buttons until the player has a profile picture. */
function PortraitNeeded({ slug }: { slug: string }) {
  return (
    <div className="notice warn row between">
      <span>
        <strong>Add a profile picture to join.</strong> Every player in a tournament needs one.
      </span>
      <Link className="btn sm primary" to={`/profile?join=${encodeURIComponent(slug)}`}>
        Add my picture
      </Link>
    </div>
  );
}

function JoinPanel(props: { d: TournamentDetail; onJoined: () => void; late?: boolean }) {
  return props.d.tournament.config.teamSize > 1 ? <TeamJoinPanel {...props} /> : <SoloJoinPanel {...props} />;
}

/** 2v2 sign-up: pick a partner, optionally name the team. */
function TeamJoinPanel({ d, onJoined, late }: { d: TournamentDetail; onJoined: () => void; late?: boolean }) {
  const { me, toast } = useApp();
  const players = useApi<{ players: { id: string; display_name: string; avatar_media_id: string | null }[] }>('/api/players');
  const [partner, setPartner] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const entries = d.participants.filter((p) => p.status === 'active');
  const teams = entries.filter((p) => p.members?.length);
  // Players entered on their own (e.g. by invitation) who still need a partner.
  const waiting = entries.filter((p) => !p.members?.length);
  const myTeam = teams.find((p) => p.isMe);
  const iAmWaiting = waiting.some((p) => p.isMe);
  const taken = new Set(teams.flatMap((t) => (t.members ?? []).map((m) => m.player_id)));
  const myId = me?.user?.playerId;
  const canJoin = !!myId && me!.user!.role !== 'spectator';
  // Places are counted in people: a lone player takes half a team's place.
  const { left } = capacity(entries.map((p) => ({ isTeam: !!p.members?.length })), d.tournament.config.maxParticipants, d.tournament.config.teamSize);
  const full = left < 1 && !iAmWaiting;
  const joinAlone = async () => {
    setBusy(true);
    try {
      await api(`/api/tournaments/${d.tournament.id}/join`, { body: {} });
      toast("You're in, waiting for a partner");
      onJoined();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  if (late && (!canJoin || myTeam)) return null;
  const myPlayed = myTeam && d.matches.some((m) => (m.participant_a === myTeam.id || m.participant_b === myTeam.id) && m.status === 'completed');
  return (
    <section className="plate accent">
      <SectionTitle as="h3" right={<span className="badge gold">{teams.length} / {d.tournament.config.maxParticipants} teams</span>}>
        {late ? 'Late entry is open — find a partner' : 'Team sign-up is open — find a partner'}
      </SectionTitle>
      <InviteAnswer d={d} onDone={onJoined} />
      <div className="row" style={{ marginBottom: '0.75rem', gap: '1rem' }}>
        {teams.map((t) => (
          <span key={t.id} className="who">
            <PartAvatar p={t} size={48} /> <span>
              <strong>{t.display_name}</strong>
              {t.members && <span className="small muted" style={{ display: 'block' }}>{t.members.map((m) => m.display_name).join(' & ')}</span>}
            </span>
          </span>
        ))}
        {!teams.length && <span className="muted small">No teams yet — be the first pair.</span>}
      </div>
      {waiting.length > 0 && (
        <div className="row" style={{ marginBottom: '0.75rem', gap: '0.75rem' }}>
          <span className="ui small muted">Looking for a partner:</span>
          {waiting.map((p) => (
            <span key={p.id} className="who">
              <PartAvatar p={p} size={32} /> <span>{p.display_name}</span>
            </span>
          ))}
        </div>
      )}
      {iAmWaiting && !myTeam && <div className="notice" style={{ marginBottom: '0.75rem' }}>You're entered and <strong>waiting for a partner</strong>. Pick one below, or the organiser will pair you.</div>}
      {myTeam ? (
        <div className="row">
          <div className="notice" style={{ flex: 1 }}>You're in <strong>{myTeam.display_name}</strong>. Fixtures appear here once the organiser generates them.</div>
          {!myPlayed && (
            <button
              className="btn ghost sm"
              onClick={async () => {
                if (!window.confirm('Leave this tournament? Your partner stays in, waiting for a new partner.')) return;
                try {
                  await api(`/api/tournaments/${d.tournament.id}/teams/${myTeam.id}?leave=1`, { method: 'DELETE' });
                  toast('You left the team');
                  onJoined();
                } catch (e) {
                  toast((e as Error).message, 'error');
                }
              }}
            >
              Leave team
            </button>
          )}
        </div>
      ) : full ? (
        <div className="notice warn">All team places are taken.</div>
      ) : canJoin && !me!.user!.hasPortrait ? (
        <PortraitNeeded slug={d.tournament.slug} />
      ) : canJoin ? (
        <div className="row">
          <select value={partner} onChange={(e) => setPartner(e.target.value)} aria-label="Your partner" style={{ width: 'auto' }}>
            <option value="">Choose your partner…</option>
            {players.data?.players.filter((p) => p.id !== myId && !taken.has(p.id)).map((p) => (
              <option key={p.id} value={p.id}>{p.display_name}</option>
            ))}
          </select>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Team name (optional)" aria-label="Team name" style={{ width: 220 }} />
          <button
            className="btn primary"
            disabled={!partner || busy}
            onClick={async () => {
              setBusy(true);
              try {
                await api(`/api/tournaments/${d.tournament.id}/teams`, { body: { partnerId: partner, name: name || null } });
                toast('Team formed!');
                onJoined();
              } catch (e) {
                toast((e as Error).message, 'error');
              } finally {
                setBusy(false);
              }
            }}
          >
            Form team
          </button>
          {!iAmWaiting && (
            <>
              <span className="muted small">or</span>
              <button className="btn" disabled={busy} onClick={joinAlone}>
                Join without a partner
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="notice warn">{me?.user ? "Spectators can't join tournaments. Ask an organiser to make you a player." : 'Sign in to join.'}</div>
      )}
    </section>
  );
}

function SoloJoinPanel({ d, onJoined, late }: { d: TournamentDetail; onJoined: () => void; late?: boolean }) {
  const { me, toast } = useApp();
  const game = useApi<{ game: { factions: { id: string; name: string; status: string }[]; terminology: Record<string, string> } }>(`/api/games/${d.tournament.gameId}`);
  const [faction, setFaction] = useState('');
  const [busy, setBusy] = useState(false);
  const active = d.participants.filter((p) => p.status === 'active');
  const joined = d.participants.some((p) => p.isMe && p.status === 'active');
  const full = active.length >= d.tournament.config.maxParticipants;
  const canJoin = !!me?.user?.playerId && me.user.role !== 'spectator';
  if (late && !canJoin) return null;
  return (
    <section className="plate accent">
      <SectionTitle as="h3" right={<span className="badge gold">{active.length} / {d.tournament.config.maxParticipants} signed up</span>}>{late ? 'Late entry is open' : 'Registration is open'}</SectionTitle>
      <InviteAnswer d={d} onDone={onJoined} />
      {late && (
        <p className="small">
          The league is {d.lateEntry.percent}% played; late entry closes at {d.lateEntry.untilPercent}%. Joining now gives you {d.lateEntry.newMatches} matches to catch up on, and everyone else one extra match against you. Your matches are added to upcoming rounds without moving anyone's booked games.
        </p>
      )}
      <div className="row" style={{ marginBottom: '0.75rem' }}>
        {active.map((p) => (
          <span key={p.id} className="who">
            <Avatar mediaId={p.avatar_media_id} name={p.display_name} size={44} ring={p.faction_colour} /> {p.display_name}
          </span>
        ))}
        {!active.length && <span className="muted small">Nobody yet — be the first.</span>}
      </div>
      {joined ? (
        <div className="notice">You're in. Fixtures appear here once the organiser launches the tournament.</div>
      ) : full ? (
        <div className="notice warn">This tournament is full.</div>
      ) : canJoin && !me!.user!.hasPortrait ? (
        <PortraitNeeded slug={d.tournament.slug} />
      ) : canJoin ? (
        <div className="row">
          {!!game.data?.game.factions.length && (
            <select value={faction} onChange={(e) => setFaction(e.target.value)} aria-label="Your faction" style={{ width: 'auto' }}>
              <option value="">Choose your {(game.data.game.terminology.faction ?? 'faction').toLowerCase()} later</option>
              {game.data.game.factions.filter((f) => f.status === 'active').map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          )}
          <button
            className="btn primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await api(`/api/tournaments/${d.tournament.id}/join`, { body: { factionId: faction || null } });
                toast(late ? 'You have joined — your fixtures are on the Fixtures page' : 'You have joined the tournament');
                onJoined();
              } catch (e) {
                toast((e as Error).message, 'error');
              } finally {
                setBusy(false);
              }
            }}
          >
            {d.myInvite === 'invited' ? 'Accept and join' : 'Join this tournament'}
          </button>
        </div>
      ) : (
        <div className="notice warn">{me?.user ? "Spectators can't join tournaments. Ask an organiser to make you a player." : 'Sign in to join.'}</div>
      )}
    </section>
  );
}

/** 2v2: your team, and each partner's own faction (choose, then lock in). */
function MyTeamPanel({ d, onChanged }: { d: TournamentDetail; onChanged: () => void }) {
  const { me, toast } = useApp();
  const game = useApi<{ game: { factions: { id: string; name: string; status: string; colour: string | null; icon_preset: string | null; icon_media_id: string | null }[]; terminology: Record<string, string> } }>(d.game ? `/api/games/${d.game.id}` : null);
  const [busy, setBusy] = useState(false);
  const team = d.participants.find((p) => p.isMe && p.status === 'active' && p.members?.length);
  if (!team) return null;
  const myId = me?.user?.playerId;
  const factions = game.data?.game.factions.filter((f) => f.status === 'active') ?? [];
  const term = game.data?.game.terminology.faction ?? 'Faction';
  const save = async (factionId: string | null, lock?: boolean) => {
    setBusy(true);
    try {
      await api(`/api/tournaments/${d.tournament.id}/teams/${team.id}/faction`, { method: 'PUT', body: { playerId: myId, factionId, lock } });
      toast(lock ? `${term} locked in` : `${term} saved`);
      onChanged();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="plate accent">
      <SectionTitle as="h3" right={<Link className="btn sm" to={`/t/${d.tournament.slug}/draw`}>Team draw</Link>}>
        Your team: {team.display_name}
      </SectionTitle>
      <div className="grid grid-2">
        {team.members!.map((m) => {
          const mine = m.player_id === myId;
          const f = factions.find((x) => x.id === m.chosen_faction_id);
          return (
            <div key={m.player_id} className="plate tight row" style={{ gap: 14, alignItems: 'center' }}>
              <Avatar mediaId={m.avatar_media_id} name={m.display_name} size={64} ring={f?.colour ?? undefined} />
              <div className="grow stack-sm">
                <strong>{m.display_name}{mine ? ' (you)' : ''}</strong>
                {mine && !m.faction_locked_at ? (
                  <div className="row" style={{ gap: 8 }}>
                    <select value={m.chosen_faction_id ?? ''} disabled={busy} onChange={(e) => save(e.target.value || null)} aria-label={`Your ${term.toLowerCase()}`} style={{ width: 'auto' }}>
                      <option value="">Choose your {term.toLowerCase()}…</option>
                      {factions.map((x) => (
                        <option key={x.id} value={x.id}>{x.name}</option>
                      ))}
                    </select>
                    <button className="btn sm primary" disabled={busy || !m.chosen_faction_id} onClick={() => { if (window.confirm(`Lock in ${f?.name}? Only an organiser can change it after this.`)) void save(m.chosen_faction_id ?? null, true); }}>
                      🔒 Lock in
                    </button>
                  </div>
                ) : (
                  <span className="row" style={{ gap: 8 }}>
                    {f ? (
                      <>
                        <Sigil preset={f.icon_preset} colour={f.colour} mediaId={f.icon_media_id} size={22} /> {f.name}
                      </>
                    ) : (
                      <span className="muted">No {term.toLowerCase()} chosen yet</span>
                    )}
                    {m.faction_locked_at ? <span className="badge gold">🔒 Locked in</span> : f ? <span className="badge">Not locked</span> : null}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
