import { roundRobin } from '../../shared/engine/roundRobin';
import { leagueProgressPercent, missingPairings, placeLatePairings, type ExistingLeagueMatch } from '../../shared/engine/lateEntry';
import { computeStandings, seedsFromStandings, type StandingRow } from '../../shared/engine/standings';
import { buildBracket } from '../../shared/engine/bracket';
import { downstreamOf, knockoutWinner, progressBracket } from '../../shared/engine/progression';
import type { BracketStageConfig, BracketState, EngineMatch, LeagueStageConfig, MatchStatus, Outcome, StageConfig, TournamentConfig } from '../../shared/engine/types';
import { HttpError, all, first, newId, nowIso, parseJson, run, slugify } from '../lib/util';
import { capacity } from '../../shared/invites';
import { audit, activity } from '../lib/audit';
import { requirePortraits } from './portrait';
import { emitEvent, cancelMatchDeliveries, scheduleMatchReminders } from './notify';
import type { SessionUser } from '../env';

export interface TournamentRow {
  id: string;
  community_id: string;
  game_id: string;
  slug: string;
  name: string;
  description: string | null;
  status: string;
  visibility: string;
  starts_at: string | null;
  ends_at: string | null;
  config: string;
  rules_version: number;
  theme: string | null;
  hero_media_id: string | null;
  game_version: string | null;
  discord: string | null;
  champion_participant_id: string | null;
  is_demo: number;
  is_sandbox: number;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface MatchRow {
  id: string;
  tournament_id: string;
  stage_id: string;
  bracket_key: string | null;
  round: number;
  round_label: string | null;
  sequence: number;
  participant_a: string | null;
  participant_b: string | null;
  source_a: string | null;
  source_b: string | null;
  best_of: number;
  status: MatchStatus;
  scheduled_at: string | null;
  schedule_confirmed: number;
  started_at: string | null;
  completed_at: string | null;
  room: string | null;
  title: string | null;
  cover_media_id: string | null;
  outcome: Outcome | null;
  winner: string | null;
  score_a: number | null;
  score_b: number | null;
  games_a: number | null;
  games_b: number | null;
  duration_minutes: number | null;
  map_id: string | null;
  hero_a: string | null;
  hero_b: string | null;
  game_version: string | null;
  resolution_note: string | null;
  reported_by: string | null;
  version: number;
  calendar_sequence: number;
  updated_at: string;
}

export interface StageRow {
  id: string;
  tournament_id: string;
  key: string;
  name: string;
  type: string;
  sort_order: number;
  status: string;
  config: string;
  state: string | null;
}

export const TRANSITIONS: Record<string, string[]> = {
  draft: ['registration_open', 'scheduled', 'active', 'cancelled'],
  registration_open: ['registration_closed', 'active', 'draft', 'cancelled'],
  registration_closed: ['scheduled', 'active', 'registration_open', 'cancelled'],
  scheduled: ['active', 'draft', 'cancelled'],
  active: ['paused', 'completed', 'cancelled'],
  paused: ['active', 'cancelled'],
  completed: ['archived', 'active'],
  archived: ['completed'],
  cancelled: ['draft', 'archived'],
};

export const toEngine = (m: MatchRow): EngineMatch => ({
  id: m.id,
  key: m.bracket_key,
  a: m.participant_a,
  b: m.participant_b,
  status: m.status,
  outcome: m.outcome,
  winner: m.winner,
  scoreA: m.score_a,
  scoreB: m.score_b,
  completedAt: m.completed_at,
});

export async function getTournament(db: D1Database, communityId: string, idOrSlug: string): Promise<TournamentRow> {
  const t = await first<TournamentRow>(db, 'SELECT * FROM tournaments WHERE community_id = ? AND (id = ? OR slug = ?) AND deleted_at IS NULL', communityId, idOrSlug, idOrSlug);
  if (!t) throw new HttpError(404, 'not_found', 'Tournament not found');
  return t;
}

export async function getStages(db: D1Database, tid: string) {
  return all<StageRow>(db, 'SELECT * FROM stages WHERE tournament_id = ? ORDER BY sort_order', tid);
}

export async function getParticipants(db: D1Database, tid: string) {
  return all<{
    id: string;
    player_id: string;
    seed: number | null;
    faction_id: string | null;
    army_name: string | null;
    status: string;
    display_name: string;
    nickname: string | null;
    avatar_media_id: string | null;
    user_id: string | null;
    faction_name: string | null;
    faction_colour: string | null;
    faction_preset: string | null;
    faction_icon_media_id: string | null;
  }>(
    db,
    `SELECT pa.id, pa.player_id, pa.seed, pa.faction_id, pa.army_name, pa.status,
            p.display_name, p.nickname, p.avatar_media_id, p.user_id,
            f.name faction_name, f.colour faction_colour, f.icon_preset faction_preset, f.icon_media_id faction_icon_media_id
       FROM participants pa JOIN players p ON p.id = pa.player_id LEFT JOIN factions f ON f.id = pa.faction_id
      WHERE pa.tournament_id = ? AND pa.status != 'removed' ORDER BY COALESCE(pa.seed, 999), p.display_name`,
    tid,
  );
}

export async function getMatches(db: D1Database, tid: string) {
  return all<MatchRow>(db, 'SELECT * FROM matches WHERE tournament_id = ? ORDER BY stage_id, round, sequence', tid);
}

export async function createTournament(
  db: D1Database,
  user: SessionUser,
  input: { gameId: string; name: string; description?: string; config: TournamentConfig; playerIds: { playerId: string; factionId?: string | null }[]; startsAt?: string | null; status?: string; isDemo?: boolean; isSandbox?: boolean; discord?: unknown; theme?: unknown },
): Promise<string> {
  const game = await first<{ id: string }>(db, 'SELECT id FROM games WHERE id = ? AND community_id = ?', input.gameId, user.communityId);
  if (!game) throw new HttpError(400, 'validation', 'Unknown game');
  // Player-count rules apply at launch; drafts and open registration may start with any number.
  validateConfig(input.config, input.status === 'active' ? input.playerIds.length : undefined);
  const id = newId('t_');
  let slug = slugify(input.name);
  if (await first(db, 'SELECT 1 FROM tournaments WHERE community_id = ? AND slug = ?', user.communityId, slug)) slug = `${slug}-${id.slice(-5)}`;
  const stmts: D1PreparedStatement[] = [
    db
      .prepare('INSERT INTO tournaments (id,community_id,game_id,slug,name,description,status,starts_at,config,created_by,is_demo,is_sandbox,discord,theme) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(id, user.communityId, input.gameId, slug, input.name, input.description ?? null, input.status ?? 'draft', input.startsAt ?? null, JSON.stringify(input.config), user.id, input.isDemo ? 1 : 0, input.isSandbox ? 1 : 0, input.discord ? JSON.stringify(input.discord) : null, input.theme ? JSON.stringify(input.theme) : null),
    db.prepare('INSERT INTO rule_versions (id,tournament_id,version,config,note,created_by) VALUES (?,?,?,?,?,?)').bind(newId('rv_'), id, 1, JSON.stringify(input.config), 'Initial rules', user.id),
  ];
  input.config.stages.forEach((s, i) => {
    stmts.push(db.prepare('INSERT INTO stages (id,tournament_id,key,name,type,sort_order,config) VALUES (?,?,?,?,?,?,?)').bind(newId('st_'), id, s.key, s.name, s.type, i, JSON.stringify(s)));
  });
  input.playerIds.forEach((p, i) => {
    stmts.push(db.prepare('INSERT INTO participants (id,tournament_id,player_id,seed,faction_id) VALUES (?,?,?,?,?)').bind(newId('pa_'), id, p.playerId, i + 1, p.factionId ?? null));
  });
  await db.batch(stmts);
  await audit(db, user.communityId, user.id, 'tournament.create', 'tournament', id, undefined, { name: input.name });
  return id;
}

export function validateConfig(cfg: TournamentConfig, participantCount?: number) {
  const errs: string[] = [];
  if (!cfg.stages.length) errs.push('A tournament needs at least one stage.');
  const keys = new Set<string>();
  cfg.stages.forEach((s, i) => {
    if (keys.has(s.key)) errs.push(`Duplicate stage key ${s.key}`);
    keys.add(s.key);
    if (s.type === 'round_robin') {
      if (s.encounters < 1 || s.encounters > 4) errs.push('Encounters per opponent must be 1–4.');
      if (participantCount !== undefined && s.qualifyCount > participantCount) errs.push(`${s.name}: ${s.qualifyCount} players qualify for the next stage, but only ${participantCount} have joined. Wait for more players, or lower “Players who qualify” in the Rules tab.`);
      const next = cfg.stages[i + 1];
      if (next?.type === 'bracket' && next.qualifiers > s.qualifyCount) errs.push(`${next.name} needs ${next.qualifiers} qualifiers but ${s.name} only qualifies ${s.qualifyCount}.`);
    } else {
      try {
        buildBracket(s);
      } catch (e) {
        errs.push(`${s.name}: ${(e as Error).message}`);
      }
      // A knockout-only bracket fills empty places with byes; fixed six-player formats need all six.
      const need = s.format === 'single_elimination' ? 2 : s.qualifiers;
      if (i === 0 && participantCount !== undefined && participantCount < need) errs.push(`${s.name} needs ${need} participants.`);
    }
  });
  if (cfg.concurrency < 1 || cfg.concurrency > 32) errs.push('Concurrent matches must be 1–32.');
  if (errs.length) throw new HttpError(400, 'invalid_config', errs.join(' '), errs);
}

/** Round label for a league match; open-pool leagues have no rounds. */
export function leagueLabel(sc: LeagueStageConfig, round: number) {
  return sc.flat ? 'League match' : `Round ${round}`;
}

function roomName(cfg: { rooms?: { name: string }[] } | null, seq: number) {
  const rooms = cfg?.rooms ?? [];
  if (rooms.length) return rooms[(seq - 1) % rooms.length].name;
  return `Match Room ${seq}`;
}

/** (Re)generate league fixtures. Completed matches are always preserved. */
export async function generateLeague(db: D1Database, user: SessionUser, tid: string): Promise<{ created: number; preserved: number }> {
  const t = await first<TournamentRow>(db, 'SELECT * FROM tournaments WHERE id = ?', tid);
  if (!t) throw new HttpError(404, 'not_found', 'Tournament not found');
  const cfg = parseJson<TournamentConfig>(t.config, null as never);
  const stage = (await getStages(db, tid)).find((s) => s.type === 'round_robin');
  if (!stage) throw new HttpError(400, 'no_league', 'This tournament has no league stage');
  const sc = parseJson<LeagueStageConfig>(stage.config, null as never);
  const parts = (await getParticipants(db, tid)).filter((p) => p.status === 'active');
  if (parts.length < 2) throw new HttpError(400, 'too_few', 'Add at least two participants first');
  if ((cfg.teamSize ?? 1) > 1) {
    const solo = await first<{ n: number }>(db, "SELECT COUNT(*) n FROM participants pa JOIN players p ON p.id = pa.player_id WHERE pa.tournament_id = ? AND pa.status = 'active' AND p.team_id IS NULL", tid);
    if (solo && solo.n > 0) throw new HttpError(409, 'unpaired', `This is a 2v2 tournament, but ${solo.n} player${solo.n === 1 ? ' is' : 's are'} entered on their own. Pair everyone into teams (Participants tab) or remove them, then generate fixtures.`);
  }
  validateConfig(cfg, parts.length); // e.g. a six-player playoff format needs at least six players
  const existing = await all<MatchRow>(db, 'SELECT * FROM matches WHERE stage_id = ?', stage.id);
  const keep = existing.filter((m) => m.status === 'completed' || m.status === 'in_progress');
  const pairCount = new Map<string, number>();
  for (const m of keep) {
    const k = [m.participant_a, m.participant_b].sort().join('|');
    pairCount.set(k, (pairCount.get(k) ?? 0) + 1);
  }
  const pairings = roundRobin(
    parts.map((p) => p.id),
    sc.encounters,
    cfg.concurrency,
  );
  const discord = parseJson<{ rooms?: { name: string }[] }>(t.discord, {});
  const stmts: D1PreparedStatement[] = [];
  const toDelete = existing.filter((m) => !keep.includes(m));
  for (const m of toDelete) stmts.push(db.prepare('DELETE FROM matches WHERE id = ?').bind(m.id));
  let created = 0;
  for (const p of pairings) {
    const k = [p.a, p.b].sort().join('|');
    const already = pairCount.get(k) ?? 0;
    if (already > 0) {
      pairCount.set(k, already - 1);
      continue;
    }
    created++;
    stmts.push(
      db
        .prepare('INSERT INTO matches (id,tournament_id,stage_id,round,round_label,sequence,participant_a,participant_b,best_of,status,room) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .bind(newId('m_'), tid, stage.id, p.round, leagueLabel(sc, p.round), p.sequence, p.a, p.b, sc.bestOf, 'pending', sc.flat ? null : roomName(discord, p.sequence)),
    );
  }
  stmts.push(db.prepare("UPDATE stages SET status = 'active' WHERE id = ?").bind(stage.id));
  await db.batch(stmts);
  await audit(db, t.community_id, user.id, 'league.generate', 'tournament', tid, { removed: toDelete.length }, { created, preserved: keep.length });
  return { created, preserved: keep.length };
}

const LATE_STATUSES = new Set(['scheduled', 'active', 'paused']);

/** Whether players can still join after fixtures exist, and what it costs. */
export async function lateEntryStatus(db: D1Database, t: TournamentRow) {
  const cfg = parseJson<TournamentConfig>(t.config, null as never);
  const rule = cfg.lateEntry ?? { selfJoin: false, untilPercent: 50 };
  const stage = (await getStages(db, t.id)).find((s) => s.type === 'round_robin');
  const sc = stage ? parseJson<LeagueStageConfig>(stage.config, null as never) : null;
  const ms = stage ? await all<ExistingLeagueMatch>(db, 'SELECT round, sequence, participant_a a, participant_b b, status FROM matches WHERE stage_id = ?', stage.id) : [];
  const active = await first<{ n: number }>(db, "SELECT COUNT(*) n FROM participants WHERE tournament_id = ? AND status = 'active'", t.id);
  const n = active?.n ?? 0;
  const percent = leagueProgressPercent(ms);
  const leagueStarted = ms.length > 0;
  const leagueOver = leagueStarted && ms.every((m) => ['completed', 'cancelled', 'bye'].includes(m.status));
  const playoffsStarted = !!(await first(db, "SELECT 1 FROM matches m JOIN stages s ON s.id = m.stage_id WHERE s.tournament_id = ? AND s.type = 'bracket' AND m.participant_a IS NOT NULL LIMIT 1", t.id));
  const beforeCutoff = percent < rule.untilPercent;
  return {
    leagueStarted,
    percent,
    untilPercent: rule.untilPercent,
    selfJoin: rule.selfJoin,
    /** League still running and under the cut-off. */
    open: leagueStarted && !leagueOver && !playoffsStarted && beforeCutoff && LATE_STATUSES.has(t.status),
    /** Hard stop even for admins: the league has finished or playoffs have begun. */
    closed: leagueOver || playoffsStarted,
    newMatches: n * (sc?.encounters ?? 1),
    perPlayerAfter: n * (sc?.encounters ?? 1),
    maxParticipants: cfg.maxParticipants,
    participants: n,
  };
}

/**
 * Adds only the league matches that are missing (e.g. for a late joiner). Existing matches,
 * their times, rooms and reminders are never touched. New matches go into upcoming rounds
 * where both players are free, otherwise into catch-up rounds at the end.
 */
export async function addMissingLeagueMatches(db: D1Database, actorId: string | null, tid: string): Promise<{ created: number; newRounds: number }> {
  const t = await first<TournamentRow>(db, 'SELECT * FROM tournaments WHERE id = ?', tid);
  if (!t) throw new HttpError(404, 'not_found', 'Tournament not found');
  const cfg = parseJson<TournamentConfig>(t.config, null as never);
  const stage = (await getStages(db, tid)).find((s) => s.type === 'round_robin');
  if (!stage) throw new HttpError(400, 'no_league', 'This tournament has no league stage');
  const sc = parseJson<LeagueStageConfig>(stage.config, null as never);
  const tcfg = parseJson<TournamentConfig>((await first<{ config: string }>(db, 'SELECT config FROM tournaments WHERE id = ?', tid))!.config, null as never);
  // In 2v2 events, players still waiting for a partner never get fixtures.
  const unpaired = (tcfg.teamSize ?? 1) > 1 ? new Set((await all<{ id: string }>(db, "SELECT pa.id FROM participants pa JOIN players p ON p.id = pa.player_id WHERE pa.tournament_id = ? AND p.team_id IS NULL", tid)).map((r) => r.id)) : new Set<string>();
  const parts = (await getParticipants(db, tid)).filter((p) => p.status === 'active' && !unpaired.has(p.id)).map((p) => p.id);
  const existing = await all<ExistingLeagueMatch>(db, 'SELECT round, sequence, participant_a a, participant_b b, status FROM matches WHERE stage_id = ?', stage.id);
  const missing = missingPairings(parts, existing, sc.encounters);
  if (!missing.length) return { created: 0, newRounds: 0 };
  const placed = placeLatePairings(existing, missing, cfg.concurrency);
  const lastRound = Math.max(0, ...existing.map((m) => m.round));
  const discord = parseJson<{ rooms?: { name: string }[] }>(t.discord, {});
  await db.batch(
    placed.map((p) =>
      db
        .prepare('INSERT INTO matches (id,tournament_id,stage_id,round,round_label,sequence,participant_a,participant_b,best_of,status,room) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .bind(newId('m_'), tid, stage.id, p.round, leagueLabel(sc, p.round), p.sequence, p.a, p.b, sc.bestOf, 'pending', sc.flat ? null : roomName(discord, p.sequence)),
    ),
  );
  const newRounds = new Set(placed.filter((p) => p.round > lastRound).map((p) => p.round)).size;
  await audit(db, t.community_id, actorId, 'league.late_entry', 'tournament', tid, undefined, { created: placed.length, newRounds });
  return { created: placed.length, newRounds };
}

/** Adds a player to a tournament; if the league is under way, creates their fixtures too. */
export async function addParticipant(
  db: D1Database,
  actorId: string | null,
  t: TournamentRow,
  playerId: string,
  factionId: string | null,
  opts: { overrideCutoff?: boolean; selfJoin?: boolean; enforceMax?: boolean; requirePortrait?: boolean } = {},
): Promise<{ added: boolean; created: number; newRounds: number; raisedMax?: number }> {
  const late = await lateEntryStatus(db, t);
  if (['completed', 'archived', 'cancelled'].includes(t.status)) throw new HttpError(409, 'closed', `This tournament is ${t.status === 'cancelled' ? 'cancelled' : 'over'}, so no one can join it.`);
  // Also covers knockout-only events, where a newcomer would have no place in the bracket.
  if (late.closed) throw new HttpError(409, 'late_closed', 'The league has finished or the playoffs have started, so no one can join this tournament now.');
  if (late.leagueStarted) {
    if (opts.selfJoin && !late.selfJoin) throw new HttpError(409, 'late_closed', 'Joining after the start is by organiser approval only. Ask an organiser to add you.');
    if (late.percent >= late.untilPercent && !opts.overrideCutoff)
      throw new HttpError(409, 'late_cutoff', `The league is ${late.percent}% played, past the ${late.untilPercent}% late-entry cut-off.`);
  }
  const existing = await first<{ id: string; status: string }>(db, 'SELECT id, status FROM participants WHERE tournament_id = ? AND player_id = ?', t.id, playerId);
  if (existing?.status === 'active') return { added: false, created: 0, newRounds: 0 };
  if (opts.requirePortrait) await requirePortraits(db, [playerId], playerId);
  // 2v2: someone joining alone (e.g. by invitation) is entered as "waiting for a partner".
  // They get no fixtures; fixtures can't be generated until everyone is in a team.
  let awaitingPartner = false;
  const tc = parseJson<TournamentConfig>(t.config, null as never);
  const teamSize = tc.teamSize ?? 1;
  if (teamSize > 1) {
    const pl = await first<{ team_id: string | null }>(db, 'SELECT team_id FROM players WHERE id = ?', playerId);
    awaitingPartner = !pl?.team_id;
    // Already in a team here: a second, solo entry would double-book them.
    if (awaitingPartner && (await first(db, "SELECT 1 FROM participants pa JOIN players tp ON tp.id = pa.player_id JOIN team_members tm ON tm.team_id = tp.team_id WHERE pa.tournament_id = ? AND pa.status = 'active' AND tm.player_id = ?", t.id, playerId)))
      return { added: false, created: 0, newRounds: 0 };
  }
  let raisedMax: number | undefined;
  // Places are counted in people: someone waiting for a partner takes half a 2v2 team's place.
  const entries = await all<{ isTeam: number }>(db, "SELECT p.team_id IS NOT NULL isTeam FROM participants pa JOIN players p ON p.id = pa.player_id WHERE pa.tournament_id = ? AND pa.status = 'active'", t.id);
  const cap = capacity(entries.map((e) => ({ isTeam: !!e.isTeam })), tc.maxParticipants, teamSize);
  const needs = teamSize > 1 && !awaitingPartner ? teamSize : 1;
  if (needs > cap.left) {
    if (opts.selfJoin || opts.enforceMax) throw new HttpError(409, 'full', 'This tournament is full');
    tc.maxParticipants = raisedMax = Math.ceil((cap.used + needs) / teamSize);
    await run(db, 'UPDATE tournaments SET config = ?, updated_at = ? WHERE id = ?', JSON.stringify(tc), nowIso(), t.id);
  }
  const count = await first<{ n: number }>(db, 'SELECT COUNT(*) n FROM participants WHERE tournament_id = ?', t.id);
  if (existing) await run(db, "UPDATE participants SET status = 'active', faction_id = COALESCE(?, faction_id) WHERE id = ?", factionId, existing.id);
  else await run(db, 'INSERT OR IGNORE INTO participants (id,tournament_id,player_id,seed,faction_id) VALUES (?,?,?,?,?)', newId('pa_'), t.id, playerId, (count?.n ?? 0) + 1, factionId);
  if (!late.leagueStarted || awaitingPartner) return { added: true, created: 0, newRounds: 0, raisedMax };
  const r = await addMissingLeagueMatches(db, actorId, t.id);
  const p = await first<{ display_name: string }>(db, 'SELECT display_name FROM players WHERE id = ?', playerId);
  await activity(db, { communityId: t.community_id, tournamentId: t.id, kind: 'late_entry', actorId, entityType: 'player', entityId: playerId, data: { name: p?.display_name, matches: r.created } });
  return { added: true, ...r, raisedMax };
}

export async function leagueStandings(db: D1Database, tid: string): Promise<{ stage: StageRow; cfg: LeagueStageConfig; rows: (StandingRow & { participant: Awaited<ReturnType<typeof getParticipants>>[number] })[] } | null> {
  const stage = (await getStages(db, tid)).find((s) => s.type === 'round_robin');
  if (!stage) return null;
  const cfg = parseJson<LeagueStageConfig>(stage.config, null as never);
  const parts = await getParticipants(db, tid);
  const active = parts.filter((p) => p.status !== 'removed');
  const ms = await all<MatchRow>(db, 'SELECT * FROM matches WHERE stage_id = ?', stage.id);
  const adj = await all<{ participant_id: string; points: number }>(db, 'SELECT participant_id, points FROM point_adjustments WHERE stage_id = ? OR (stage_id IS NULL AND tournament_id = ?)', stage.id, tid);
  const byId = new Map(active.map((p) => [p.id, p]));
  const rows = computeStandings(
    active.map((p) => p.id),
    ms.map(toEngine),
    cfg,
    adj.map((a) => ({ participantId: a.participant_id, points: a.points })),
    (id) => byId.get(id)?.display_name ?? id,
  );
  return { stage, cfg, rows: rows.map((r) => ({ ...r, participant: byId.get(r.participantId)! })) };
}

async function bracketContext(db: D1Database, stage: StageRow) {
  const cfg = parseJson<BracketStageConfig>(stage.config, null as never);
  const state = parseJson<BracketState & { seeds?: string[] }>(stage.state, {});
  const def = buildBracket(cfg);
  const rows = await all<MatchRow>(db, 'SELECT * FROM matches WHERE stage_id = ?', stage.id);
  const byKey = new Map(rows.filter((r) => r.bracket_key).map((r) => [r.bracket_key!, r]));
  return { cfg, state, def, rows, byKey };
}

/** Create playoff matches from final league standings (or manual seeds). */
export async function generatePlayoffs(db: D1Database, user: SessionUser, tid: string, opts: { manualSeeds?: string[]; force?: boolean } = {}) {
  const stages = await getStages(db, tid);
  const stage = stages.find((s) => s.type === 'bracket');
  if (!stage) throw new HttpError(400, 'no_playoffs', 'This tournament has no playoff stage');
  const existing = await first<{ n: number }>(db, 'SELECT COUNT(*) n FROM matches WHERE stage_id = ?', stage.id);
  if (existing && existing.n > 0) throw new HttpError(409, 'exists', 'Playoffs already exist. Reset the playoffs first.');
  const cfg = parseJson<BracketStageConfig>(stage.config, null as never);
  let seeds = opts.manualSeeds;
  if (!seeds) {
    const st = await leagueStandings(db, tid);
    if (!st) {
      // Knockout only: seed from the participant list (seed order, then name).
      const parts = (await getParticipants(db, tid)).filter((p) => p.status === 'active');
      if (parts.length < 2) throw new HttpError(400, 'too_few', 'Add at least two participants first');
      // Size the bracket to the players who actually joined; byes fill it to the next power of two.
      if (cfg.format === 'single_elimination' && cfg.qualifiers !== parts.length) {
        cfg.qualifiers = parts.length;
        await run(db, 'UPDATE stages SET config = ? WHERE id = ?', JSON.stringify(cfg), stage.id);
        const tr = await first<{ config: string }>(db, 'SELECT config FROM tournaments WHERE id = ?', tid);
        const tc = parseJson<TournamentConfig>(tr!.config, null as never);
        tc.stages = tc.stages.map((x) => (x.key === cfg.key ? cfg : x));
        await run(db, 'UPDATE tournaments SET config = ? WHERE id = ?', JSON.stringify(tc), tid);
      }
      if (parts.length < cfg.qualifiers) throw new HttpError(409, 'too_few', `${stage.name} needs ${cfg.qualifiers} players`);
      seeds = parts.slice(0, cfg.qualifiers).map((p) => p.id);
    }
  }
  if (!seeds) {
    const st = (await leagueStandings(db, tid))!;
    const unplayed = st.rows.some((r) => r.remaining > 0);
    if (unplayed && !opts.force) throw new HttpError(409, 'league_incomplete', 'League matches are still outstanding. Generate anyway?', { canForce: true });
    const s = seedsFromStandings(st.rows, cfg.qualifiers);
    if (!s) throw new HttpError(409, 'unresolved_tie', 'A tie affects qualification or seeding. Resolve it with an "Administrator determination" order or a tiebreak match first.');
    seeds = s;
  }
  if (seeds.length < cfg.qualifiers && cfg.format !== 'single_elimination') throw new HttpError(400, 'validation', `Need ${cfg.qualifiers} seeds`);
  const def = buildBracket(cfg);
  const t = await first<TournamentRow>(db, 'SELECT * FROM tournaments WHERE id = ?', tid);
  const discord = parseJson<{ rooms?: { name: string }[] }>(t!.discord, {});
  const stmts = def.matches.map((md, i) =>
    db
      .prepare('INSERT INTO matches (id,tournament_id,stage_id,bracket_key,round,round_label,sequence,source_a,source_b,best_of,status,room) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(newId('m_'), tid, stage.id, md.key, md.round, md.label, i + 1, JSON.stringify(md.a), JSON.stringify(md.b), md.bestOf, 'pending', roomName(discord, (i % Math.max(1, discord.rooms?.length ?? 3)) + 1)),
  );
  stmts.push(db.prepare("UPDATE stages SET status = 'active', state = ? WHERE id = ?").bind(JSON.stringify({ seeds }), stage.id));
  const league = stages.find((s) => s.type === 'round_robin');
  if (league) stmts.push(db.prepare("UPDATE stages SET status = 'completed' WHERE id = ?").bind(league.id));
  await db.batch(stmts);
  await audit(db, t!.community_id, user.id, 'playoffs.generate', 'tournament', tid, undefined, { seeds });
  await progress(db, tid);
  await emitEvent(db, { communityId: t!.community_id, tournamentId: tid, type: 'playoffs_generated', entityId: stage.id, sandbox: !!t!.is_sandbox });
  await activity(db, { communityId: t!.community_id, tournamentId: tid, kind: 'playoffs_generated', actorId: user.id, entityType: 'tournament', entityId: tid });
  return { seeds };
}

/** Fill bracket slots from sources, handle byes, crown champions. Returns conflicts and warnings. */
export async function progress(db: D1Database, tid: string): Promise<{ conflicts: string[]; warnings: string[] }> {
  const stage = (await getStages(db, tid)).find((s) => s.type === 'bracket');
  if (!stage) return { conflicts: [], warnings: [] };
  const ctx = await bracketContext(db, stage);
  if (!ctx.rows.length) return { conflicts: [], warnings: [] };
  const seeds = ctx.state.seeds ?? [];
  let changed = true;
  let result = { conflicts: [] as string[], warnings: [] as string[] };
  let state: BracketState = ctx.state;
  // Iterate because byes can cascade.
  for (let guard = 0; changed && guard < 8; guard++) {
    changed = false;
    const engineMatches = new Map([...ctx.byKey.entries()].map(([k, r]) => [k, toEngine(r)]));
    const res = progressBracket(ctx.def, { seeds, matches: engineMatches, state, cfg: ctx.cfg, rng: () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32 });
    state = res.state;
    result = { conflicts: res.conflicts, warnings: res.warnings };
    const stmts: D1PreparedStatement[] = [];
    for (const md of ctx.def.matches) {
      const row = ctx.byKey.get(md.key);
      if (!row || row.status === 'completed' || row.status === 'needs_resolution') continue;
      const a = res.assignments.get(md.key)!;
      // Seeds beyond the qualifier count are byes in single elimination.
      const aBye = md.a.kind === 'seed' && md.a.seed > seeds.length;
      const bBye = md.b.kind === 'seed' && md.b.seed > seeds.length;
      let status: MatchStatus = row.status;
      let winner: string | null = row.winner;
      if ((aBye && a.b) || (bBye && a.a)) {
        status = 'bye';
        winner = a.a ?? a.b;
      } else if (a.a && a.b) {
        status = row.scheduled_at ? 'scheduled' : row.status === 'in_progress' ? 'in_progress' : 'pending';
      } else status = 'pending';
      if (a.a !== row.participant_a || a.b !== row.participant_b || status !== row.status || winner !== row.winner) {
        stmts.push(db.prepare('UPDATE matches SET participant_a = ?, participant_b = ?, status = ?, winner = ?, updated_at = ? WHERE id = ?').bind(a.a, a.b, status, winner, nowIso(), row.id));
        Object.assign(row, { participant_a: a.a, participant_b: a.b, status, winner });
        changed = true;
      }
    }
    if (stmts.length) await db.batch(stmts);
  }
  await run(db, 'UPDATE stages SET state = ? WHERE id = ?', JSON.stringify({ ...state, seeds, rematchWarnings: result.warnings }), stage.id);
  // Champion
  const final = ctx.byKey.get('F');
  const t = await first<TournamentRow>(db, 'SELECT * FROM tournaments WHERE id = ?', tid);
  if (final && final.status === 'completed' && final.winner && t && t.champion_participant_id !== final.winner) {
    await run(db, "UPDATE tournaments SET champion_participant_id = ?, status = 'completed', ends_at = COALESCE(ends_at, ?), updated_at = ? WHERE id = ?", final.winner, nowIso(), nowIso(), tid);
    await run(db, "UPDATE stages SET status = 'completed' WHERE id = ?", stage.id);
    await emitEvent(db, { communityId: t.community_id, tournamentId: tid, type: 'champion_crowned', entityId: final.winner, sandbox: !!t.is_sandbox });
    await activity(db, { communityId: t.community_id, tournamentId: tid, kind: 'champion_crowned', entityType: 'participant', entityId: final.winner });
  } else if (final && final.status !== 'completed' && t?.champion_participant_id) {
    await run(db, "UPDATE tournaments SET champion_participant_id = NULL, status = 'active' WHERE id = ?", tid);
  }
  return result;
}

export interface ResultInput {
  outcome: Outcome;
  scoreA?: number | null;
  scoreB?: number | null;
  gamesA?: number | null;
  gamesB?: number | null;
  durationMinutes?: number | null;
  mapId?: string | null;
  heroA?: string | null;
  heroB?: string | null;
  expectedVersion: number;
  idempotencyKey: string;
  resolutionNote?: string | null;
  force?: boolean;
}

export async function canActOnMatch(db: D1Database, user: SessionUser, m: MatchRow): Promise<boolean> {
  if (['owner', 'admin', 'moderator'].includes(user.role)) return true;
  if (!user.playerId || user.role === 'spectator') return false;
  const p = await first<{ n: number }>(
    db,
    `SELECT COUNT(*) n FROM participants WHERE id IN (?,?) AND (player_id = ?3
       OR player_id IN (SELECT pl.id FROM players pl JOIN team_members tm ON tm.team_id = pl.team_id WHERE tm.player_id = ?3))`,
    m.participant_a,
    m.participant_b,
    user.playerId,
  );
  return !!p && p.n > 0;
}

export async function reportResult(db: D1Database, user: SessionUser, matchId: string, r: ResultInput) {
  const m = await first<MatchRow>(db, 'SELECT * FROM matches WHERE id = ?', matchId);
  if (!m) throw new HttpError(404, 'not_found', 'Match not found');
  const t = await first<TournamentRow>(db, 'SELECT * FROM tournaments WHERE id = ? AND community_id = ?', m.tournament_id, user.communityId);
  if (!t) throw new HttpError(404, 'not_found', 'Match not found');
  if (!(await canActOnMatch(db, user, m))) throw new HttpError(403, 'forbidden', 'You can only report results for your own matches');
  if (['paused', 'archived', 'cancelled'].includes(t.status) && !['owner', 'admin'].includes(user.role)) throw new HttpError(409, 'locked', `The tournament is ${t.status}`);
  // Idempotency: a repeated submission returns the stored outcome.
  const dup = await first<{ id: string }>(db, 'SELECT id FROM result_history WHERE idempotency_key = ?', r.idempotencyKey);
  if (dup) return { match: await first<MatchRow>(db, 'SELECT * FROM matches WHERE id = ?', matchId), duplicate: true, warnings: [] as string[] };
  if (!m.participant_a || !m.participant_b) throw new HttpError(409, 'not_ready', 'Both participants must be known before a result can be reported');
  if (m.version !== r.expectedVersion && !r.force) {
    throw new HttpError(409, 'stale', 'This match was updated since you opened it. Review the current result before overwriting.', { current: publicMatchResult(m) });
  }
  const stage = await first<StageRow>(db, 'SELECT * FROM stages WHERE id = ?', m.stage_id);
  const sc = parseJson<StageConfig>(stage!.config, null as never);
  let status: MatchStatus = 'completed';
  let winnerSide: 'a' | 'b' | null = null;
  if (sc.type === 'bracket') {
    winnerSide = knockoutWinner({ ...r, bestOf: m.best_of }, sc.drawResolution);
    if (!winnerSide) status = 'needs_resolution';
  } else {
    if (r.outcome === 'a_win' || r.outcome === 'a_forfeit_win') winnerSide = 'a';
    if (r.outcome === 'b_win' || r.outcome === 'b_forfeit_win') winnerSide = 'b';
    if (m.best_of > 1 && typeof r.gamesA === 'number' && typeof r.gamesB === 'number') {
      if (r.gamesA === r.gamesB) r.outcome = 'draw';
      else r.outcome = r.gamesA > r.gamesB ? 'a_win' : 'b_win';
      winnerSide = r.outcome === 'draw' ? null : r.outcome === 'a_win' ? 'a' : 'b';
    }
  }
  const winner = winnerSide === 'a' ? m.participant_a : winnerSide === 'b' ? m.participant_b : null;
  const now = nowIso();
  const prev = publicMatchResult(m);
  const next = { outcome: r.outcome, winner, scoreA: r.scoreA ?? null, scoreB: r.scoreB ?? null, gamesA: r.gamesA ?? null, gamesB: r.gamesB ?? null, status };
  const res = await db.batch([
    db
      .prepare(
        `UPDATE matches SET outcome = ?, winner = ?, status = ?, score_a = ?, score_b = ?, games_a = ?, games_b = ?, duration_minutes = ?, map_id = COALESCE(?, map_id),
          hero_a = COALESCE(?, hero_a), hero_b = COALESCE(?, hero_b), completed_at = COALESCE(completed_at, ?), reported_by = ?, resolution_note = ?,
          version = version + 1, updated_at = ? WHERE id = ? AND version = ?`,
      )
      .bind(r.outcome, winner, status, r.scoreA ?? null, r.scoreB ?? null, r.gamesA ?? null, r.gamesB ?? null, r.durationMinutes ?? null, r.mapId ?? null, r.heroA ?? null, r.heroB ?? null, now, user.id, r.resolutionNote ?? null, now, matchId, m.version),
    db.prepare('INSERT INTO result_history (id,match_id,previous,next,changed_by,idempotency_key) VALUES (?,?,?,?,?,?)').bind(newId('rh_'), matchId, JSON.stringify(prev), JSON.stringify(next), user.id, r.idempotencyKey),
  ]);
  if (!res[0].meta.changes) throw new HttpError(409, 'stale', 'This match was updated at the same moment. Please review and resubmit.');
  // Series games, when provided as a score line.
  if (m.best_of > 1 && typeof r.gamesA === 'number' && typeof r.gamesB === 'number') {
    const stmts = [db.prepare('DELETE FROM match_games WHERE match_id = ?').bind(matchId)];
    let n = 0;
    for (let i = 0; i < r.gamesA; i++) stmts.push(db.prepare('INSERT INTO match_games (id,match_id,game_number,winner) VALUES (?,?,?,?)').bind(newId('g_'), matchId, ++n, 'a'));
    for (let i = 0; i < r.gamesB; i++) stmts.push(db.prepare('INSERT INTO match_games (id,match_id,game_number,winner) VALUES (?,?,?,?)').bind(newId('g_'), matchId, ++n, 'b'));
    await db.batch(stmts);
  }
  await run(db, "DELETE FROM player_status WHERE tournament_id = ? AND match_id = ?", t.id, matchId);
  const warnings: string[] = [];
  const amended = prev.outcome !== null;
  if (sc.type === 'round_robin') {
    const remaining = await first<{ n: number }>(db, "SELECT COUNT(*) n FROM matches WHERE stage_id = ? AND status NOT IN ('completed','cancelled','bye')", m.stage_id);
    if (remaining && remaining.n === 0) await run(db, "UPDATE stages SET status = 'completed' WHERE id = ?", m.stage_id);
    const po = await first<{ n: number }>(db, "SELECT COUNT(*) n FROM matches m JOIN stages s ON s.id = m.stage_id WHERE s.tournament_id = ? AND s.type = 'bracket'", t.id);
    if (amended && po && po.n > 0) warnings.push('Playoffs were already generated from the league table. Seeding has not changed; reset the playoffs to re-seed from the amended table.');
  } else {
    const p = await progress(db, t.id);
    if (p.conflicts.length) warnings.push(`Downstream matches now disagree with this result: ${p.conflicts.join(', ')}. Reset affected matches in Administration.`);
  }
  if (t.status === 'scheduled' || t.status === 'draft') await run(db, "UPDATE tournaments SET status = 'active' WHERE id = ?", t.id);
  await cancelMatchDeliveries(db, matchId, 'match completed');
  await emitEvent(db, { communityId: t.community_id, tournamentId: t.id, type: amended ? 'result_amended' : 'match_completed', entityId: matchId, sandbox: !!t.is_sandbox });
  if (!amended) await activity(db, { communityId: t.community_id, tournamentId: t.id, kind: 'match_completed', actorId: user.id, entityType: 'match', entityId: matchId });
  await audit(db, t.community_id, user.id, amended ? 'result.amend' : 'result.report', 'match', matchId, prev, next);
  return { match: await first<MatchRow>(db, 'SELECT * FROM matches WHERE id = ?', matchId), duplicate: false, warnings };
}

export function publicMatchResult(m: MatchRow) {
  return { outcome: m.outcome, winner: m.winner, scoreA: m.score_a, scoreB: m.score_b, gamesA: m.games_a, gamesB: m.games_b, status: m.status, version: m.version };
}

export async function snapshot(db: D1Database, user: SessionUser | null, tid: string, reason: string) {
  const data = await exportTournament(db, tid);
  await run(db, 'INSERT INTO snapshots (id,tournament_id,reason,data,created_by) VALUES (?,?,?,?,?)', newId('snap_'), tid, reason, JSON.stringify(data), user?.id ?? null);
}

export async function exportTournament(db: D1Database, tid: string) {
  const [t] = await all<TournamentRow>(db, 'SELECT * FROM tournaments WHERE id = ?', tid);
  return {
    schemaVersion: 1,
    exportedAt: nowIso(),
    tournament: { ...t, discord: null },
    stages: await all(db, 'SELECT * FROM stages WHERE tournament_id = ?', tid),
    participants: await all(db, 'SELECT pa.*, p.display_name FROM participants pa JOIN players p ON p.id = pa.player_id WHERE pa.tournament_id = ?', tid),
    matches: await all(db, 'SELECT * FROM matches WHERE tournament_id = ?', tid),
    games: await all(db, 'SELECT g.* FROM match_games g JOIN matches m ON m.id = g.match_id WHERE m.tournament_id = ?', tid),
    adjustments: await all(db, 'SELECT * FROM point_adjustments WHERE tournament_id = ?', tid),
    ruleVersions: await all(db, 'SELECT * FROM rule_versions WHERE tournament_id = ?', tid),
  };
}

type Export = Awaited<ReturnType<typeof exportTournament>>;

/** Restore competitive state (stages, participants, matches, adjustments) from a snapshot. Emits no events. */
export async function restoreSnapshot(db: D1Database, user: SessionUser, tid: string, snapshotId: string) {
  const s = await first<{ data: string }>(db, 'SELECT data FROM snapshots WHERE id = ? AND tournament_id = ?', snapshotId, tid);
  if (!s) throw new HttpError(404, 'not_found', 'Snapshot not found');
  const data = JSON.parse(s.data) as Export;
  if (data.schemaVersion !== 1) throw new HttpError(400, 'incompatible', 'Snapshot schema is not compatible');
  await snapshot(db, user, tid, 'Before restoring snapshot');
  const ins = (table: string, row: Record<string, unknown>) => {
    const cols = Object.keys(row).filter((k) => k !== 'display_name');
    return db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).bind(...cols.map((k) => row[k] ?? null));
  };
  const stmts: D1PreparedStatement[] = [
    db.prepare('DELETE FROM point_adjustments WHERE tournament_id = ?').bind(tid),
    db.prepare('DELETE FROM matches WHERE tournament_id = ?').bind(tid),
    db.prepare('DELETE FROM stages WHERE tournament_id = ?').bind(tid),
    db.prepare("UPDATE participants SET status = 'removed' WHERE tournament_id = ?").bind(tid),
  ];
  for (const st of data.stages as Record<string, unknown>[]) stmts.push(ins('stages', st));
  for (const p of data.participants as Record<string, unknown>[]) {
    stmts.push(db.prepare('UPDATE participants SET status = ?, seed = ?, faction_id = ? WHERE id = ?').bind(p.status, p.seed, p.faction_id, p.id));
  }
  for (const m of data.matches as Record<string, unknown>[]) stmts.push(ins('matches', m));
  for (const g of data.games as Record<string, unknown>[]) stmts.push(ins('match_games', g));
  for (const a of data.adjustments as Record<string, unknown>[]) stmts.push(ins('point_adjustments', a));
  stmts.push(db.prepare('UPDATE tournaments SET config = ?, status = ?, champion_participant_id = ? WHERE id = ?').bind((data.tournament as TournamentRow).config, (data.tournament as TournamentRow).status, (data.tournament as TournamentRow).champion_participant_id, tid));
  await db.batch(stmts);
  await run(db, "UPDATE deliveries SET status = 'cancelled', last_error = 'snapshot restored' WHERE tournament_id = ? AND status = 'pending'", tid);
  await audit(db, user.communityId, user.id, 'snapshot.restore', 'tournament', tid, undefined, { snapshotId });
}

export async function resetMatch(db: D1Database, user: SessionUser, matchId: string, cascade: boolean) {
  const m = await first<MatchRow>(db, 'SELECT * FROM matches WHERE id = ?', matchId);
  if (!m) throw new HttpError(404, 'not_found', 'Match not found');
  await snapshot(db, user, m.tournament_id, `Before resetting match ${m.bracket_key ?? m.round_label ?? m.id}`);
  const keys = [m.id];
  if (m.bracket_key && cascade) {
    const stage = await first<StageRow>(db, 'SELECT * FROM stages WHERE id = ?', m.stage_id);
    const def = buildBracket(parseJson<BracketStageConfig>(stage!.config, null as never));
    const down = downstreamOf(def, m.bracket_key);
    const rows = await all<{ id: string }>(db, `SELECT id FROM matches WHERE stage_id = ? AND bracket_key IN (${down.map(() => '?').join(',') || "''"})`, m.stage_id, ...down);
    keys.push(...rows.map((r) => r.id));
    // Pools fed by this match must be redrawn.
    const st = parseJson<BracketState & { seeds?: string[] }>(stage!.state, {});
    const affectedPools = def.pools.filter((p) => p.entrants.some((e) => 'match' in e && (e.match === m.bracket_key || down.includes(e.match))) || p.wildcardFrom?.includes(m.bracket_key!)).map((p) => p.key);
    for (const k of affectedPools) delete st.pools?.[k];
    if (affectedPools.length) st.wildcard = null;
    await run(db, 'UPDATE stages SET state = ? WHERE id = ?', JSON.stringify(st), m.stage_id);
  }
  await db.batch(
    keys.map((id) =>
      db
        .prepare(
          `UPDATE matches SET outcome = NULL, winner = NULL, status = CASE WHEN scheduled_at IS NULL THEN 'pending' ELSE 'scheduled' END, score_a = NULL, score_b = NULL,
           games_a = NULL, games_b = NULL, completed_at = NULL, started_at = NULL, version = version + 1, updated_at = ? WHERE id = ?`,
        )
        .bind(nowIso(), id),
    ),
  );
  await run(db, `DELETE FROM match_games WHERE match_id IN (${keys.map(() => '?').join(',')})`, ...keys);
  await audit(db, user.communityId, user.id, 'match.reset', 'match', matchId, publicMatchResult(m), { cascade: keys.length - 1 });
  await progress(db, m.tournament_id);
  return { reset: keys.length };
}

export async function resetPlayoffs(db: D1Database, user: SessionUser, tid: string) {
  const stage = (await getStages(db, tid)).find((s) => s.type === 'bracket');
  if (!stage) throw new HttpError(400, 'no_playoffs', 'No playoff stage');
  await snapshot(db, user, tid, 'Before resetting playoffs');
  await db.batch([
    db.prepare("UPDATE deliveries SET status = 'cancelled', last_error = 'playoffs reset' WHERE status = 'pending' AND match_id IN (SELECT id FROM matches WHERE stage_id = ?)").bind(stage.id),
    db.prepare('DELETE FROM matches WHERE stage_id = ?').bind(stage.id),
    db.prepare("UPDATE stages SET status = 'pending', state = NULL WHERE id = ?").bind(stage.id),
    db.prepare("UPDATE tournaments SET champion_participant_id = NULL, status = CASE WHEN status = 'completed' THEN 'active' ELSE status END WHERE id = ?").bind(tid),
  ]);
  await audit(db, user.communityId, user.id, 'playoffs.reset', 'tournament', tid);
}

export async function resetTournament(db: D1Database, user: SessionUser, tid: string) {
  await snapshot(db, user, tid, 'Before resetting the whole tournament');
  await db.batch([
    db.prepare("UPDATE deliveries SET status = 'cancelled', last_error = 'tournament reset' WHERE status = 'pending' AND tournament_id = ?").bind(tid),
    db.prepare('DELETE FROM matches WHERE tournament_id = ?').bind(tid),
    db.prepare('DELETE FROM point_adjustments WHERE tournament_id = ?').bind(tid),
    db.prepare("UPDATE stages SET status = 'pending', state = NULL WHERE tournament_id = ?").bind(tid),
    db.prepare("UPDATE tournaments SET champion_participant_id = NULL, status = 'draft' WHERE id = ?").bind(tid),
  ]);
  await audit(db, user.communityId, user.id, 'tournament.reset', 'tournament', tid);
}

export async function scheduleMatch(db: D1Database, user: SessionUser, matchId: string, at: string | null, opts: { confirmed: boolean; override?: boolean; room?: string | null }) {
  const m = await first<MatchRow>(db, 'SELECT * FROM matches WHERE id = ?', matchId);
  if (!m) throw new HttpError(404, 'not_found', 'Match not found');
  if (!(await canActOnMatch(db, user, m))) throw new HttpError(403, 'forbidden', 'Only the players or a moderator can reschedule this match');
  if (m.status === 'completed') throw new HttpError(409, 'completed', 'This match has already been played');
  const t = await first<TournamentRow>(db, 'SELECT * FROM tournaments WHERE id = ?', m.tournament_id);
  const cfg = parseJson<TournamentConfig>(t!.config, null as never);
  if (at) {
    const stage = await first<StageRow>(db, 'SELECT config FROM stages WHERE id = ?', m.stage_id);
    const dur = (parseJson<LeagueStageConfig>(stage!.config, null as never).maxDurationMinutes ?? 30) + (cfg.breakMinutes ?? 0);
    const start = new Date(at).getTime();
    const lo = new Date(start - dur * 60000).toISOString();
    const hi = new Date(start + dur * 60000).toISOString();
    const clashes = await all<{ id: string; room: string | null; participant_a: string; participant_b: string }>(
      db,
      `SELECT id, room, participant_a, participant_b FROM matches WHERE tournament_id = ? AND id != ? AND status NOT IN ('completed','cancelled','bye')
        AND scheduled_at > ? AND scheduled_at < ?`,
      m.tournament_id,
      m.id,
      lo,
      hi,
    );
    const room = opts.room ?? m.room;
    const playerClash = clashes.filter((x) => [x.participant_a, x.participant_b].some((p) => p && (p === m.participant_a || p === m.participant_b)));
    const roomClash = clashes.filter((x) => room && x.room === room);
    const overCap = clashes.length >= cfg.concurrency;
    if ((playerClash.length || roomClash.length || overCap) && !(opts.override && ['owner', 'admin', 'moderator'].includes(user.role))) {
      throw new HttpError(409, 'conflict', [playerClash.length ? 'A player already has a match at that time.' : '', roomClash.length ? `${room} is already booked then.` : '', overCap ? `Only ${cfg.concurrency} matches can run at once.` : ''].filter(Boolean).join(' '), {
        canOverride: ['owner', 'admin', 'moderator'].includes(user.role),
      });
    }
  }
  const wasScheduled = !!m.scheduled_at;
  await run(
    db,
    `UPDATE matches SET scheduled_at = ?, schedule_confirmed = ?, room = COALESCE(?, room), status = CASE WHEN status IN ('pending','scheduled') THEN CASE WHEN ? IS NULL THEN 'pending' ELSE 'scheduled' END ELSE status END,
       calendar_sequence = calendar_sequence + 1, version = version + 1, updated_at = ? WHERE id = ?`,
    at,
    opts.confirmed ? 1 : 0,
    opts.room ?? null,
    at,
    nowIso(),
    matchId,
  );
  await audit(db, t!.community_id, user.id, 'match.schedule', 'match', matchId, { at: m.scheduled_at }, { at, override: !!opts.override });
  await cancelMatchDeliveries(db, matchId, 'rescheduled');
  if (at && m.participant_a && m.participant_b) await scheduleMatchReminders(db, matchId);
  if (at) await emitEvent(db, { communityId: t!.community_id, tournamentId: t!.id, type: wasScheduled ? 'match_rescheduled' : 'match_scheduled', entityId: matchId, sandbox: !!t!.is_sandbox });
}

/** Admin dashboard: things that need a human. */
export async function healthIssues(db: D1Database, communityId: string) {
  const issues: { level: 'blocker' | 'warning'; text: string; link: string }[] = [];
  const ts = await all<TournamentRow>(db, "SELECT * FROM tournaments WHERE community_id = ? AND status IN ('active','scheduled','paused','draft','registration_open','registration_closed') AND deleted_at IS NULL AND is_sandbox = 0", communityId);
  const now = nowIso();
  for (const t of ts) {
    const link = `/admin/tournaments/${t.id}`;
    const nres = await all<MatchRow>(db, "SELECT * FROM matches WHERE tournament_id = ? AND status = 'needs_resolution'", t.id);
    nres.forEach((m) => issues.push({ level: 'blocker', text: `${t.name}: ${m.round_label ?? 'Knockout match'} ended in a draw and needs resolving`, link: `/matches/${m.id}` }));
    const overdue = await first<{ n: number }>(db, "SELECT COUNT(*) n FROM matches WHERE tournament_id = ? AND status = 'scheduled' AND scheduled_at < ?", t.id, new Date(Date.now() - 3 * 3600_000).toISOString());
    if (overdue && overdue.n) issues.push({ level: 'warning', text: `${t.name}: ${overdue.n} scheduled match(es) are overdue for a result`, link });
    const st = await leagueStandings(db, t.id);
    if (st && st.rows.some((r) => r.tieAffectsQualification) && st.rows.every((r) => r.remaining === 0)) issues.push({ level: 'blocker', text: `${t.name}: a league tie affects qualification`, link });
    const hook = parseJson<{ announceWebhook?: string }>(t.discord, {}).announceWebhook;
    if (t.status !== 'draft' && !hook) issues.push({ level: 'warning', text: `${t.name}: no Discord announcements webhook, so reminders and announcements can't be posted. Add one on its Discord tab`, link });
    const parts = await getParticipants(db, t.id);
    const cfg = parseJson<TournamentConfig>(t.config, null as never);
    if (parts.length < 2 && t.status !== 'registration_open') issues.push({ level: 'warning', text: `${t.name}: add participants`, link });
    if (cfg.factionLock && !t.status.startsWith('registration') && (cfg.teamSize ?? 1) <= 1 && parts.some((p) => !p.faction_id)) issues.push({ level: 'warning', text: `${t.name}: some players have not chosen a faction`, link });
    const league = (await getStages(db, t.id)).find((s) => s.type === 'round_robin');
    if (league) {
      const n = await first<{ n: number }>(db, 'SELECT COUNT(*) n FROM matches WHERE stage_id = ?', league.id);
      if (!n?.n && !['draft', 'registration_open', 'registration_closed'].includes(t.status)) issues.push({ level: 'blocker', text: `${t.name}: league fixtures have not been generated`, link });
    }
    const bstage = (await getStages(db, t.id)).find((s) => s.type === 'bracket');
    if (bstage) {
      const ctx = await bracketContext(db, bstage);
      const state = parseJson<{ rematchWarnings?: string[] }>(bstage.state, {});
      (state.rematchWarnings ?? []).forEach((w) => issues.push({ level: 'warning', text: `${t.name}: ${w}`, link }));
      if (ctx.cfg.wildcardCriterion === 'admin' && !ctx.state.wildcard && ctx.rows.filter((r) => r.round === 1 && r.status === 'completed').length === ctx.rows.filter((r) => r.round === 1).length && ctx.rows.length)
        issues.push({ level: 'blocker', text: `${t.name}: choose the wildcard`, link });
    }
    if (t.ends_at && t.ends_at < new Date(Date.now() + 3 * 86400_000).toISOString() && t.ends_at > now) issues.push({ level: 'warning', text: `${t.name}: tournament deadline is within 3 days`, link });
  }
  const failed = await first<{ n: number }>(db, "SELECT COUNT(*) n FROM deliveries WHERE status = 'failed' AND created_at > ?", new Date(Date.now() - 7 * 86400_000).toISOString());
  if (failed?.n) issues.push({ level: 'warning', text: `${failed.n} notification(s) failed in the last week`, link: '/admin/notifications' });
  const storage = await first<{ s: number }>(db, "SELECT COALESCE(SUM(size),0) s FROM media WHERE status = 'ready' AND community_id = ?", communityId);
  const cfgRow = await first<{ value: string }>(db, "SELECT value FROM site_config WHERE key = 'limits'");
  const limits = parseJson<{ storageWarnBytes?: number }>(cfgRow?.value, {});
  const warnAt = limits.storageWarnBytes ?? 8 * 1024 ** 3;
  if ((storage?.s ?? 0) > warnAt) issues.push({ level: 'warning', text: `Media storage is above your warning threshold (${((storage!.s) / 1024 ** 3).toFixed(1)} GB)`, link: '/admin/media' });
  return issues;
}
