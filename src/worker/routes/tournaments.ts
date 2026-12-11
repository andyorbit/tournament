import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { HttpError, all, body, first, hasRole, newId, nowIso, parseJson, requireRole, requireUser, run } from '../lib/util';
import { requireView } from '../lib/access';
import { rateLimit } from '../lib/rate';
import { createTeam, dissolveTeam, drawTeams, latestDraw, setMemberFaction, teamMembers } from '../services/teams';
import { audit, activity } from '../lib/audit';
import { tournamentConfigSchema, themeSchema } from '../../shared/schemas';
import type { BracketStageConfig, LeagueStageConfig, TournamentConfig } from '../../shared/engine/types';
import { buildBracket } from '../../shared/engine/bracket';
import { suggestSchedule } from '../../shared/engine/time';
import {
  TRANSITIONS,
  createTournament,
  exportTournament,
  generateLeague,
  generatePlayoffs,
  getMatches,
  getParticipants,
  getStages,
  addParticipant,
  getTournament,
  lateEntryStatus,
  leagueStandings,
  progress,
  resetPlayoffs,
  resetTournament,
  restoreSnapshot,
  scheduleMatch,
  snapshot,
  validateConfig,
  type TournamentRow,
} from '../services/tournament';
import { emitEvent, isDiscordWebhook } from '../services/notify';
import { declineInvite, inviteCandidates, inviteChannel, invitePlayers, optIn } from '../services/tournamentInvites';

export const tournaments = new Hono<AppEnv>();

function publicTournament(t: TournamentRow, isAdmin: boolean) {
  const discord = parseJson<{ announceWebhook?: string; resultsWebhook?: string; guildUrl?: string; rooms?: { name: string; url?: string }[] }>(t.discord, {});
  return {
    id: t.id,
    slug: t.slug,
    name: t.name,
    description: t.description,
    status: t.status,
    visibility: t.visibility,
    gameId: t.game_id,
    startsAt: t.starts_at,
    endsAt: t.ends_at,
    config: parseJson<TournamentConfig>(t.config, null as never),
    rulesVersion: t.rules_version,
    theme: parseJson(t.theme, {}),
    heroMediaId: t.hero_media_id,
    gameVersion: t.game_version,
    championParticipantId: t.champion_participant_id,
    isSandbox: !!t.is_sandbox,
    isDemo: !!t.is_demo,
    version: t.version,
    discord: { guildUrl: discord.guildUrl ?? null, rooms: discord.rooms ?? [], posting: !t.is_sandbox && !!(discord.resultsWebhook || discord.announceWebhook), ...(isAdmin ? { announceWebhook: discord.announceWebhook ?? '', resultsWebhook: discord.resultsWebhook ?? '' } : {}) },
  };
}

tournaments.get('/', async (c) => {
  await requireView(c);
  const u = c.get('user');
  const rows = await all<TournamentRow & { game_name: string; participants: number; played: number; total: number }>(
    c.env.DB,
    `SELECT t.*, g.name game_name,
       (SELECT COUNT(*) FROM participants WHERE tournament_id = t.id AND status = 'active') participants,
       (SELECT COUNT(*) FROM matches WHERE tournament_id = t.id AND status = 'completed') played,
       (SELECT COUNT(*) FROM matches WHERE tournament_id = t.id AND status != 'cancelled') total
     FROM tournaments t JOIN games g ON g.id = t.game_id
     WHERE t.community_id = ? AND t.deleted_at IS NULL AND (t.is_sandbox = 0 OR ?) AND (? OR t.visibility = 'public')
     ORDER BY CASE t.status WHEN 'active' THEN 0 WHEN 'scheduled' THEN 1 WHEN 'registration_open' THEN 2 WHEN 'paused' THEN 3 WHEN 'draft' THEN 4 WHEN 'completed' THEN 5 ELSE 6 END, t.created_at DESC`,
    c.get('communityId'),
    hasRole(u, 'admin') ? 1 : 0,
    u ? 1 : 0,
  );
  return c.json({
    tournaments: rows
      .filter((t) => t.status !== 'draft' || hasRole(u, 'admin'))
      .map((t) => ({ ...publicTournament(t, false), gameName: t.game_name, participantCount: t.participants, played: t.played, totalMatches: t.total })),
  });
});

/** Everything a tournament page needs in one request. */
/** Who can be invited to a tournament (or to one about to be created), and where the Discord post goes. */
tournaments.get('/invite-options', async (c) => {
  const u = requireRole(c, 'moderator');
  const tid = c.req.query('tournament') || null;
  const t = tid ? await getTournament(c.env.DB, u.communityId, tid) : null;
  const channel = await inviteChannel(c.env.DB, u.communityId, t?.id ?? null);
  return c.json({ players: await inviteCandidates(c.env.DB, u.communityId, t?.game_id ?? c.req.query('game') ?? '', t?.id ?? null), channel: channel ? { borrowedFrom: channel.borrowedFrom } : null });
});

