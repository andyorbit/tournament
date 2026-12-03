import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi, mediaUrl } from '../lib/api';
import { useApp } from '../lib/app';
import type { Match, Participant, TournamentDetail } from '../lib/types';
import { Avatar, FormGuide, Sigil, scoreLine } from '../components/ui';
import type { StandingRow } from '../../shared/engine/standings';
import type { SlotSource } from '../../shared/engine/types';
import { artUrl, mergeTheme } from '../lib/theme';

export function useTournament(slug: string | undefined, poll?: number) {
  const q = useApi<TournamentDetail>(slug ? `/api/tournaments/${slug}` : null, { poll });
  const { setCurrentSlug, setThemeOverride, site } = useApp();
  useEffect(() => {
    if (q.data) setCurrentSlug(q.data.tournament.slug);
  }, [q.data, setCurrentSlug]);
  // Branding inheritance: global -> game -> tournament.
  useEffect(() => {
    if (!q.data || !site) return;
    setThemeOverride({ ...(q.data.game?.theme ?? {}), ...(q.data.tournament.theme ?? {}) });
    return () => setThemeOverride(null);
  }, [q.data, site, setThemeOverride]);
  const byId = useMemo(() => new Map<string, Participant>((q.data?.participants ?? []).map((p) => [p.id, p])), [q.data]);
  return { ...q, byId };
}

export function heroArt(d: TournamentDetail, siteHero?: string) {
  if (d.tournament.heroMediaId) return mediaUrl(d.tournament.heroMediaId, 'original')!;
  const theme = mergeTheme({ heroArt: siteHero }, d.game?.theme, d.tournament.theme);
  if (!d.tournament.theme?.heroArt && d.game?.banner_media_id) return mediaUrl(d.game.banner_media_id, 'original')!;
  return artUrl(theme.heroArt);
}

