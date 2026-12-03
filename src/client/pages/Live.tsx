import { useParams, Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useApp } from '../lib/app';
import { Avatar, Crumbs, Empty, ErrorState, Loading, MatchCard, MatchTimer, SectionTitle, Sigil } from '../components/ui';
import { StandingsTable, TournamentProgress, useTournament } from './tournamentShared';
import type { LeagueStageConfig } from '../../shared/engine/types';
import { fmtTime, relTime } from '../lib/format';

/** Tournament-night dashboard. Polls every 10 s — no permanent real-time infrastructure needed. */
export default function Live() {
  const { slug } = useParams();
  const { data: d, error, loading, reload, byId } = useTournament(slug, 10000);
  const { me, toast } = useApp();
  if (loading) return <Loading />;
  if (error || !d) return <ErrorState error={error} retry={reload} />;
  const skew = Date.parse(d.serverTime) - Date.now();
  const league = d.stages.find((s) => s.type === 'round_robin')?.config as unknown as LeagueStageConfig | undefined;
  const limit = league?.maxDurationMinutes ?? 30;
  const running = d.matches.filter((m) => m.status === 'in_progress');
  const upcoming = d.matches.filter((m) => ['pending', 'scheduled'].includes(m.status) && m.participant_a && m.participant_b).sort((a, b) => (a.scheduled_at ?? '9').localeCompare(b.scheduled_at ?? '9') || a.round - b.round);
  const done = d.matches.filter((m) => m.status === 'completed').sort((a, b) => (b.completed_at ?? '').localeCompare(a.completed_at ?? ''));
  const status = new Map(d.statuses.map((s) => [s.player_id, s]));
  const playing = new Set(running.flatMap((m) => [m.participant_a, m.participant_b]));
  const people = d.participants.filter((p) => p.status === 'active');
  const myPart = d.participants.find((p) => p.isMe);
  const myState = myPart ? status.get(myPart.player_id)?.state : undefined;
  const setPresence = async (state: 'available' | 'away') => {
    await api(`/api/tournaments/${d.tournament.id}/presence`, { body: { state } });
    toast(state === 'available' ? "You're marked available for a game" : 'Status cleared');
    void reload();
  };
  const roomUrl = (room: string | null) => d.tournament.discord.rooms.find((r) => r.name === room)?.url ?? null;
  // Ready-to-go pairings: both players free and the fixture unplayed.
  const free = (pid: string) => !playing.has(pid);
  const canStartNow = upcoming.filter((m) => free(m.participant_a!) && free(m.participant_b!)).slice(0, 3);
  return (
    <div className="shell page stack">
      <Crumbs items={[{ to: `/t/${d.tournament.slug}`, label: d.tournament.name }, { label: 'Live Centre' }]} />
      <div className="row between">
        <div>
          <div className="ui small gold">Live Tournament Centre</div>
          <h1 style={{ margin: 0, fontSize: '2rem' }}>{d.tournament.name}</h1>
          <div className="small muted">Updates every 10 seconds · last update {fmtTime(d.serverTime)}</div>
        </div>
        {myPart && (
          <div className="row">
            {myState === 'available' ? (
              <button className="btn" onClick={() => setPresence('away')} aria-pressed="true">
                ✓ Available for a game
              </button>
            ) : (
              <button className="btn primary" onClick={() => setPresence('available')}>
                I'm available for a game
              </button>
            )}
          </div>
        )}
      </div>
      <TournamentProgress d={d} />
      <section>
        <SectionTitle right={<span className="badge live">{running.length} running</span>}>Battles in progress</SectionTitle>
        {running.length === 0 ? (
          <Empty title="No matches running" icon="swords">
            {canStartNow.length > 0 ? 'Free players can start one of the fixtures below.' : 'Waiting for players.'}
          </Empty>
        ) : (
          <div className="live-grid">
            {running.map((m) => {
              const a = byId.get(m.participant_a!);
              const b = byId.get(m.participant_b!);
              return (
                <div key={m.id} className="plate accent">
                  <div className="row between small">
                    <span className="badge live">Live</span>
                    <span className="muted">
                      {m.round_label} · {m.room}
                    </span>
                  </div>
                  <div className="versus" style={{ padding: '1rem 0', ['--ca' as string]: a?.faction_colour ?? '#445', ['--cb' as string]: b?.faction_colour ?? '#544' }}>
                    <div className="side a">
                      <Avatar mediaId={a?.avatar_media_id} name={a?.display_name} size={52} ring={a?.faction_colour} />
                      <div>
                        <div className="pname" style={{ fontSize: '1.1rem' }}>{a?.display_name}</div>
                        <div className="meta">
                          <Sigil preset={a?.faction_preset} colour={a?.faction_colour} size={14} /> {a?.faction_name}
                        </div>
                      </div>
                    </div>
                    <div className="vs" style={{ fontSize: '1.4rem' }}>VS</div>
                    <div className="side b">
                      <Avatar mediaId={b?.avatar_media_id} name={b?.display_name} size={52} ring={b?.faction_colour} />
                      <div>
                        <div className="pname" style={{ fontSize: '1.1rem' }}>{b?.display_name}</div>
                        <div className="meta">
                          {b?.faction_name} <Sigil preset={b?.faction_preset} colour={b?.faction_colour} size={14} />
                        </div>
                      </div>
                    </div>
                  </div>
                  {m.started_at && <MatchTimer startedAt={m.started_at} limit={m.bracket_key ? 9999 : limit} skew={skew} />}
                  <div className="row" style={{ marginTop: '0.75rem' }}>
                    <Link className="btn sm primary" to={`/matches/${m.id}`}>
                      Report / details
                    </Link>
                    {roomUrl(m.room) && (
                      <a className="btn sm" href={roomUrl(m.room)!} target="_blank" rel="noopener noreferrer">
                        Join {m.room} (voice / screen share)
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
      <div className="grid grid-main">
        <div className="stack">
          <section className="plate">
            <SectionTitle as="h3">Commanders</SectionTitle>
            <div className="presence">
              {people.map((p) => {
                const s = status.get(p.player_id);
                const busy = playing.has(p.id);
                const label = busy ? 'Playing' : s?.state === 'ready' ? 'Ready' : s?.state === 'available' ? 'Available' : 'Not checked in';
                return (
                  <span key={p.id} className="who" title={s ? `Updated ${relTime(s.updated_at)}` : undefined}>
                    <Avatar mediaId={p.avatar_media_id} name={p.display_name} size={30} ring={p.faction_colour} />
                    <span>
                      <span className="name">{p.display_name}</span>
                      <span className={`badge ${busy ? 'live' : s?.state === 'ready' || s?.state === 'available' ? 'ok' : ''}`} style={{ marginLeft: 6 }}>
                        {label}
                      </span>
                    </span>
                  </span>
                );
              })}
            </div>
            <p className="tiny muted" style={{ marginTop: 8 }}>
              Status is what players set themselves; it doesn't detect whether anyone is actually in-game or streaming.
            </p>
          </section>
          <section className="plate">
            <SectionTitle as="h3">Up next {canStartNow.length > 0 && <span className="badge ok">{canStartNow.length} can start now</span>}</SectionTitle>
            <div className="mlist">
              {upcoming.slice(0, 8).map((m) => (
                <MatchCard key={m.id} m={m} byId={byId} />
              ))}
              {!upcoming.length && <p className="muted small">No fixtures left.</p>}
            </div>
          </section>
          <section className="plate">
            <SectionTitle as="h3">Latest results</SectionTitle>
            <div className="mlist">
              {done.slice(0, 6).map((m) => (
                <MatchCard key={m.id} m={m} byId={byId} />
              ))}
            </div>
          </section>
        </div>
        <aside className="stack">
          {d.standings && (
            <section className="plate">
              <SectionTitle as="h3">Standings (live)</SectionTitle>
              <StandingsTable rows={d.standings.rows} byId={byId} qualifyCount={d.standings.qualifyCount} compact />
            </section>
          )}
          {d.tournament.discord.rooms.length > 0 && (
            <section className="plate">
              <SectionTitle as="h3">Match rooms</SectionTitle>
              {d.tournament.discord.rooms.map((r) => {
                const m = running.find((x) => x.room === r.name);
                return (
                  <div key={r.name} className="row between" style={{ padding: '0.35rem 0', borderBottom: '1px solid var(--line-soft)' }}>
                    <span>
                      {r.name} {m ? <span className="badge live">In use</span> : <span className="badge ok">Free</span>}
                    </span>
                    {r.url && (
                      <a className="btn sm" href={r.url} target="_blank" rel="noopener noreferrer">
                        Open
                      </a>
                    )}
                  </div>
                );
              })}
            </section>
          )}
          {me?.user && !myPart && <p className="small muted">You're watching as a spectator.</p>}
        </aside>
      </div>
    </div>
  );
}
