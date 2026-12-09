import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { mediaUrl } from './api';
import { artUrl, mergeTheme } from './theme';
import { heroArt } from '../pages/tournamentShared';
import { Sigil } from '../components/ui';
import { PLAYER_PALETTE, svgToDataUrl, type CardFaction, type CardGroup, type CardSide, type CardSpec, type CardStandingRow, type CardTile } from './discordCard';
import type { Match, Participant, TournamentDetail } from './types';
import type { ThemeTokens } from '../../shared/defaults';

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX'];
export const roman = (n: number) => ROMAN[n - 1] ?? String(n);
export const played = (m: Match) => m.status === 'completed';

export function resultOf(m: Match): CardTile['result'] {
  if (!played(m) || !m.outcome) return null;
  const o = m.outcome;
  if (o === 'abandoned') return { winner: null, centre: '—', note: 'Abandoned' };
  const winner: 'a' | 'b' | 'draw' = o === 'draw' ? 'draw' : o.startsWith('a_') ? 'a' : 'b';
  const forfeit = o.includes('forfeit');
  let centre: string;
  if (m.best_of > 1 && m.games_a != null && m.games_b != null) centre = `${m.games_a} – ${m.games_b}`;
  else if (m.score_a != null && m.score_b != null) centre = `${m.score_a} – ${m.score_b}`;
  else centre = winner === 'draw' ? 'DRAW' : winner === 'a' ? (forfeit ? 'W – FF' : 'W – L') : forfeit ? 'FF – W' : 'L – W';
  return { winner, centre, note: forfeit ? 'Won by forfeit' : undefined };
}

/**
 * Faction emblems for canvas cards: the built-in sigils are rendered off-screen (put `hidden`
 * somewhere in the page) and turned into data: URLs.
 */
export function useSigils(participants: Participant[]): { sigils: Record<string, string>; hidden: ReactNode } {
  const box = useRef<HTMLDivElement>(null);
  const [sigils, setSigils] = useState<Record<string, string>>({});
  // Keyed by a string so a new-but-equal participants array never re-runs the effect (no render loops).
  const all = [...participants, ...participants.flatMap((p) => (p.members ?? []) as unknown as Participant[])];
  const keyStr = [...new Set(all.filter((p) => p.faction_name && !p.faction_icon_media_id).map((p) => `${p.faction_preset ?? ''}|${p.faction_colour ?? '#c9a24a'}`))].sort().join('~');
  const keys = useMemo(() => (keyStr ? keyStr.split('~') : []), [keyStr]);
  useEffect(() => {
    if (!keys.length) return;
    const out: Record<string, string> = {};
    box.current?.querySelectorAll<HTMLElement>('[data-k]').forEach((el) => {
      const svg = el.querySelector('svg');
      if (svg) out[el.dataset.k!] = svgToDataUrl(svg);
    });
    setSigils(out);
  }, [keys]);
  const hidden = (
    <div ref={box} aria-hidden style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }}>
      {keys.map((k) => {
        const [preset, colour] = k.split('|');
        return (
          <span key={k} data-k={k}>
            <Sigil preset={preset || null} colour={colour} size={96} />
          </span>
        );
      })}
    </div>
  );
  return { sigils, hidden };
}

export type CardContext = ReturnType<typeof cardContext>;