export function StandingsTable({ rows, byId, qualifyCount, compact, sortable, simulated }: { rows: StandingRow[]; byId: Map<string, Participant>; qualifyCount: number; compact?: boolean; sortable?: boolean; simulated?: boolean }) {
  const [sort, setSort] = useState<{ key: keyof StandingRow | 'name'; dir: 1 | -1 } | null>(null);
  const display = useMemo(() => {
    if (!sort) return rows;
    const val = (r: StandingRow) => (sort.key === 'name' ? byId.get(r.participantId)?.display_name ?? '' : (r[sort.key] as number));
    return [...rows].sort((a, b) => (val(a) > val(b) ? 1 : val(a) < val(b) ? -1 : 0) * sort.dir);
  }, [rows, sort, byId]);
  const th = (key: keyof StandingRow | 'name', label: string, cls = 'n', title?: string) => (
    <th className={cls} scope="col" aria-sort={sort?.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'} title={title}>
      {sortable ? <button onClick={() => setSort((s) => (s?.key === key ? (s.dir === -1 ? { key, dir: 1 } : null) : { key, dir: -1 }))}>{label}{sort?.key === key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}</button> : label}
    </th>
  );
  return (
    <div className="table-wrap">
      {sort && (
        <div className="notice small" style={{ marginBottom: 8 }}>
          Sorted by a column for viewing — the <strong>#</strong> column is still the official ranking. <button className="btn sm ghost" onClick={() => setSort(null)}>Reset</button>
        </div>
      )}
      <table className="data" aria-label={simulated ? 'Simulated standings' : 'League standings'}>
        <thead>
          <tr>
            <th className="n" scope="col">#</th>
            {th('name', 'Player', '')}
            {th('played', 'P', 'n', 'Played')}
            {th('wins', 'W', 'n', 'Won')}
            {th('draws', 'D', 'n', 'Drawn')}
            {th('losses', 'L', 'n', 'Lost')}
            {!compact && th('remaining', 'Left', 'n hide-mobile', 'Matches remaining')}
            {th('points', 'Pts', 'n', 'Points')}
            {!compact && <th className="hide-mobile" scope="col">Form</th>}
            {!compact && <th className="hide-mobile" scope="col">Status</th>}
          </tr>
        </thead>
        <tbody>
          {display.map((r, i) => {
            const p = byId.get(r.participantId);
            const cut = !sort && i === qualifyCount - 1 && qualifyCount < rows.length;
            return (
              <tr key={r.participantId} className={`${p?.isMe ? 'me' : ''} ${cut ? 'cut' : ''}`}>
                <td className={`pos p${r.position}`}>
                  {r.position}
                  {r.tied ? <span className="tiny muted" title="Tied after all tiebreakers">=</span> : ''}
                </td>
                <td>
                  <span className="who">
                    <Avatar mediaId={p?.avatar_media_id} name={p?.display_name} size={compact ? 28 : 34} ring={p?.faction_colour} />
                    <Link to={`/players/${p?.player_id}`} className="name" style={{ color: 'var(--text)' }}>
                      {p?.display_name}
                    </Link>
                    {p?.faction_preset && <Sigil preset={p.faction_preset} colour={p.faction_colour} size={16} label={p.faction_name} />}
                    {p?.isMe && <span className="badge gold">You</span>}
                  </span>
                </td>
                <td className="n">{r.played}</td>
                <td className="n">{r.wins}</td>
                <td className="n">{r.draws}</td>
                <td className="n">{r.losses}</td>
                {!compact && <td className="n hide-mobile">{r.remaining}</td>}
                <td className="pts">
                  {r.points}
                  {r.adjustment ? <span className="tiny muted" title="Includes an administrative adjustment"> ({r.adjustment > 0 ? '+' : ''}{r.adjustment})</span> : null}
                </td>
                {!compact && (
                  <td className="hide-mobile">
                    <FormGuide form={r.form} />
                  </td>
                )}
                {!compact && (
                  <td className="hide-mobile">
                    {r.tieAffectsQualification ? <span className="badge warn">Tie — to be decided</span> : r.qualifies ? <span className="badge ok">Qualifying</span> : <span className="badge">Outside</span>}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function slotLabel(s: SlotSource | null, d: TournamentDetail): string {
  if (!s) return 'TBD';
  const keyLabel = (k: string) => d.bracket?.def.matches.find((m) => m.key === k)?.label.replace(/ \(.*\)/, '') ?? k;
  switch (s.kind) {
    case 'seed':
      return `League #${s.seed}`;
    case 'winner':
      return `Winner of ${keyLabel(s.match)}`;
    case 'loser':
      return `Loser of ${keyLabel(s.match)}`;
    case 'pool': {
      const pairing = d.bracket?.cfg.semiPairing;
      if (d.bracket?.cfg.format === 'wildcard_six' && pairing === 'top_vs_wildcard') return s.pick === 3 ? 'Wildcard' : s.pick === 0 ? 'Top-ranked QF winner' : 'QF winner';
      return pairing === 'random' ? 'Random draw' : pairing === 'manual' ? 'Chosen by organiser' : 'Reseeded qualifier';
    }
  }
}

export function Bracket({ d, byId }: { d: TournamentDetail; byId: Map<string, Participant> }) {
  const [zoom, setZoom] = useState(1);
  const [list, setList] = useState(() => matchMedia('(max-width: 640px)').matches);
  if (!d.bracket) return null;
  const rows = new Map(d.matches.filter((m) => m.bracket_key).map((m) => [m.bracket_key!, m]));
  const rounds = [...new Set(d.bracket.def.matches.map((m) => m.round))].sort();
  const wildcard = d.bracket.state.wildcard;
  const roundName = (r: number) => {
    const ms = d.bracket!.def.matches.filter((m) => m.round === r);
    if (ms.some((m) => m.key === 'F')) return 'Final';
    if (ms[0].label.startsWith('Semi')) return 'Semi-finals';
    if (ms[0].label.startsWith('Quarter')) return 'Quarter-finals';
    if (ms[0].label.startsWith('Qualifier')) return 'Qualifiers';
    return `Round ${r}`;
  };
  const Slot = ({ id, src, m }: { id: string | null; src: SlotSource; m?: Match }) => {
    const p = id ? byId.get(id) : null;
    const done = m?.status === 'completed' || m?.status === 'bye';
    const cls = !p ? 'tbd' : done && m?.winner ? (m.winner === id ? 'win' : 'lose') : '';
    const games = m && (id === m.participant_a ? m.games_a : m.games_b);
    return (
      <div className={`bslot ${cls}`}>
        {p ? <Avatar mediaId={p.avatar_media_id} name={p.display_name} size={28} ring={p.faction_colour} /> : <span style={{ width: 28 }} />}
        <span className="nm">
          {p ? p.display_name : slotLabel(src, d)}
          {p && wildcard === id && m && src.kind === 'pool' ? <span className="tiny wildcard-tag"> · Wildcard</span> : null}
        </span>
        {p?.faction_preset && <Sigil preset={p.faction_preset} colour={p.faction_colour} size={14} label={p.faction_name} />}
        {p && done && <span className="sc">{games != null ? games : m?.winner === id ? 'W' : m?.status === 'bye' ? '' : m?.winner ? 'L' : ''}</span>}
      </div>
    );
  };
  return (
    <div className="stack">
      <div className="row between">
        <div className="segmented" role="group" aria-label="Bracket layout">
          <button aria-pressed={!list} onClick={() => setList(false)}>
            Bracket
          </button>
          <button aria-pressed={list} onClick={() => setList(true)}>
            List
          </button>
        </div>
        {!list && (
          <div className="row">
            <button className="btn sm" onClick={() => setZoom((z) => Math.max(0.6, z - 0.1))} aria-label="Zoom out">−</button>
            <span className="small muted num">{Math.round(zoom * 100)}%</span>
            <button className="btn sm" onClick={() => setZoom((z) => Math.min(1.4, z + 0.1))} aria-label="Zoom in">+</button>
          </div>
        )}
      </div>
      {(d.bracket.state.rematchWarnings ?? []).map((w) => (
        <div key={w} className="notice warn small">
          ⚠ {w}
        </div>
      ))}
      {list ? (
        <div className="stack">
          {rounds.map((r) => (
            <div key={r}>
              <h3 className="ui small muted">{roundName(r)}</h3>
              <div className="mlist">
                {d.bracket!.def.matches
                  .filter((m) => m.round === r)
                  .map((md) => {
                    const m = rows.get(md.key);
                    return m ? (
                      <div key={md.key}>
                        <div className="tiny muted ui">{md.label}</div>
                        <BracketListRow m={m} byId={byId} />
                      </div>
                    ) : null;
                  })}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="bracket-wrap">
          <div className="bracket" style={{ transform: `scale(${zoom})`, transformOrigin: 'top left' }}>
            {rounds.map((r) => (
              <div className="bcol" key={r}>
                <h3>{roundName(r)}</h3>
                {d.bracket!.def.matches
                  .filter((m) => m.round === r)
                  .map((md) => {
                    const m = rows.get(md.key);
                    const content = (
                      <>
                        <div className="lbl">
                          <span>{md.label}</span>
                          <span>{m?.status === 'in_progress' ? <span className="badge live">Live</span> : m?.status === 'needs_resolution' ? <span className="badge bad">Draw</span> : md.bestOf > 1 ? `Bo${md.bestOf}` : ''}</span>
                        </div>
                        <Slot id={m?.participant_a ?? null} src={md.a} m={m} />
                        <Slot id={m?.participant_b ?? null} src={md.b} m={m} />
                      </>
                    );
                    return m ? (
                      <Link key={md.key} to={`/matches/${m.id}`} className={`bmatch ${md.key === 'F' ? 'final' : ''}`} aria-label={`${md.label}`}>
                        {content}
                      </Link>
                    ) : (
                      <div key={md.key} className={`bmatch ${md.key === 'F' ? 'final' : ''}`}>
                        {content}
                      </div>
                    );
                  })}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function BracketListRow({ m, byId }: { m: Match; byId: Map<string, Participant> }) {
  const a = m.participant_a ? byId.get(m.participant_a) : null;
  const b = m.participant_b ? byId.get(m.participant_b) : null;
  return (
    <Link to={`/matches/${m.id}`} className="mcard">
      <span className={`side a ${m.winner ? (m.winner === m.participant_a ? 'won' : 'lost') : ''}`}>
        <Avatar mediaId={a?.avatar_media_id} name={a?.display_name} size={28} />
        <span className="nm">{a?.display_name ?? 'TBD'}</span>
      </span>
      <span className="mid">
        <div className="sc">{scoreLine(m)}</div>
      </span>
      <span className={`side b ${m.winner ? (m.winner === m.participant_b ? 'won' : 'lost') : ''}`}>
        <Avatar mediaId={b?.avatar_media_id} name={b?.display_name} size={28} />
        <span className="nm">{b?.display_name ?? 'TBD'}</span>
      </span>
    </Link>
  );
}

export function TournamentProgress({ d }: { d: TournamentDetail }) {
  const counted = d.matches.filter((m) => m.status !== 'cancelled');
  const done = counted.filter((m) => m.status === 'completed' || m.status === 'bye').length;
  const stagesInfo = d.stages.map((s) => {
    const ms = counted.filter((m) => m.stage_id === s.id);
    return { name: s.name, done: ms.filter((m) => m.status === 'completed').length, total: ms.length || (s.type === 'bracket' ? d.bracket?.def.matches.length ?? 0 : 0), status: s.status };
  });
  const total = stagesInfo.reduce((a, s) => a + s.total, 0) || counted.length;
  return (
    <div className="stack-sm">
      <div className="row between small">
        <span className="ui muted">Campaign progress</span>
        <span className="num">
          {done} / {total} matches
        </span>
      </div>
      <div className="progress" role="progressbar" aria-valuenow={done} aria-valuemin={0} aria-valuemax={total} aria-label="Tournament progress">
        <span style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </div>
      <div className="row small muted" style={{ gap: '1.25rem' }}>
        {stagesInfo.map((s) => (
          <span key={s.name}>
            {s.name}: {s.done}/{s.total} {s.status === 'completed' ? '✓' : ''}
          </span>
        ))}
      </div>
    </div>
  );
}
