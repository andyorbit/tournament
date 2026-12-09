import type { BracketStageConfig, LeagueStageConfig, TournamentConfig } from './engine/types';

export const DEFAULT_LEAGUE: LeagueStageConfig = {
  type: 'round_robin',
  key: 'league',
  name: 'League',
  encounters: 1,
  bestOf: 1,
  scoring: { win: 3, draw: 1, loss: 0, forfeitWin: 3, forfeitLoss: 0 },
  tiebreakers: ['head_to_head', 'wins', 'admin_order'],
  maxDurationMinutes: 30,
  timeLimitIsDraw: true,
  qualifyCount: 6,
  flat: true,
};

export const DEFAULT_PLAYOFFS: BracketStageConfig = {
  type: 'bracket',
  key: 'playoffs',
  name: 'Playoffs',
  format: 'wildcard_six',
  qualifiers: 6,
  bestOf: 1,
  semiBestOf: 1,
  finalBestOf: 1,
  wildcardCriterion: 'best_ranked_loser',
  semiPairing: 'top_vs_wildcard',
  avoidRematch: false,
  thirdPlace: false,
  drawResolution: 'rematch',
};

export const DEFAULT_POLICIES: Record<string, string> = {
  timeLimit: 'League games have a 30-minute limit. A league game that reaches the limit without a winner is recorded as a draw.',
  knockoutDraws: 'Knockout games cannot end in a draw. If one does, the players replay the game (default), unless the organiser has chosen score-based or moderator resolution.',
  factions: 'Factions are locked for the whole tournament, including the playoffs. Commanders may change between matches.',
  disconnects: 'If a player disconnects in the first 5 minutes, replay the game. Later disconnects: agree a replay or report as abandoned for a moderator to decide.',
  noShows: 'If an opponent has not appeared 15 minutes after an agreed start time, message them in Discord; a moderator may record a forfeit.',
  withdrawals: 'If a player withdraws, their unplayed league matches are cancelled; completed results stand unless the organiser decides otherwise.',
  updates: 'If the game is patched mid-tournament, matches continue on the current live version.',
  scheduling: 'Default playing hours are 21:00–23:00 UK time. Matches may be played earlier whenever both players are free.',
};

export function defaultTournamentConfig(): TournamentConfig {
  return {
    matchType: '1v1',
    teamSize: 1,
    maxParticipants: 6,
    factionLock: true,
    heroLock: false,
    concurrency: 3,
    breakMinutes: 10,
    schedule: { start: '21:00', end: '23:00', timezone: 'Europe/London', weekdays: [1, 2, 3, 4, 5] },
    stages: [structuredClone(DEFAULT_LEAGUE), structuredClone(DEFAULT_PLAYOFFS)],
    policies: { ...DEFAULT_POLICIES },
    lateEntry: { selfJoin: false, untilPercent: 50 },
  };
}

export function topTwoByeConfig(): TournamentConfig {
  const c = defaultTournamentConfig();
  (c.stages[1] as BracketStageConfig).format = 'top_two_bye';
  (c.stages[1] as BracketStageConfig).semiPairing = 'reseed';
  return c;
}

/** Verified against public launch coverage (Dec 2026). Maps are editable placeholders. */
export const DOW4_SEED = {
  name: 'Dawn of War IV',
  slug: 'dawn-of-war-iv',
  genre: 'Real-time strategy',
  description: 'Warhammer 40,000: Dawn of War IV — real-time strategy. Factions and commanders below come from public launch information; edit anything that changes with patches.',
  terminology: { faction: 'Faction', hero: 'Commander', map: 'Map', army: 'Army' },
  factions: [
    { name: 'Space Marines', short: 'SM', colour: '#3b6db3', preset: 'shield', heroes: ['Captain', 'Chief Librarian', 'Chaplain', 'Company Master'] },
    { name: 'Orks', short: 'ORK', colour: '#5d8a2f', preset: 'jaw', heroes: ['Warboss', 'Beastboss'] },
    { name: 'Necrons', short: 'NEC', colour: '#3fbf8f', preset: 'monolith', heroes: ['Chronomancer', 'Skorpekh Lord'] },
    { name: 'Adeptus Mechanicus', short: 'AM', colour: '#b3412e', preset: 'cog', heroes: ['Technoarcheologist', 'Skitarii Marshal'] },
  ],
  maps: ['1v1 Map A (rename me)', '1v1 Map B (rename me)', '1v1 Map C (rename me)'],
};

export const ALLOWED_FONTS = ['Cinzel', 'Barlow Condensed', 'Inter', 'Georgia', 'system-ui'] as const;

export interface ThemeTokens {
  siteName: string;
  primary: string;
  secondary: string;
  accent: string;
  bg: string;
  surface: string;
  text: string;
  textMuted: string;
  headingFont: (typeof ALLOWED_FONTS)[number];
  bodyFont: (typeof ALLOWED_FONTS)[number];
  baseSize: number; // px, 14..20
  radius: number; // px, 0..16
  overlay: number; // 0..1 darkness over hero art
  cardStyle: 'plate' | 'flat' | 'glass';
  mode: 'dark' | 'light';
  heroArt: string; // built-in art key or media id prefixed with "media:"
  logo: string;
  victoryArt: string;
  defeatArt: string;
  trophyArt: string;
  defaultAvatar: string;
  galleryStyle: 'masonry' | 'grid';
}

export const DEFAULT_THEME: ThemeTokens = {
  siteName: 'Crucible',
  primary: '#c9a24a',
  secondary: '#8c6a3c',
  accent: '#b3412e',
  bg: '#0d0e10',
  surface: '#17191c',
  text: '#ece6d8',
  textMuted: '#a39d90',
  headingFont: 'Cinzel',
  bodyFont: 'Inter',
  baseSize: 16,
  radius: 2,
  overlay: 0.55,
  cardStyle: 'plate',
  mode: 'dark',
  heroArt: 'art:battlefield',
  logo: 'art:crest',
  victoryArt: 'art:victory',
  defeatArt: 'art:ruin',
  trophyArt: 'art:trophy',
  defaultAvatar: 'art:avatar',
  galleryStyle: 'masonry',
};