/** Everything needed to turn a tournament into card data. */
export function cardContext(d: TournamentDetail, site: { theme: ThemeTokens } | null | undefined, sigils: Record<string, string>) {
  const cfg = d.tournament.config;
  const tz = cfg.schedule.timezone;
  const theme = mergeTheme(site?.theme, d.game?.theme, d.tournament.theme);
  const leagueStage = d.stages.find((s) => s.type === 'round_robin');
  const bracketStage = d.stages.find((s) => s.type === 'bracket');
  const league = d.matches.filter((m) => m.stage_id === leagueStage?.id && m.status !== 'cancelled');
  const playoffs = d.matches.filter((m) => m.stage_id === bracketStage?.id);
  const roundNos = [...new Set(league.map((m) => m.round))].sort((a, b) => a - b);
  const flat = !!(leagueStage?.config as { flat?: boolean } | undefined)?.flat;
  const colourOf = new Map<string, string>();
  d.participants
    .filter((p) => p.status !== 'removed')
    .sort((a, b) => (a.seed ?? 99) - (b.seed ?? 99))
    .forEach((p, i) => colourOf.set(p.id, p.faction_colour || PLAYER_PALETTE[i % PLAYER_PALETTE.length]));
  const byId = new Map<string, Participant>(d.participants.map((p) => [p.id, p]));
  const factionOf = (p: Participant | undefined): CardFaction | null =>
    p?.faction_name
      ? { name: p.faction_name, colour: p.faction_colour ?? '#c9a24a', icon: p.faction_icon_media_id ? mediaUrl(p.faction_icon_media_id, 'thumb') : sigils[`${p.faction_preset ?? ''}|${p.faction_colour ?? '#c9a24a'}`] ?? null }
      : null;
  const membersOf = (p: Participant | undefined) =>
    p?.members?.map((m, i) => ({
      name: m.display_name,
      colour: m.faction_colour ?? PLAYER_PALETTE[i],
      avatar: m.avatar_media_id ? mediaUrl(m.avatar_media_id, 'medium') : null,
      faction: factionOf(m as unknown as Participant),
    })) ?? null;
  const avatarOf = (p: Participant | undefined) => (p?.avatar_media_id ? mediaUrl(p.avatar_media_id, 'medium') : null);
  const side = (id: string | null): CardSide => {
    const p = id ? byId.get(id) : undefined;
    return { name: id ? p?.display_name ?? '?' : 'TBD', colour: id ? colourOf.get(id) ?? '#888' : '#555', avatar: avatarOf(p), faction: factionOf(p), members: membersOf(p) };
  };
  const tzLabel = tz === 'Europe/London' ? 'UK' : tz.split('/').pop()!.replace(/_/g, ' ');
  const when = (iso: string | null) =>
    iso ? new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : null;
  const tileOf = (m: Match, times = true): CardTile => ({ label: m.room ?? undefined, a: side(m.participant_a), b: side(m.participant_b), result: resultOf(m), when: times && !played(m) ? when(m.scheduled_at) : null });
  const formatLine = (() => {
    const b = bracketStage?.config as { format?: string; qualifiers?: number } | undefined;
    if (b?.format === 'wildcard_six') return d.participants.filter((p) => p.status === 'active').length <= 6 ? 'League sets the seeds → *1v6 · 2v5 · 3v4* → Semis → *Final*' : 'Top 6 → *1v6 · 2v5 · 3v4* → Semis → *Final*';
    if (b?.format === 'top_two_bye') return 'Top 2 skip ahead → *Qualifiers* → Semis → *Final*';
    if (b?.format === 'single_elimination') {
      const q = b.qualifiers ?? 2;
      if (!leagueStage) return "Knockout · *lose and you're out*";
      return q === 2 ? 'Top 2 → *the Final*' : q === 4 ? 'Top 4 → *Semi-finals* → *Final*' : `Top ${q} → *Quarter-finals* → Semis → *Final*`;
    }
    if (!bracketStage) return 'Top of the table is *champion*';
    return theme.siteName;
  })();
  const standingsRows = (): CardStandingRow[] =>
    (d.standings?.rows ?? []).map((r) => {
      const p = byId.get(r.participantId);
      return { pos: r.position, name: p?.display_name ?? '?', avatar: avatarOf(p), faction: factionOf(p), members: membersOf(p), colour: colourOf.get(r.participantId) ?? '#888', played: r.played, won: r.wins, drawn: r.draws, lost: r.losses, points: r.points, diff: r.scoreDiff, form: r.form, tied: r.tied };
    });
  const roster = () =>
    d.participants
      .filter((p) => p.status === 'active')
      .sort((a, b) => (a.seed ?? 99) - (b.seed ?? 99))
      .map((p, i) => ({ seed: p.seed ?? i + 1, ...side(p.id) }));
  const base = {
    kicker: `${d.game?.name ?? ''}${d.game?.name ? ' · ' : ''}${theme.siteName}`,
    colours: { primary: theme.primary, accent: theme.accent, bg: theme.bg, surface: theme.surface, text: theme.text, muted: theme.textMuted },
    heroArt: heroArt(d, site?.theme.heroArt),
    logo: artUrl(theme.logo),
    footerLeft: `Battles *${cfg.schedule.start}–${cfg.schedule.end} ${tzLabel}* · or earlier by agreement`,
    footerRight: formatLine,
  };
  /** The whole board: rounds, or played / to play for open pools. */
  const boardGroups = (times = true): CardGroup[] => {
    if (flat || !roundNos.length) {
      const fought = league.filter(played).sort((a, b) => (b.completed_at ?? '').localeCompare(a.completed_at ?? ''));
      const open = league.filter((m) => !played(m)).sort((a, b) => (a.scheduled_at ?? '9').localeCompare(b.scheduled_at ?? '9') || a.round - b.round || a.sequence - b.sequence);
      const g: CardGroup[] = [];
      if (fought.length) g.push({ caption: 'Fought', big: String(fought.length), tiles: fought.map((m) => tileOf(m, times)) });
      if (open.length) g.push({ caption: 'To play', big: String(open.length), tiles: open.map((m) => tileOf(m, times)) });
      return g;
    }
    return roundNos.map((r) => ({ caption: 'Round', big: roman(r), tiles: league.filter((m) => m.round === r).sort((a, b) => a.sequence - b.sequence).map((m) => tileOf(m, times)) }));
  };
  return { d, cfg, theme, leagueStage, bracketStage, league, playoffs, roundNos, flat, side, tileOf, when, tzLabel, formatLine, standingsRows, roster, base, boardGroups, byId };
}

