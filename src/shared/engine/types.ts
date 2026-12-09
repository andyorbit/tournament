// Tournament domain types shared by the Worker and the client.

export type Outcome = 'a_win' | 'b_win' | 'draw' | 'a_forfeit_win' | 'b_forfeit_win' | 'abandoned';
export type MatchStatus = 'pending' | 'scheduled' | 'in_progress' | 'completed' | 'needs_resolution' | 'cancelled' | 'bye';

export interface ScoringConfig {
  win: number;
  draw: number;
  loss: number;
  forfeitWin: number;
  forfeitLoss: number;
}

/** Tiebreakers applied, in order, after league points. */
export type Tiebreaker = 'head_to_head' | 'wins' | 'score_diff' | 'admin_order';

export interface LeagueStageConfig {
  type: 'round_robin';
  key: string;
  name: string;
  encounters: number; // times each pair meets
  bestOf: number;
  scoring: ScoringConfig;
  tiebreakers: Tiebreaker[];
  maxDurationMinutes: number;
  timeLimitIsDraw: boolean;
  qualifyCount: number;
  adminOrder?: string[]; // participant ids, used by the admin_order tiebreaker
  /** Open pool: no rounds, every fixture can be played whenever both players are free. */
  flat?: boolean;
}

export type BracketFormat = 'wildcard_six' | 'top_two_bye' | 'single_elimination';
export type WildcardCriterion = 'best_ranked_loser' | 'highest_score' | 'random' | 'admin';
export type SemiPairing = 'top_vs_wildcard' | 'reseed' | 'random' | 'manual';
export type DrawResolution = 'rematch' | 'score' | 'manual';

export interface BracketStageConfig {
  type: 'bracket';
  key: string;
  name: string;
  format: BracketFormat;
  qualifiers: number;
  bestOf: number;
  semiBestOf: number;
  finalBestOf: number;
  wildcardCriterion: WildcardCriterion;
  semiPairing: SemiPairing;
  avoidRematch: boolean;
  thirdPlace: boolean;
  drawResolution: DrawResolution;
}

export type StageConfig = LeagueStageConfig | BracketStageConfig;

export interface TournamentConfig {
  matchType: string; // '1v1'
  teamSize: number;
  maxParticipants: number;
  factionLock: boolean;
  heroLock: boolean;
  concurrency: number; // simultaneous matches
  breakMinutes: number;
  schedule: { start: string; end: string; timezone: string; weekdays: number[] };
  stages: StageConfig[];
  policies: Record<string, string>; // human-readable rules (disconnects, no-shows, ...)
  /** Joining after the league has started. Missing on older tournaments = admins only, until 50%. */
  lateEntry?: { selfJoin: boolean; untilPercent: number };
}

/** Where a bracket slot's participant comes from. */
export type SlotSource =
  | { kind: 'seed'; seed: number }
  | { kind: 'winner'; match: string }
  | { kind: 'loser'; match: string }
  | { kind: 'pool'; pool: string; pick: number };

export interface PoolDef {
  key: string;
  /** Direct entrants. */
  entrants: SlotSource[];
  /** Optional wildcard drawn from the losers of these matches. */
  wildcardFrom?: string[];
}

export interface BracketMatchDef {
  key: string;
  round: number;
  label: string;
  a: SlotSource;
  b: SlotSource;
  bestOf: number;
}

export interface BracketDef {
  matches: BracketMatchDef[];
  pools: PoolDef[];
}

/** Minimal match shape the engine works with. */
export interface EngineMatch {
  id: string;
  key?: string | null;
  a: string | null;
  b: string | null;
  status: MatchStatus;
  outcome: Outcome | null;
  winner: string | null;
  scoreA: number | null;
  scoreB: number | null;
  completedAt?: string | null;
}

export interface BracketState {
  pools?: Record<string, string[]>; // resolved, ordered participant ids
  wildcard?: string | null;
  wildcardManual?: string | null;
  poolManual?: Record<string, string[]>;
  rematchWarnings?: string[];
}