tournaments.get('/:id', async (c) => {
  const t = await getTournament(c.env.DB, c.get('communityId'), c.req.param('id'));
  await requireView(c, { tournamentVisibility: t.visibility });
  const u = c.get('user');
  if (t.status === 'draft' && !hasRole(u, 'admin')) throw new HttpError(404, 'not_found', 'Tournament not found');
  const [stages, participants, matches, standings, game] = await Promise.all([
    getStages(c.env.DB, t.id),
    getParticipants(c.env.DB, t.id),
    getMatches(c.env.DB, t.id),
    leagueStandings(c.env.DB, t.id),
    first<{ id: string; name: string; slug: string; terminology: string | null; theme: string | null; banner_media_id: string | null }>(c.env.DB, 'SELECT id, name, slug, terminology, theme, banner_media_id FROM games WHERE id = ?', t.game_id),
  ]);
  const members = await teamMembers(c.env.DB, t.id);
  const covers = await all<{ entity_id: string; media_id: string }>(c.env.DB, "SELECT a.entity_id, a.media_id FROM attachments a JOIN media m ON m.id = a.media_id WHERE a.entity_type = 'match' AND a.featured = 1 AND m.status = 'ready' AND a.entity_id IN (SELECT id FROM matches WHERE tournament_id = ?)", t.id);
  const shotCounts = await all<{ entity_id: string; n: number }>(c.env.DB, "SELECT entity_id, COUNT(*) n FROM attachments WHERE entity_type = 'match' AND role = 'gallery' AND entity_id IN (SELECT id FROM matches WHERE tournament_id = ?) GROUP BY entity_id", t.id);
  const coverBy = new Map(covers.map((x) => [x.entity_id, x.media_id]));
  const shotsBy = new Map(shotCounts.map((x) => [x.entity_id, x.n]));
  const statuses = await all(c.env.DB, 'SELECT player_id, state, match_id, updated_at FROM player_status WHERE tournament_id = ?', t.id);
  const adjustments = await all(c.env.DB, 'SELECT a.*, p.display_name FROM point_adjustments a JOIN participants pa ON pa.id = a.participant_id JOIN players p ON p.id = pa.player_id WHERE a.tournament_id = ? ORDER BY a.created_at', t.id);
  const bracketStage = stages.find((s) => s.type === 'bracket');
  let bracket = null;
  if (bracketStage) {
    const cfg = parseJson<BracketStageConfig>(bracketStage.config, null as never);
    try {
      const def = buildBracket(cfg);
      bracket = { def, state: parseJson(bracketStage.state, {}), cfg };
    } catch {
      bracket = null;
    }
  }
  return c.json({
    tournament: publicTournament(t, hasRole(u, 'admin')),
    game: game ? { ...game, terminology: { faction: 'Faction', hero: 'Hero', map: 'Map', ...parseJson(game.terminology, {}) }, theme: parseJson(game.theme, {}) } : null,
    stages: stages.map((s) => ({ ...s, config: parseJson(s.config, {}), state: parseJson(s.state, {}) })),
    participants: participants.map((p) => {
      const mem = members.filter((x) => x.participant_id === p.id);
      return {
        ...p,
        user_id: undefined,
        isMe: !!u && (p.user_id === u.id || mem.some((x) => x.user_id === u.id)),
        members: mem.length ? mem.map(({ user_id: _u, participant_id: _p, ...x }) => x) : undefined,
      };
    }),
    matches: matches.map((m) => ({ ...m, cover_media_id: m.cover_media_id ?? coverBy.get(m.id) ?? null, screenshots: shotsBy.get(m.id) ?? 0 })),
    standings: standings ? { stageId: standings.stage.id, qualifyCount: standings.cfg.qualifyCount, rows: standings.rows.map(({ participant: _p, ...r }) => r) } : null,
    bracket,
    statuses,
    adjustments,
    lateEntry: await lateEntryStatus(c.env.DB, t),
    myInvite: u?.playerId ? ((await first<{ status: 'invited' | 'declined' }>(c.env.DB, 'SELECT status FROM tournament_invites WHERE tournament_id = ? AND player_id = ?', t.id, u.playerId))?.status ?? null) : null,
    serverTime: nowIso(),
  });
});

const createInput = z.object({
  gameId: z.string().max(40),
  name: z.string().min(1).max(80),
  description: z.string().max(4000).nullish(),
  config: tournamentConfigSchema,
  participants: z.array(z.object({ playerId: z.string().max(40), factionId: z.string().max(40).nullish() })).max(256),
  /** Team events: pairs to enter as teams (instead of participants). */
  teams: z.array(z.object({ a: z.string().max(40), b: z.string().max(40), name: z.string().trim().max(60).nullish() })).max(64).optional(),
  startsAt: z.string().datetime().nullish(),
  status: z.enum(['draft', 'registration_open', 'scheduled', 'active']).optional(),
  generate: z.boolean().optional(),
});

tournaments.post('/', async (c) => {
  const u = requireRole(c, 'admin');
  const b = await body(c, createInput);
  const teamEvent = (b.config.teamSize ?? 1) > 1;
  if (teamEvent && b.participants.length) throw new HttpError(400, 'team_event', 'In a 2v2 tournament players enter as teams. Pair them up, or open registration so they can pick partners.');
  const teams = teamEvent ? b.teams ?? [] : [];
  // Check everything first, so a refusal never leaves a half-made tournament behind.
  const used = new Set<string>();
  for (const x of teams) {
    if (x.a === x.b || used.has(x.a) || used.has(x.b)) throw new HttpError(400, 'validation', 'A player can only be in one team');
    used.add(x.a).add(x.b);
  }
  if (b.status === 'active' && teamEvent) {
    if (teams.length < 2) throw new HttpError(400, 'too_few', 'Pair at least two teams before launching, or open registration instead.');
    validateConfig(b.config as TournamentConfig, teams.length);
  }
  // Teams are added after the tournament exists, so it is created as a draft first when launching.
  const id = await createTournament(c.env.DB, u, { gameId: b.gameId, name: b.name, description: b.description ?? undefined, config: b.config as TournamentConfig, playerIds: b.participants.map((p) => ({ playerId: p.playerId, factionId: p.factionId ?? null })), startsAt: b.startsAt ?? null, status: teamEvent && b.status === 'active' ? 'draft' : b.status });
  if (teams.length) {
    for (const x of teams) {
      const tr = await first<TournamentRow>(c.env.DB, 'SELECT * FROM tournaments WHERE id = ?', id);
      await createTeam(c.env.DB, u, tr!, x.a, x.b, { name: x.name ?? null, staff: true });
    }
    if (b.status === 'active') await run(c.env.DB, "UPDATE tournaments SET status = 'active' WHERE id = ?", id);
  }
  const entrants = teamEvent ? teams.length : b.participants.length;
  if (b.generate && entrants >= 2) {
    // Knockout-only tournaments have no league: their bracket is drawn straight away from the seeds.
    if (b.config.stages[0].type === 'round_robin') await generateLeague(c.env.DB, u, id);
    else await generatePlayoffs(c.env.DB, u, id);
  }
  if (b.status === 'active') {
    await emitEvent(c.env.DB, { communityId: u.communityId, tournamentId: id, type: 'tournament_started', entityId: id });
    await activity(c.env.DB, { communityId: u.communityId, tournamentId: id, kind: 'tournament_launched', actorId: u.id, entityType: 'tournament', entityId: id });
  }
  const t = await first<TournamentRow>(c.env.DB, 'SELECT * FROM tournaments WHERE id = ?', id);
  return c.json({ tournament: publicTournament(t!, true) });
});

