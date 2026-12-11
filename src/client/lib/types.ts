import type { BracketDef, BracketStageConfig, TournamentConfig } from '../../shared/engine/types';
import type { StandingRow } from '../../shared/engine/standings';
import type { ThemeTokens } from '../../shared/defaults';

export type Role = 'owner' | 'admin' | 'moderator' | 'player' | 'spectator';

export interface Me {
  id: string;
  role: Role;
  timezone: string;
  playerId: string | null;
  displayName: string;
  identities: { provider: string; provider_username: string | null }[];
  hasPassword: boolean;
  hasPortrait: boolean;
}

export interface MeResponse {
  user: Me | null;
  needsSetup: boolean;
  accessMode: 'private' | 'public_view' | 'open';
  providers: { password: boolean; discord: boolean };
  environment: string;
}

export interface Participant {
  id: string;
  player_id: string;
  seed: number | null;
  faction_id: string | null;
  army_name: string | null;
  status: string;
  display_name: string;
  nickname: string | null;
  avatar_media_id: string | null;
  faction_name: string | null;
  faction_colour: string | null;
  faction_preset: string | null;
  faction_icon_media_id: string | null;
  isMe?: boolean;
  /** 2v2: the team's players. */
  members?: TeamMember[];
}

export interface TeamMember {
  player_id: string;
  display_name: string;
  avatar_media_id: string | null;
  faction_name: string | null;
  faction_colour: string | null;
  faction_preset: string | null;
  faction_icon_media_id?: string | null;
  /** The faction this member chose for this tournament (null = not chosen yet). */
  chosen_faction_id?: string | null;
  faction_locked_at?: string | null;
}

export interface Match {
  id: string;
  tournament_id: string;
  stage_id: string;
  bracket_key: string | null;
  round: number;
  round_label: string | null;
  sequence: number;
  participant_a: string | null;
  participant_b: string | null;
  best_of: number;
  status: 'pending' | 'scheduled' | 'in_progress' | 'completed' | 'needs_resolution' | 'cancelled' | 'bye';
  scheduled_at: string | null;
  schedule_confirmed: number;
  started_at: string | null;
  completed_at: string | null;
  room: string | null;
  title: string | null;
  cover_media_id: string | null;
  outcome: string | null;
  winner: string | null;
  score_a: number | null;
  score_b: number | null;
  games_a: number | null;
  games_b: number | null;
  duration_minutes: number | null;
  map_id: string | null;
  hero_a: string | null;
  hero_b: string | null;
  version: number;
  screenshots?: number;
  resolution_note: string | null;
}

export interface Stage {
  id: string;
  key: string;
  name: string;
  type: 'round_robin' | 'bracket';
  status: string;
  config: Record<string, unknown>;
  state: Record<string, unknown>;
}

export interface TournamentSummary {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  status: string;
  visibility: string;
  gameId: string;
  gameName?: string;
  startsAt: string | null;
  endsAt: string | null;
  config: TournamentConfig;
  rulesVersion: number;
  theme: Partial<ThemeTokens>;
  heroMediaId: string | null;
  gameVersion: string | null;
  championParticipantId: string | null;
  isSandbox: boolean;
  isDemo: boolean;
  version: number;
  discord: { guildUrl: string | null; posting?: boolean; rooms: { name: string; url?: string }[]; announceWebhook?: string; resultsWebhook?: string };
  participantCount?: number;
  played?: number;
  totalMatches?: number;
}

export interface TournamentDetail {
  tournament: TournamentSummary;
  game: { id: string; name: string; slug: string; terminology: Record<string, string>; theme: Partial<ThemeTokens>; banner_media_id: string | null } | null;
  stages: Stage[];
  participants: Participant[];
  matches: Match[];
  standings: { stageId: string; qualifyCount: number; rows: StandingRow[] } | null;
  bracket: { def: BracketDef; state: { seeds?: string[]; pools?: Record<string, string[]>; wildcard?: string | null; rematchWarnings?: string[] }; cfg: BracketStageConfig } | null;
  statuses: { player_id: string; state: string; match_id: string | null; updated_at: string }[];
  adjustments: { id: string; participant_id: string; points: number; reason: string; display_name: string; created_at: string }[];
  lateEntry: LateEntry;
  /** My opt-in invitation to this tournament, if an organiser sent one. */
  myInvite: 'invited' | 'declined' | null;
  serverTime: string;
}

export interface LateEntry {
  leagueStarted: boolean;
  percent: number;
  untilPercent: number;
  selfJoin: boolean;
  open: boolean;
  closed: boolean;
  newMatches: number;
  perPlayerAfter: number;
  maxParticipants: number;
  participants: number;
}

export interface MediaItem {
  id: string;
  width: number | null;
  height: number | null;
  caption: string | null;
  alt_text: string | null;
  variants: Record<string, { key: string; w?: number; h?: number }>;
  attachment_id?: string;
  featured?: number;
  uploader?: string | null;
  created_at?: string;
  created_by?: string;
  mime?: string;
  size?: number;
  original_filename?: string | null;
  entity_type?: string;
  entity_id?: string;
}