/** A dramatic single-result card: just the battle. */
export function resultCardSpec(ctx: CardContext, matchId: string): CardSpec | null {
  const m = ctx.d.matches.find((x) => x.id === matchId);
  if (!m || !played(m) || !m.participant_a || !m.participant_b) return null;
  const r = resultOf(m)!;
  const a = ctx.side(m.participant_a);
  const b = ctx.side(m.participant_b);
  const winnerName = r.winner === 'a' ? a.name : r.winner === 'b' ? b.name : null;
  const isPlayoff = m.stage_id === ctx.bracketStage?.id;
  const done = ctx.league.filter(played).length;
  const lines = [
    isPlayoff ? m.round_label ?? 'Playoffs' : ctx.flat ? 'League match' : m.round_label ?? '',
    m.duration_minutes ? `${m.duration_minutes} min` : '',
    m.completed_at ? new Intl.DateTimeFormat('en-GB', { timeZone: ctx.cfg.schedule.timezone, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(m.completed_at)) : '',
  ].filter(Boolean);
  return {
    ...ctx.base,
    title: ctx.d.tournament.name,
    subtitle: isPlayoff ? `${m.round_label ?? 'Playoffs'} result` : `League result · ${done} of ${ctx.league.length} battles fought`,
    stamp: r.winner === 'draw' ? { big: 'Draw' } : r.winner ? { big: 'Victory' } : { big: 'Abandoned' },
    hero: {
      a,
      b,
      result: r,
      headline: r.winner === 'draw' ? 'Honours even' : winnerName ? `${winnerName} triumphs` : 'Battle abandoned',
      lines,
    },
    groups: [],
    standings: null,
  };
}

/** The campaign board after a result: every fixture (played and open) and the table. */
export function boardCardSpec(ctx: CardContext, opts: { standings?: boolean } = {}): CardSpec {
  const done = ctx.league.filter(played).length;
  const inPlayoffs = ctx.playoffs.length > 0;
  const groups: CardGroup[] = inPlayoffs
    ? [...new Set(ctx.playoffs.map((m) => m.round))]
        .sort((a, b) => a - b)
        .map((r) => {
          const ms = ctx.playoffs.filter((m) => m.round === r).sort((a, b) => a.sequence - b.sequence);
          const l = (ms[0]?.round_label ?? '').toLowerCase();
          const big = l.includes('quarter') ? 'QF' : l.includes('semi') ? 'SF' : l.includes('qualif') ? 'Q' : l.includes('final') ? 'F' : roman(r);
          return { caption: big === 'F' ? 'Final' : 'Playoffs', big, tiles: ms.map((m) => ({ ...ctx.tileOf(m, false), label: m.round_label ?? undefined })) };
        })
    : ctx.boardGroups(false);
  return {
    ...ctx.base,
    title: ctx.d.tournament.name,
    subtitle: inPlayoffs ? 'Playoffs · the road to the Final' : `The campaign board · ${done} of ${ctx.league.length} battles fought`,
    stamp: null,
    groups,
    standings: opts.standings === false || inPlayoffs || !ctx.d.standings?.rows.length ? null : { rows: ctx.standingsRows(), title: 'Standings' },
  };
}