/** Validate a config and preview match counts without saving anything. */
tournaments.post('/preview', async (c) => {
  requireRole(c, 'admin');
  const b = await body(c, z.object({ config: tournamentConfigSchema, participants: z.number().int().min(0).max(256) }));
  const cfg = b.config as TournamentConfig;
  try {
    validateConfig(cfg); // structural problems block everything
  } catch (e) {
    return c.json({ ok: false, errors: (e as HttpError).details ?? [(e as Error).message] });
  }
  // Player-count problems only block launching; a tournament can open for sign-ups first.
  let warnings: string[] = [];
  try {
    validateConfig(cfg, b.participants);
  } catch (e) {
    warnings = ((e as HttpError).details as string[]) ?? [(e as Error).message];
  }
  if (b.participants < 2) warnings.push('At least 2 players are needed before fixtures can be generated.');
  // Estimate for the expected field size when players haven't signed up yet.
  b.participants = b.participants >= 2 ? b.participants : cfg.maxParticipants;
  let league = 0;
  let playoff = 0;
  let rounds = 0;
  const games = { min: 0, max: 0 };
  for (const s of cfg.stages) {
    if (s.type === 'round_robin') {
      league = ((b.participants * (b.participants - 1)) / 2) * s.encounters;
      const perRound = Math.min(cfg.concurrency, Math.floor(b.participants / 2)) || 1;
      rounds += Math.ceil(league / perRound);
      games.min += league * Math.ceil(s.bestOf / 2);
      games.max += league * s.bestOf;
    } else {
      const def = buildBracket(s);
      playoff = def.matches.length;
      rounds += Math.max(...def.matches.map((m) => m.round));
      for (const m of def.matches) {
        games.min += Math.ceil(m.bestOf / 2);
        games.max += m.bestOf;
      }
    }
  }
  const league0 = cfg.stages.find((s) => s.type === 'round_robin') as LeagueStageConfig | undefined;
  const slot = (league0?.maxDurationMinutes ?? 30) + cfg.breakMinutes;
  return c.json({ ok: true, warnings, basedOn: b.participants, league, playoff, total: league + playoff, rounds, games, estimatedHours: +((rounds * slot) / 60).toFixed(1) });
});

const updateInput = z.object({
  name: z.string().min(1).max(80).optional(),
  description: z.string().max(4000).nullish(),
  status: z.string().optional(),
  visibility: z.enum(['public', 'community']).optional(),
  startsAt: z.string().datetime().nullish(),
  endsAt: z.string().datetime().nullish(),
  theme: themeSchema.nullish(),
  heroMediaId: z.string().max(40).nullish(),
  gameVersion: z.string().max(40).nullish(),
  discord: z
    .object({
      announceWebhook: z.string().max(300).optional(),
      resultsWebhook: z.string().max(300).optional(),
      guildUrl: z.string().max(300).optional(),
      rooms: z.array(z.object({ name: z.string().min(1).max(40), url: z.string().max(300).optional() })).max(20).optional(),
    })
    .optional(),
  expectedVersion: z.number().int().optional(),
});

