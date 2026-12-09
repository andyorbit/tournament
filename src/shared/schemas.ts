import { z } from 'zod';
import { ALLOWED_FONTS } from './defaults';

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a #RRGGBB colour');
const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');

export const scoringSchema = z.object({
  win: z.number().min(-10).max(100),
  draw: z.number().min(-10).max(100),
  loss: z.number().min(-10).max(100),
  forfeitWin: z.number().min(-10).max(100),
  forfeitLoss: z.number().min(-10).max(100),
});

const odd = z.number().int().min(1).max(9).refine((n) => n % 2 === 1, 'Series must be an odd length');

export const leagueSchema = z.object({
  type: z.literal('round_robin'),
  key: z.string().regex(/^[a-z0-9-]{1,30}$/),
  name: z.string().min(1).max(60),
  encounters: z.number().int().min(1).max(4),
  bestOf: odd,
  scoring: scoringSchema,
  tiebreakers: z.array(z.enum(['head_to_head', 'wins', 'score_diff', 'admin_order'])).max(6),
  maxDurationMinutes: z.number().int().min(5).max(600),
  timeLimitIsDraw: z.boolean(),
  qualifyCount: z.number().int().min(0).max(256),
  adminOrder: z.array(z.string()).optional(),
  flat: z.boolean().optional(),
});

export const bracketSchema = z.object({
  type: z.literal('bracket'),
  key: z.string().regex(/^[a-z0-9-]{1,30}$/),
  name: z.string().min(1).max(60),
  format: z.enum(['wildcard_six', 'top_two_bye', 'single_elimination']),
  qualifiers: z.number().int().min(2).max(64),
  bestOf: odd,
  semiBestOf: odd,
  finalBestOf: odd,
  wildcardCriterion: z.enum(['best_ranked_loser', 'highest_score', 'random', 'admin']),
  semiPairing: z.enum(['top_vs_wildcard', 'reseed', 'random', 'manual']),
  avoidRematch: z.boolean(),
  thirdPlace: z.boolean(),
  drawResolution: z.enum(['rematch', 'score', 'manual']),
});

export const tournamentConfigSchema = z.object({
  matchType: z.string().max(20),
  teamSize: z.number().int().min(1).max(8),
  maxParticipants: z.number().int().min(2).max(256),
  factionLock: z.boolean(),
  heroLock: z.boolean(),
  concurrency: z.number().int().min(1).max(32),
  breakMinutes: z.number().int().min(0).max(240),
  schedule: z.object({ start: hm, end: hm, timezone: z.string().max(60), weekdays: z.array(z.number().int().min(0).max(6)).max(7) }),
  stages: z.array(z.discriminatedUnion('type', [leagueSchema, bracketSchema])).min(1).max(6),
  policies: z.record(z.string().max(60), z.string().max(2000)),
  lateEntry: z.object({ selfJoin: z.boolean(), untilPercent: z.number().int().min(0).max(100) }).optional(),
});

export const themeSchema = z
  .object({
    siteName: z.string().min(1).max(60),
    primary: hex,
    secondary: hex,
    accent: hex,
    bg: hex,
    surface: hex,
    text: hex,
    textMuted: hex,
    headingFont: z.enum(ALLOWED_FONTS),
    bodyFont: z.enum(ALLOWED_FONTS),
    baseSize: z.number().min(14).max(20),
    radius: z.number().min(0).max(16),
    overlay: z.number().min(0).max(0.95),
    cardStyle: z.enum(['plate', 'flat', 'glass']),
    mode: z.enum(['dark', 'light']),
    heroArt: z.string().max(80),
    logo: z.string().max(80),
    victoryArt: z.string().max(80),
    defeatArt: z.string().max(80),
    trophyArt: z.string().max(80),
    defaultAvatar: z.string().max(80),
    galleryStyle: z.enum(['masonry', 'grid']),
  })
  .partial();

export const resultSchema = z.object({
  outcome: z.enum(['a_win', 'b_win', 'draw', 'a_forfeit_win', 'b_forfeit_win', 'abandoned']),
  scoreA: z.number().min(-1e9).max(1e9).nullish(),
  scoreB: z.number().min(-1e9).max(1e9).nullish(),
  gamesA: z.number().int().min(0).max(9).nullish(),
  gamesB: z.number().int().min(0).max(9).nullish(),
  durationMinutes: z.number().int().min(0).max(1440).nullish(),
  mapId: z.string().max(40).nullish(),
  heroA: z.string().max(40).nullish(),
  heroB: z.string().max(40).nullish(),
  expectedVersion: z.number().int(),
  idempotencyKey: z.string().min(8).max(80),
  resolutionNote: z.string().max(500).nullish(),
  force: z.boolean().optional(),
});

export type ThemeInput = z.infer<typeof themeSchema>;
