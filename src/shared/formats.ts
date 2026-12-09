import { DEFAULT_LEAGUE, DEFAULT_PLAYOFFS, defaultTournamentConfig } from './defaults';
import type { BracketStageConfig, LeagueStageConfig, TournamentConfig } from './engine/types';

/**
 * Tournament formats that adapt to the number of players (or teams). The wizard offers the
 * ones that make sense for the chosen size; each builds a complete, valid config.
 */
export type FormatId = 'league' | 'league_final' | 'league_semis' | 'league_quarters' | 'league_wildcard6' | 'knockout';

export interface FormatChoice {
  id: FormatId;
  name: string;
  description: string;
  matches: number;
  recommended?: boolean;
}

export interface FormatOptions {
  n: number; // players or teams
  encounters: number; // times each pair meets in the league
  bestOf: number; // match length (league and early knockout rounds)
  finalBestOf: number;
  teamSize: number; // 1 = 1v1, 2 = 2v2
  flat: boolean; // open pool vs rounds
}

const leagueMatches = (n: number, e: number) => (n * (n - 1) * e) / 2;
const knockoutMatches = (q: number) => Math.max(0, q - 1);

export function formatChoices(o: Pick<FormatOptions, 'n' | 'encounters'>): FormatChoice[] {
  const { n, encounters: e } = o;
  const lm = leagueMatches(n, e);
  const out: FormatChoice[] = [];
  out.push({
    id: 'league',
    name: n === 2 ? 'Head-to-head series' : 'League',
    description: n === 2 ? `The two of you play ${e} match${e > 1 ? 'es' : ''}; most points wins. Raise “each pair meets” for a longer series.` : `Everyone plays everyone${e > 1 ? ` ${e} times` : ''}. Top of the table is champion.`,
    matches: lm,
    recommended: n <= 3,
  });
  if (n >= 3)
    out.push({ id: 'league_final', name: 'League + Final', description: 'Everyone plays everyone, then the top two meet in a Final.', matches: lm + 1, recommended: n >= 4 && n <= 5 });
  if (n >= 4)
    out.push({ id: 'league_semis', name: 'League + Semi-finals', description: 'League, then the top four play semi-finals (1v4, 2v3) and a Final.', matches: lm + 3, recommended: n >= 6 && n <= 7 });
  if (n >= 6)
    out.push({ id: 'league_wildcard6', name: 'League + six-player playoffs', description: 'League, then the top six play 1v6, 2v5, 3v4; the three winners plus the best loser go to the semis.', matches: lm + 6 });
  if (n >= 8)
    out.push({ id: 'league_quarters', name: 'League + Quarter-finals', description: 'League, then the top eight play quarter-finals, semis and a Final.', matches: lm + 7, recommended: n >= 8 });
  out.push({
    id: 'knockout',
    name: n === 2 ? 'Single decider' : 'Knockout',
    description: n === 2 ? 'One match (or best-of series) decides it.' : `Straight knockout: lose and you're out. ${n & (n - 1) ? 'Top seeds get byes to fill the bracket.' : ''}`.trim(),
    matches: knockoutMatches(n),
  });
  if (!out.some((f) => f.recommended)) out[0].recommended = true;
  return out;
}

export function buildFormat(id: FormatId, o: FormatOptions): TournamentConfig {
  const cfg = defaultTournamentConfig();
  cfg.maxParticipants = Math.max(2, o.n);
  cfg.teamSize = o.teamSize;
  cfg.matchType = o.teamSize > 1 ? '2v2' : '1v1';
  cfg.concurrency = Math.max(1, Math.min(3, Math.floor(o.n / 2)));
  const league: LeagueStageConfig = { ...structuredClone(DEFAULT_LEAGUE), encounters: o.encounters, bestOf: o.bestOf, flat: o.flat, qualifyCount: 0 };
  const bracket = (qualifiers: number, format: BracketStageConfig['format'] = 'single_elimination'): BracketStageConfig => ({
    ...structuredClone(DEFAULT_PLAYOFFS),
    format,
    qualifiers,
    bestOf: o.bestOf,
    semiBestOf: o.bestOf,
    finalBestOf: o.finalBestOf,
    semiPairing: format === 'wildcard_six' ? DEFAULT_PLAYOFFS.semiPairing : 'reseed',
    thirdPlace: false,
  });
  switch (id) {
    case 'league':
      cfg.stages = [league];
      break;
    case 'league_final':
      cfg.stages = [{ ...league, qualifyCount: 2 }, { ...bracket(2), name: 'Final' }];
      break;
    case 'league_semis':
      cfg.stages = [{ ...league, qualifyCount: 4 }, bracket(4)];
      break;
    case 'league_quarters':
      cfg.stages = [{ ...league, qualifyCount: 8 }, bracket(8)];
      break;
    case 'league_wildcard6':
      cfg.stages = [{ ...league, qualifyCount: 6 }, bracket(6, 'wildcard_six')];
      break;
    case 'knockout':
      cfg.stages = [{ ...bracket(Math.max(2, o.n)), key: 'knockout', name: 'Knockout' }];
      break;
  }
  return cfg;
}