const safeUrl = (s: string | undefined) => {
  if (!s) return '';
  try {
    const u = new URL(s);
    return u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
};

tournaments.put('/:id', async (c) => {
  const u = requireRole(c, 'admin');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const b = await body(c, updateInput);
  if (b.expectedVersion !== undefined && b.expectedVersion !== t.version) throw new HttpError(409, 'stale', 'Someone else changed this tournament. Reload and try again.');
  if (b.status && b.status !== t.status) {
    if (!TRANSITIONS[t.status]?.includes(b.status)) throw new HttpError(400, 'bad_transition', `Cannot move from ${t.status} to ${b.status}`);
  }
  let discord: string | undefined;
  if (b.discord) {
    const cur = parseJson<Record<string, unknown>>(t.discord, {});
    for (const k of ['announceWebhook', 'resultsWebhook'] as const) {
      if (b.discord[k] && !isDiscordWebhook(b.discord[k]!)) throw new HttpError(400, 'validation', 'Discord webhook URLs must look like https://discord.com/api/webhooks/…');
    }
    discord = JSON.stringify({ ...cur, ...b.discord, guildUrl: safeUrl(b.discord.guildUrl ?? (cur.guildUrl as string)), rooms: (b.discord.rooms ?? (cur.rooms as { name: string; url?: string }[]) ?? []).map((r) => ({ name: r.name, url: safeUrl(r.url) })) });
  }
  await run(
    c.env.DB,
    `UPDATE tournaments SET name = COALESCE(?, name), description = CASE WHEN ? THEN ? ELSE description END, status = COALESCE(?, status), visibility = COALESCE(?, visibility),
       starts_at = CASE WHEN ? THEN ? ELSE starts_at END, ends_at = CASE WHEN ? THEN ? ELSE ends_at END, theme = COALESCE(?, theme), hero_media_id = CASE WHEN ? THEN ? ELSE hero_media_id END,
       game_version = CASE WHEN ? THEN ? ELSE game_version END, discord = COALESCE(?, discord), version = version + 1, updated_at = ? WHERE id = ?`,
    b.name ?? null,
    b.description !== undefined ? 1 : 0,
    b.description ?? null,
    b.status ?? null,
    b.visibility ?? null,
    b.startsAt !== undefined ? 1 : 0,
    b.startsAt ?? null,
    b.endsAt !== undefined ? 1 : 0,
    b.endsAt ?? null,
    b.theme ? JSON.stringify(b.theme) : null,
    b.heroMediaId !== undefined ? 1 : 0,
    b.heroMediaId ?? null,
    b.gameVersion !== undefined ? 1 : 0,
    b.gameVersion ?? null,
    discord ?? null,
    nowIso(),
    t.id,
  );
  if (b.status === 'active' && t.status !== 'active' && t.status !== 'paused') {
    await emitEvent(c.env.DB, { communityId: u.communityId, tournamentId: t.id, type: 'tournament_started', entityId: t.id, sandbox: !!t.is_sandbox });
    await activity(c.env.DB, { communityId: u.communityId, tournamentId: t.id, kind: 'tournament_launched', actorId: u.id, entityType: 'tournament', entityId: t.id });
  }
  if (b.status === 'registration_open' && t.status !== 'registration_open') await emitEvent(c.env.DB, { communityId: u.communityId, tournamentId: t.id, type: 'registration_open', entityId: t.id, sandbox: !!t.is_sandbox });
  await audit(c.env.DB, u.communityId, u.id, 'tournament.update', 'tournament', t.id, { status: t.status, name: t.name }, { ...b, discord: b.discord ? '(updated)' : undefined });
  const nt = await first<TournamentRow>(c.env.DB, 'SELECT * FROM tournaments WHERE id = ?', t.id);
  return c.json({ tournament: publicTournament(nt!, true) });
});

tournaments.delete('/:id', async (c) => {
  const u = requireRole(c, 'admin');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  await snapshot(c.env.DB, u, t.id, 'Before deletion');
  await run(c.env.DB, 'UPDATE tournaments SET deleted_at = ? WHERE id = ?', nowIso(), t.id);
  await run(c.env.DB, "UPDATE deliveries SET status = 'cancelled' WHERE tournament_id = ? AND status = 'pending'", t.id);
  await audit(c.env.DB, u.communityId, u.id, 'tournament.delete', 'tournament', t.id);
  return c.json({ ok: true, restorable: true });
});

tournaments.post('/:id/restore', async (c) => {
  const u = requireRole(c, 'admin');
  await run(c.env.DB, 'UPDATE tournaments SET deleted_at = NULL WHERE id = ? AND community_id = ?', c.req.param('id'), u.communityId);
  return c.json({ ok: true });
});

/** Versioned rules update. Changes that would alter completed results need explicit confirmation. */
tournaments.put('/:id/rules', async (c) => {
  const u = requireRole(c, 'admin');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const b = await body(c, z.object({ config: tournamentConfigSchema, applies: z.enum(['future', 'retrospective']), note: z.string().max(500).optional(), confirm: z.boolean().optional() }));
  const parts = await getParticipants(c.env.DB, t.id);
  validateConfig(b.config as TournamentConfig, ['draft', 'registration_open', 'registration_closed'].includes(t.status) ? undefined : parts.length);
  const old = parseJson<TournamentConfig>(t.config, null as never);
  const completed = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) n FROM matches WHERE tournament_id = ? AND status = 'completed'", t.id);
  const stageKeysChanged = JSON.stringify(old.stages.map((s) => [s.key, s.type])) !== JSON.stringify(b.config.stages.map((s) => [s.key, s.type]));
  const scoringChanged = JSON.stringify(old.stages.map((s) => (s.type === 'round_robin' ? [s.scoring, s.tiebreakers] : null))) !== JSON.stringify(b.config.stages.map((s) => (s.type === 'round_robin' ? [s.scoring, s.tiebreakers] : null)));
  const impact: string[] = [];
  if (completed?.n && scoringChanged) impact.push(`Standings are always calculated from results, so new scoring/tiebreakers will re-rank all ${completed.n} completed matches.`);
  if (completed?.n && stageKeysChanged) throw new HttpError(409, 'structural', 'Stages cannot be added, removed or retyped after matches have been played. Duplicate the tournament instead.');
  const playoffs = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) n FROM matches m JOIN stages s ON s.id = m.stage_id WHERE s.tournament_id = ? AND s.type = 'bracket'", t.id);
  const oldB = old.stages.find((s) => s.type === 'bracket') as BracketStageConfig | undefined;
  const newB = b.config.stages.find((s) => s.type === 'bracket') as BracketStageConfig | undefined;
  if (playoffs?.n && oldB && newB && (oldB.format !== newB.format || oldB.qualifiers !== newB.qualifiers)) throw new HttpError(409, 'structural', 'Reset the playoffs before changing their format.');
  if (impact.length && !b.confirm) return c.json({ needsConfirmation: true, impact });
  const version = t.rules_version + 1;
  const stmts = [
    c.env.DB.prepare('UPDATE tournaments SET config = ?, rules_version = ?, updated_at = ? WHERE id = ?').bind(JSON.stringify(b.config), version, nowIso(), t.id),
    c.env.DB.prepare('INSERT INTO rule_versions (id,tournament_id,version,config,applies,note,created_by) VALUES (?,?,?,?,?,?,?)').bind(newId('rv_'), t.id, version, JSON.stringify(b.config), b.applies, b.note ?? null, u.id),
  ];
  for (const s of b.config.stages) {
    stmts.push(c.env.DB.prepare('UPDATE stages SET config = ?, name = ? WHERE tournament_id = ? AND key = ?').bind(JSON.stringify(s), s.name, t.id, s.key));
    if (s.type === 'bracket') stmts.push(c.env.DB.prepare("UPDATE matches SET best_of = CASE WHEN bracket_key = 'F' THEN ? WHEN bracket_key LIKE 'SF-%' THEN ? ELSE ? END WHERE stage_id = (SELECT id FROM stages WHERE tournament_id = ? AND key = ?) AND status NOT IN ('completed')").bind(s.finalBestOf, s.semiBestOf, s.bestOf, t.id, s.key));
    if (s.type === 'round_robin') stmts.push(c.env.DB.prepare("UPDATE matches SET best_of = ? WHERE stage_id = (SELECT id FROM stages WHERE tournament_id = ? AND key = ?) AND status NOT IN ('completed')").bind(s.bestOf, t.id, s.key));
    // Switching between rounds and an open pool only relabels fixtures; results are untouched.
    const oldS = old.stages.find((x) => x.key === s.key);
    if (s.type === 'round_robin' && oldS?.type === 'round_robin' && !!oldS.flat !== !!s.flat)
      stmts.push(
        c.env.DB.prepare(`UPDATE matches SET round_label = ${s.flat ? "'League match'" : "'Round ' || round"} WHERE stage_id = (SELECT id FROM stages WHERE tournament_id = ? AND key = ?)`).bind(t.id, s.key),
      );
  }
  if (!completed?.n) for (const s of b.config.stages) stmts.push(c.env.DB.prepare('INSERT OR IGNORE INTO stages (id,tournament_id,key,name,type,sort_order,config) VALUES (?,?,?,?,?,?,?)').bind(newId('st_'), t.id, s.key, s.name, s.type, b.config.stages.indexOf(s), JSON.stringify(s)));
  await c.env.DB.batch(stmts);
  if (!completed?.n) {
    const keys = b.config.stages.map((s) => s.key);
    await run(c.env.DB, `DELETE FROM stages WHERE tournament_id = ? AND key NOT IN (${keys.map(() => '?').join(',')})`, t.id, ...keys);
  }
  await emitEvent(c.env.DB, { communityId: u.communityId, tournamentId: t.id, type: 'rules_changed', entityId: t.id, sandbox: !!t.is_sandbox });
  await audit(c.env.DB, u.communityId, u.id, 'rules.update', 'tournament', t.id, { version: t.rules_version }, { version, applies: b.applies, note: b.note });
  await progress(c.env.DB, t.id);
  return c.json({ ok: true, version });
});

tournaments.get('/:id/rules/history', async (c) => {
  const t = await getTournament(c.env.DB, c.get('communityId'), c.req.param('id'));
  await requireView(c, { tournamentVisibility: t.visibility });
  return c.json({ versions: await all(c.env.DB, 'SELECT version, applies, note, created_at, config FROM rule_versions WHERE tournament_id = ? ORDER BY version DESC', t.id) });
});

tournaments.post('/:id/duplicate', async (c) => {
  const u = requireRole(c, 'admin');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const b = await body(c, z.object({ name: z.string().min(1).max(80), copy: z.object({ participants: z.boolean(), rules: z.boolean(), branding: z.boolean(), discord: z.boolean() }).partial(), sandbox: z.boolean().optional() }));
  const parts = b.copy.participants || b.sandbox ? await getParticipants(c.env.DB, t.id) : [];
  const cfg = parseJson<TournamentConfig>(t.config, null as never);
  const id = await createTournament(c.env.DB, u, {
    gameId: t.game_id,
    name: b.name,
    description: t.description ?? undefined,
    config: b.copy.rules === false ? (await import('../../shared/defaults')).defaultTournamentConfig() : cfg,
    playerIds: parts.filter((p) => p.status === 'active').map((p) => ({ playerId: p.player_id, factionId: p.faction_id })),
    isSandbox: !!b.sandbox,
    discord: b.copy.discord && !b.sandbox ? parseJson(t.discord, {}) : undefined,
    theme: b.copy.branding ? parseJson(t.theme, {}) : undefined,
  });
  if (b.sandbox) await run(c.env.DB, "UPDATE tournaments SET visibility = 'community', status = 'active' WHERE id = ?", id);
  // Results, notifications and completed matches are never copied.
  const nt = await first<TournamentRow>(c.env.DB, 'SELECT * FROM tournaments WHERE id = ?', id);
  return c.json({ tournament: publicTournament(nt!, true) });
});

// ---- Participants ----
tournaments.post('/:id/participants', async (c) => {
  const u = requireRole(c, 'moderator');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const b = await body(c, z.object({ playerId: z.string().max(40), factionId: z.string().max(40).nullish(), overrideCutoff: z.boolean().optional() }));
  const p = await first(c.env.DB, 'SELECT 1 FROM players WHERE id = ? AND community_id = ?', b.playerId, u.communityId);
  if (!p) throw new HttpError(400, 'validation', 'Unknown player');
  const r = await addParticipant(c.env.DB, u.id, t, b.playerId, b.factionId ?? null, { overrideCutoff: b.overrideCutoff });
  if (!r.added) throw new HttpError(409, 'already_in', 'That player is already in this tournament');
  await audit(c.env.DB, u.communityId, u.id, 'participant.add', 'tournament', t.id, undefined, { ...b, ...r });
  return c.json({ ok: true, ...r });
});

/** 2v2: form a team. Players pick a partner for themselves; staff can pair any two players. */
tournaments.post('/:id/teams', async (c) => {
  const u = requireUser(c);
  if (u.role === 'spectator') throw new HttpError(403, 'forbidden', 'Spectators cannot join tournaments');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const b = await body(c, z.object({ partnerId: z.string().max(40), playerId: z.string().max(40).optional(), name: z.string().trim().max(40).nullish(), overrideCutoff: z.boolean().optional() }));
  const staff = hasRole(u, 'moderator');
  const a = b.playerId && staff ? b.playerId : u.playerId;
  if (!a) throw new HttpError(400, 'no_player', 'You need a player profile to join');
  if (!staff) await rateLimit(c, 'team-create', 5, 3600);
  return c.json({ ok: true, ...(await createTeam(c.env.DB, u, t, a, b.partnerId, { name: b.name, staff, overrideCutoff: staff && b.overrideCutoff, requirePortraits: a === u.playerId })) });
});

tournaments.delete('/:id/teams/:pid', async (c) => {
  const u = requireUser(c);
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  await dissolveTeam(c.env.DB, u, t, c.req.param('pid'), hasRole(u, 'moderator'), c.req.query('leave') === '1' || !hasRole(u, 'moderator'));
  return c.json({ ok: true });
});

/** Live team draw: organisers start one; everyone can watch the latest. */
tournaments.post('/:id/draw', async (c) => {
  const u = requireRole(c, 'moderator');
  await rateLimit(c, 'team-draw', 10, 600, u.id);
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  return c.json(await drawTeams(c.env.DB, u, t));
});
tournaments.get('/:id/draw', async (c) => {
  const u = requireUser(c);
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  return c.json({ draw: await latestDraw(c.env.DB, t.id), serverTime: nowIso() });
});

/** A team member's own faction (choose / lock in). */
tournaments.put('/:id/teams/:pid/faction', async (c) => {
  const u = requireUser(c);
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const b = await body(c, z.object({ playerId: z.string().max(40), factionId: z.string().max(40).nullable(), lock: z.boolean().optional() }));
  await setMemberFaction(c.env.DB, u, t, c.req.param('pid'), b.playerId, b.factionId, b.lock, hasRole(u, 'moderator'));
  return c.json({ ok: true });
});

/** What adding a player now would do (late entry). */
tournaments.get('/:id/late-entry', async (c) => {
  const u = requireUser(c);
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  return c.json(await lateEntryStatus(c.env.DB, t));
});

tournaments.put('/:id/participants/:pid', async (c) => {
  const u = requireUser(c);
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const pa = await first<{ id: string; player_id: string; faction_id: string | null }>(c.env.DB, 'SELECT id, player_id, faction_id FROM participants WHERE id = ? AND tournament_id = ?', c.req.param('pid'), t.id);
  if (!pa) throw new HttpError(404, 'not_found', 'Participant not found');
  const isAdmin = hasRole(u, 'admin');
  const self = u.playerId === pa.player_id;
  if (!isAdmin && !self) throw new HttpError(403, 'forbidden', 'You can only change your own entry');
  const b = await body(c, z.object({ factionId: z.string().max(40).nullish(), armyName: z.string().max(60).nullish(), seed: z.number().int().min(1).max(256).optional(), status: z.enum(['active', 'withdrawn']).optional(), voidResults: z.boolean().optional() }));
  const cfg = parseJson<TournamentConfig>(t.config, null as never);
  if (b.factionId !== undefined && b.factionId !== pa.faction_id && cfg.factionLock && !isAdmin) {
    const played = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) n FROM matches WHERE (participant_a = ? OR participant_b = ?) AND status = 'completed'", pa.id, pa.id);
    if (pa.faction_id && (played?.n || t.status === 'active')) throw new HttpError(409, 'faction_locked', 'Factions are locked for this tournament. Ask an administrator.');
  }
  if ((b.seed !== undefined || b.status) && !isAdmin) throw new HttpError(403, 'forbidden', 'Only administrators can change seeds or status');
  if (b.status === 'withdrawn') {
    await snapshot(c.env.DB, u, t.id, 'Before withdrawing a participant');
    await run(c.env.DB, "UPDATE matches SET status = 'cancelled', updated_at = ? WHERE tournament_id = ? AND (participant_a = ? OR participant_b = ?) AND status IN ('pending','scheduled')", nowIso(), t.id, pa.id, pa.id);
    if (b.voidResults) await run(c.env.DB, "UPDATE matches SET status = 'cancelled', resolution_note = 'Voided after withdrawal' WHERE tournament_id = ? AND (participant_a = ? OR participant_b = ?) AND status = 'completed' AND bracket_key IS NULL", t.id, pa.id, pa.id);
  }
  await run(c.env.DB, 'UPDATE participants SET faction_id = CASE WHEN ? THEN ? ELSE faction_id END, army_name = CASE WHEN ? THEN ? ELSE army_name END, seed = COALESCE(?, seed), status = COALESCE(?, status) WHERE id = ?', b.factionId !== undefined ? 1 : 0, b.factionId ?? null, b.armyName !== undefined ? 1 : 0, b.armyName ?? null, b.seed ?? null, b.status ?? null, pa.id);
  await audit(c.env.DB, u.communityId, u.id, 'participant.update', 'participant', pa.id, pa, b);
  return c.json({ ok: true });
});

tournaments.delete('/:id/participants/:pid', async (c) => {
  const u = requireRole(c, 'admin');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const played = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) n FROM matches WHERE (participant_a = ? OR participant_b = ?) AND status = 'completed'", c.req.param('pid'), c.req.param('pid'));
  if (played?.n) throw new HttpError(409, 'has_results', 'This player has completed matches. Withdraw them instead and decide whether to keep or void their results.');
  await run(c.env.DB, "DELETE FROM matches WHERE tournament_id = ? AND (participant_a = ? OR participant_b = ?) AND status IN ('pending','scheduled')", t.id, c.req.param('pid'), c.req.param('pid'));
  await run(c.env.DB, "UPDATE participants SET status = 'removed' WHERE id = ? AND tournament_id = ?", c.req.param('pid'), t.id);
  await audit(c.env.DB, u.communityId, u.id, 'participant.remove', 'participant', c.req.param('pid'));
  return c.json({ ok: true });
});

/** A member joins a tournament with open registration. */
tournaments.post('/:id/join', async (c) => {
  const u = requireUser(c);
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const b = await body(c, z.object({ factionId: z.string().max(40).nullish() }));
  await rateLimit(c, 'join', 20, 3600, u.id);
  return c.json({ ok: true, ...(await optIn(c.env.DB, u, t, b.factionId ?? null)) });
});

/** Opt-in invitations to registered players (inbox, plus one Discord post). */
tournaments.post('/:id/invitations', async (c) => {
  const u = requireRole(c, 'moderator');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const b = await body(c, z.object({ playerIds: z.array(z.string().max(40)).min(1).max(256), discord: z.boolean().default(true), message: z.string().trim().max(300).nullish() }));
  await rateLimit(c, 'tournament-invite', 10, 600, u.id);
  return c.json(await invitePlayers(c.env, u, t, b.playerIds, { discord: b.discord, message: b.message }));
});
tournaments.post('/:id/decline', async (c) => {
  const u = requireUser(c);
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  await declineInvite(c.env.DB, u, t);
  return c.json({ ok: true });
});

// ---- Engine operations ----
tournaments.post('/:id/generate-league', async (c) => {
  const u = requireRole(c, 'admin');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  return c.json(await generateLeague(c.env.DB, u, t.id));
});

tournaments.post('/:id/playoffs', async (c) => {
  const u = requireRole(c, 'admin');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const b = await body(c, z.object({ force: z.boolean().optional(), manualSeeds: z.array(z.string().max(40)).max(64).optional() }));
  return c.json(await generatePlayoffs(c.env.DB, u, t.id, b));
});

tournaments.post('/:id/playoffs/reset', async (c) => {
  const u = requireRole(c, 'admin');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  await resetPlayoffs(c.env.DB, u, t.id);
  return c.json({ ok: true });
});

tournaments.post('/:id/reset', async (c) => {
  const u = requireRole(c, 'admin');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const b = await body(c, z.object({ confirmName: z.string() }));
  if (b.confirmName !== t.name) throw new HttpError(400, 'confirm', 'Type the tournament name exactly to confirm');
  await resetTournament(c.env.DB, u, t.id);
  return c.json({ ok: true });
});

tournaments.post('/:id/wildcard', async (c) => {
  const u = requireRole(c, 'admin');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const b = await body(c, z.object({ participantId: z.string().max(40).nullable(), poolOrder: z.array(z.string().max(40)).max(8).optional() }));
  const stage = (await getStages(c.env.DB, t.id)).find((s) => s.type === 'bracket');
  if (!stage) throw new HttpError(400, 'no_playoffs', 'No playoff stage');
  const st = parseJson<Record<string, unknown>>(stage.state, {});
  st.wildcardManual = b.participantId;
  if (b.poolOrder) st.poolManual = { SF: b.poolOrder };
  await run(c.env.DB, 'UPDATE stages SET state = ? WHERE id = ?', JSON.stringify(st), stage.id);
  await audit(c.env.DB, u.communityId, u.id, 'playoffs.manual_pairing', 'tournament', t.id, undefined, b);
  return c.json(await progress(c.env.DB, t.id));
});

tournaments.post('/:id/admin-order', async (c) => {
  const u = requireRole(c, 'admin');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const b = await body(c, z.object({ order: z.array(z.string().max(40)).max(256), reason: z.string().min(3).max(300) }));
  const cfg = parseJson<TournamentConfig>(t.config, null as never);
  const league = cfg.stages.find((s) => s.type === 'round_robin') as LeagueStageConfig | undefined;
  if (!league) throw new HttpError(400, 'no_league', 'No league stage');
  league.adminOrder = b.order;
  if (!league.tiebreakers.includes('admin_order')) league.tiebreakers.push('admin_order');
  await run(c.env.DB, 'UPDATE tournaments SET config = ? WHERE id = ?', JSON.stringify(cfg), t.id);
  await run(c.env.DB, 'UPDATE stages SET config = ? WHERE tournament_id = ? AND key = ?', JSON.stringify(league), t.id, league.key);
  await audit(c.env.DB, u.communityId, u.id, 'standings.admin_order', 'tournament', t.id, undefined, b);
  return c.json({ ok: true });
});

tournaments.post('/:id/adjustments', async (c) => {
  const u = requireRole(c, 'admin');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const b = await body(c, z.object({ participantId: z.string().max(40), points: z.number().min(-100).max(100), reason: z.string().min(3).max(300) }));
  const league = (await getStages(c.env.DB, t.id)).find((s) => s.type === 'round_robin');
  await run(c.env.DB, 'INSERT INTO point_adjustments (id,tournament_id,stage_id,participant_id,points,reason,created_by) VALUES (?,?,?,?,?,?,?)', newId('adj_'), t.id, league?.id ?? null, b.participantId, b.points, b.reason, u.id);
  await audit(c.env.DB, u.communityId, u.id, 'points.adjust', 'participant', b.participantId, undefined, b);
  return c.json({ ok: true });
});

tournaments.delete('/:id/adjustments/:aid', async (c) => {
  const u = requireRole(c, 'admin');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const before = await first(c.env.DB, 'SELECT * FROM point_adjustments WHERE id = ? AND tournament_id = ?', c.req.param('aid'), t.id);
  await run(c.env.DB, 'DELETE FROM point_adjustments WHERE id = ? AND tournament_id = ?', c.req.param('aid'), t.id);
  await audit(c.env.DB, u.communityId, u.id, 'points.remove', 'tournament', t.id, before);
  return c.json({ ok: true });
});

// ---- Scheduling ----
tournaments.post('/:id/schedule/suggest', async (c) => {
  const u = requireRole(c, 'moderator');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const b = await body(c, z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), weekdays: z.array(z.number().int().min(0).max(6)).min(1), start: z.string().regex(/^\d\d:\d\d$/), end: z.string().regex(/^\d\d:\d\d$/), onlyUnscheduled: z.boolean().default(true) }));
  const cfg = parseJson<TournamentConfig>(t.config, null as never);
  const league = cfg.stages.find((s) => s.type === 'round_robin') as LeagueStageConfig | undefined;
  const ms = (await getMatches(c.env.DB, t.id)).filter((m) => m.participant_a && m.participant_b && ['pending', 'scheduled'].includes(m.status) && (!b.onlyUnscheduled || !m.scheduled_at));
  const roundsMap = new Map<number, string[]>();
  for (const m of ms) roundsMap.set(m.round + (m.bracket_key ? 1000 : 0), [...(roundsMap.get(m.round + (m.bracket_key ? 1000 : 0)) ?? []), m.id]);
  const rounds = [...roundsMap.entries()].sort((a, b2) => a[0] - b2[0]).map(([round, matchIds]) => ({ round: round % 1000, matchIds }));
  const suggestions = suggestSchedule({ rounds, fromYmd: b.from, weekdays: b.weekdays, start: b.start, end: b.end, timezone: cfg.schedule.timezone, slotMinutes: (league?.maxDurationMinutes ?? 30) + cfg.breakMinutes, concurrency: cfg.concurrency });
  return c.json({ suggestions });
});

tournaments.post('/:id/schedule/apply', async (c) => {
  const u = requireRole(c, 'moderator');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const b = await body(c, z.object({ items: z.array(z.object({ matchId: z.string().max(40), at: z.string().datetime() })).max(500), confirmed: z.boolean().default(false) }));
  const errors: string[] = [];
  for (const it of b.items) {
    try {
      const m = await first(c.env.DB, 'SELECT 1 FROM matches WHERE id = ? AND tournament_id = ?', it.matchId, t.id);
      if (m) await scheduleMatch(c.env.DB, u, it.matchId, it.at, { confirmed: b.confirmed });
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  return c.json({ ok: errors.length === 0, errors });
});

// ---- Live presence ----
tournaments.post('/:id/presence', async (c) => {
  const u = requireUser(c);
  if (!u.playerId) throw new HttpError(403, 'forbidden', 'No player profile');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  const b = await body(c, z.object({ state: z.enum(['ready', 'playing', 'available', 'away']), matchId: z.string().max(40).nullish() }));
  if (b.state === 'away') await run(c.env.DB, 'DELETE FROM player_status WHERE tournament_id = ? AND player_id = ?', t.id, u.playerId);
  else await run(c.env.DB, 'INSERT INTO player_status (tournament_id, player_id, state, match_id, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(tournament_id, player_id) DO UPDATE SET state = excluded.state, match_id = excluded.match_id, updated_at = excluded.updated_at', t.id, u.playerId, b.state, b.matchId ?? null, nowIso());
  return c.json({ ok: true });
});

// ---- Snapshots, export, import ----
tournaments.get('/:id/snapshots', async (c) => {
  const u = requireRole(c, 'admin');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  return c.json({ snapshots: await all(c.env.DB, 'SELECT id, reason, created_at FROM snapshots WHERE tournament_id = ? ORDER BY created_at DESC LIMIT 50', t.id) });
});

tournaments.post('/:id/snapshots', async (c) => {
  const u = requireRole(c, 'admin');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  await snapshot(c.env.DB, u, t.id, 'Manual snapshot');
  return c.json({ ok: true });
});

tournaments.post('/:id/snapshots/:sid/restore', async (c) => {
  const u = requireRole(c, 'admin');
  const t = await getTournament(c.env.DB, u.communityId, c.req.param('id'));
  await restoreSnapshot(c.env.DB, u, t.id, c.req.param('sid'));
  return c.json({ ok: true });
});

const csv = (rows: (string | number | null | undefined)[][]) => rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`).join(',')).join('\r\n');

tournaments.get('/:id/export/:kind', async (c) => {
  const t = await getTournament(c.env.DB, c.get('communityId'), c.req.param('id'));
  await requireView(c, { tournamentVisibility: t.visibility });
  const kind = c.req.param('kind');
  const fname = `${t.slug}-${kind}`;
  if (kind === 'json') {
    requireRole(c, 'admin');
    return new Response(JSON.stringify(await exportTournament(c.env.DB, t.id), null, 2), { headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="${fname}.json"` } });
  }
  const parts = await getParticipants(c.env.DB, t.id);
  const name = new Map(parts.map((p) => [p.id, p.display_name]));
  let body: string;
  if (kind === 'standings.csv') {
    const st = await leagueStandings(c.env.DB, t.id);
    body = csv([['Position', 'Player', 'Faction', 'Played', 'Won', 'Drawn', 'Lost', 'Points', 'Adjustment', 'Tied'], ...(st?.rows ?? []).map((r) => [r.position, r.participant.display_name, r.participant.faction_name, r.played, r.wins, r.draws, r.losses, r.points, r.adjustment, r.tied ? 'yes' : ''])]);
  } else if (kind === 'fixtures.csv' || kind === 'results.csv') {
    const ms = await getMatches(c.env.DB, t.id);
    body = csv([['Match', 'Round', 'Player A', 'Player B', 'Scheduled (UTC)', 'Status', 'Outcome', 'Winner', 'Score A', 'Score B', 'Games A', 'Games B'], ...ms.filter((m) => kind === 'fixtures.csv' || m.status === 'completed').map((m) => [m.id, m.round_label, name.get(m.participant_a ?? ''), name.get(m.participant_b ?? ''), m.scheduled_at, m.status, m.outcome, name.get(m.winner ?? ''), m.score_a, m.score_b, m.games_a, m.games_b])]);
  } else throw new HttpError(404, 'not_found', 'Unknown export');
  return new Response(body, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${fname}"` } });
});

/** Import a tournament export as a NEW tournament (ids are remapped, so duplicates are impossible). */
tournaments.post('/import', async (c) => {
  const u = requireRole(c, 'admin');
  const b = await body(c, z.object({ data: z.any(), preview: z.boolean().default(true) }));
  const d = b.data as Awaited<ReturnType<typeof exportTournament>>;
  if (!d || d.schemaVersion !== 1 || !d.tournament || !Array.isArray(d.matches)) throw new HttpError(400, 'validation', 'Not a compatible tournament export (schemaVersion 1)');
  const cfgCheck = tournamentConfigSchema.safeParse(parseJson((d.tournament as TournamentRow).config, null));
  if (!cfgCheck.success) throw new HttpError(400, 'validation', 'The export contains an invalid configuration');
  const players = await all<{ id: string; display_name: string }>(c.env.DB, 'SELECT id, display_name FROM players WHERE community_id = ?', u.communityId);
  const parts = d.participants as { id: string; player_id: string; display_name: string; seed: number; faction_id: string | null; status: string }[];
  const mapping = parts.map((p) => ({ from: p.display_name, to: players.find((x) => x.id === p.player_id) ?? players.find((x) => x.display_name.toLowerCase() === p.display_name.toLowerCase()) ?? null }));
  const game = await first<{ id: string }>(c.env.DB, 'SELECT id FROM games WHERE id = ? AND community_id = ?', (d.tournament as TournamentRow).game_id, u.communityId);
  const summary = { name: (d.tournament as TournamentRow).name, matches: d.matches.length, participants: parts.length, unmatchedPlayers: mapping.filter((m) => !m.to).map((m) => m.from), gameFound: !!game };
  if (b.preview) return c.json({ preview: summary });
  if (!game) throw new HttpError(400, 'validation', 'The game in this export does not exist here');
  if (summary.unmatchedPlayers.length) throw new HttpError(400, 'validation', `Create these players first: ${summary.unmatchedPlayers.join(', ')}`);
  const tid = await createTournament(c.env.DB, u, { gameId: game.id, name: `${summary.name} (imported)`, config: cfgCheck.data as TournamentConfig, playerIds: [], status: 'completed' });
  const idMap = new Map<string, string>();
  const stmts: D1PreparedStatement[] = [];
  parts.forEach((p, i) => {
    const nid = newId('pa_');
    idMap.set(p.id, nid);
    stmts.push(c.env.DB.prepare('INSERT INTO participants (id,tournament_id,player_id,seed,faction_id,status) VALUES (?,?,?,?,?,?)').bind(nid, tid, mapping[i].to!.id, p.seed, null, p.status));
  });
  const stages = await getStages(c.env.DB, tid);
  const stageMap = new Map((d.stages as { id: string; key: string }[]).map((s) => [s.id, stages.find((x) => x.key === s.key)?.id]));
  for (const m of d.matches as Record<string, unknown>[]) {
    const sid = stageMap.get(m.stage_id as string);
    if (!sid) continue;
    const r = (k: string) => (m[k] ? idMap.get(m[k] as string) ?? null : null);
    stmts.push(
      c.env.DB.prepare('INSERT INTO matches (id,tournament_id,stage_id,bracket_key,round,round_label,sequence,participant_a,participant_b,source_a,source_b,best_of,status,scheduled_at,completed_at,outcome,winner,score_a,score_b,games_a,games_b,duration_minutes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(
        newId('m_'), tid, sid, m.bracket_key ?? null, m.round, m.round_label ?? null, m.sequence ?? 0, r('participant_a'), r('participant_b'), m.source_a ?? null, m.source_b ?? null, m.best_of ?? 1, m.status, m.scheduled_at ?? null, m.completed_at ?? null, m.outcome ?? null, r('winner'), m.score_a ?? null, m.score_b ?? null, m.games_a ?? null, m.games_b ?? null, m.duration_minutes ?? null,
      ),
    );
  }
  for (const s of d.stages as { key: string; state: string | null; status: string }[]) {
    const st = parseJson<{ seeds?: string[]; pools?: Record<string, string[]>; wildcard?: string }>(s.state, {});
    const remap = (x: string) => idMap.get(x) ?? x;
    const nst = { ...st, seeds: st.seeds?.map(remap), wildcard: st.wildcard ? remap(st.wildcard) : st.wildcard, pools: st.pools ? Object.fromEntries(Object.entries(st.pools).map(([k, v]) => [k, v.map(remap)])) : undefined };
    stmts.push(c.env.DB.prepare('UPDATE stages SET state = ?, status = ? WHERE tournament_id = ? AND key = ?').bind(JSON.stringify(nst), s.status, tid, s.key));
  }
  if ((d.tournament as TournamentRow).champion_participant_id) stmts.push(c.env.DB.prepare('UPDATE tournaments SET champion_participant_id = ? WHERE id = ?').bind(idMap.get((d.tournament as TournamentRow).champion_participant_id!) ?? null, tid));
  await c.env.DB.batch(stmts);
  await audit(c.env.DB, u.communityId, u.id, 'tournament.import', 'tournament', tid, undefined, summary);
  return c.json({ ok: true, id: tid });
});
