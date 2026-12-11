import type { SessionUser } from '../env';
import type { TournamentConfig } from '../../shared/engine/types';
import { HttpError, logError, all, first, newId, parseJson, run } from '../lib/util';
import { audit, activity } from '../lib/audit';
import { requirePortraits } from './portrait';
import { addParticipant, generateLeague, lateEntryStatus, type TournamentRow } from './tournament';

/**
 * 2v2 teams. A team takes part through a "team player" (a players row with team_id set), so the
 * existing fixtures, results and standings code works unchanged. team_members holds the two
 * real players.
 */

export const isTeamEvent = (cfg: TournamentConfig) => (cfg.teamSize ?? 1) > 1;

export interface TeamMember {
  participant_id: string;
  player_id: string;
  display_name: string;
  avatar_media_id: string | null;
  user_id: string | null;
  faction_name: string | null;
  faction_colour: string | null;
  faction_preset: string | null;
  faction_icon_media_id?: string | null;
  chosen_faction_id?: string | null;
  faction_locked_at?: string | null;
}

export async function teamMembers(db: D1Database, tid: string): Promise<TeamMember[]> {
  return all<TeamMember>(
    db,
    `SELECT pa.id participant_id, mp.id player_id, mp.display_name, mp.avatar_media_id, mp.user_id,
            f.name faction_name, f.colour faction_colour, f.icon_preset faction_preset, f.icon_media_id faction_icon_media_id, tm.faction_id chosen_faction_id, tm.faction_locked_at
       FROM participants pa JOIN players tp ON tp.id = pa.player_id AND tp.team_id IS NOT NULL
       JOIN team_members tm ON tm.team_id = tp.team_id JOIN players mp ON mp.id = tm.player_id
       LEFT JOIN factions f ON f.id = COALESCE(tm.faction_id, mp.preferred_faction_id)
      WHERE pa.tournament_id = ? AND pa.status != 'removed' ORDER BY mp.display_name`,
    tid,
  );
}

/** Players already in an active team in this tournament. */
async function busyPlayers(db: D1Database, tid: string) {
  const rows = await all<{ player_id: string }>(
    db,
    `SELECT tm.player_id FROM participants pa JOIN players tp ON tp.id = pa.player_id JOIN team_members tm ON tm.team_id = tp.team_id
      WHERE pa.tournament_id = ? AND pa.status = 'active'`,
    tid,
  );
  return new Set(rows.map((r) => r.player_id));
}

const bracketDrawn = async (db: D1Database, tid: string) =>
  !!(await first(db, "SELECT 1 FROM matches m JOIN stages s ON s.id = m.stage_id WHERE s.tournament_id = ? AND s.type = 'bracket' LIMIT 1", tid));

export async function createTeam(
  db: D1Database,
  actor: SessionUser,
  t: TournamentRow,
  aId: string,
  bId: string,
  opts: { name?: string | null; staff: boolean; overrideCutoff?: boolean; requirePortraits?: boolean },
) {
  const cfg = parseJson<TournamentConfig>(t.config, null as never);
  if (!isTeamEvent(cfg)) throw new HttpError(400, 'not_team_event', 'This tournament is not a team event');
  if (aId === bId) throw new HttpError(400, 'validation', 'Pick a different partner');
  const players = await all<{ id: string; display_name: string }>(db, 'SELECT id, display_name FROM players WHERE id IN (?,?) AND community_id = ? AND team_id IS NULL AND anonymised = 0', aId, bId, t.community_id);
  if (players.length !== 2) throw new HttpError(400, 'validation', 'Unknown player');
  const busy = await busyPlayers(db, t.id);
  for (const p of players) if (busy.has(p.id)) throw new HttpError(409, 'already_teamed', `${p.display_name} is already in a team in this tournament`);
  if (!opts.staff) {
    const open = t.status === 'registration_open' || (await lateEntryStatus(db, t)).open;
    if (!open) throw new HttpError(409, 'closed', 'Team sign-up is not open. Ask an organiser to add your team.');
  }
  if (opts.requirePortraits) await requirePortraits(db, [aId, bId], aId);
  // Players entered on their own (e.g. before the event became 2v2) are folded into the team,
  // as long as they haven't played; their unplayed solo fixtures go.
  const solo = await all<{ id: string; player_id: string; seed: number | null; faction_id: string | null; joined_at: string }>(db, "SELECT id, player_id, seed, faction_id, joined_at FROM participants WHERE tournament_id = ? AND player_id IN (?,?) AND status = 'active'", t.id, aId, bId);
  for (const sp of solo) {
    const played = await first(db, "SELECT 1 FROM matches WHERE (participant_a = ?1 OR participant_b = ?1) AND status IN ('completed','in_progress','needs_resolution') LIMIT 1", sp.id);
    if (played) throw new HttpError(409, 'played', `${players.find((p) => p.id === sp.player_id)?.display_name} has already played on their own, so can't be moved into a team.`);
  }
  if (solo.length)
    await db.batch(
      solo.flatMap((sp) => [
        db.prepare("DELETE FROM matches WHERE (participant_a = ?1 OR participant_b = ?1) AND status IN ('pending','scheduled')").bind(sp.id),
        db.prepare('DELETE FROM participants WHERE id = ?').bind(sp.id),
      ]),
    );
  const byId = new Map(players.map((p) => [p.id, p.display_name]));
  const name = (opts.name?.trim() || `${byId.get(aId)} & ${byId.get(bId)}`).slice(0, 40);
  const teamId = newId('tm_');
  const teamPlayerId = newId('p_');
  await db.batch([
    db.prepare('INSERT INTO teams (id, tournament_id, name) VALUES (?,?,?)').bind(teamId, t.id, name),
    db.prepare('INSERT INTO team_members (team_id, player_id) VALUES (?,?)').bind(teamId, aId),
    db.prepare('INSERT INTO team_members (team_id, player_id) VALUES (?,?)').bind(teamId, bId),
    db.prepare("INSERT INTO players (id, community_id, display_name, team_id, visibility) VALUES (?,?,?,?,'community')").bind(teamPlayerId, t.community_id, name, teamId),
  ]);
  try {
    const r = await addParticipant(db, actor.id, t, teamPlayerId, null, { overrideCutoff: opts.overrideCutoff, selfJoin: !opts.staff });
    await run(db, 'UPDATE participants SET team_id = ? WHERE tournament_id = ? AND player_id = ?', teamId, t.id, teamPlayerId);
    await audit(db, t.community_id, actor.id, 'team.create', 'tournament', t.id, undefined, { teamId, name, members: [aId, bId] });
    await activity(db, { communityId: t.community_id, tournamentId: t.id, kind: 'team_formed', actorId: actor.id, entityType: 'player', entityId: teamPlayerId, data: { name } });
    return { teamPlayerId, name, ...r };
  } catch (e) {
    // Undo the team if the tournament refused it (full, closed, ...), and put back anyone who
    // was already entered on their own, or they would vanish from the tournament.
    await db.batch([
      db.prepare('DELETE FROM players WHERE id = ?').bind(teamPlayerId),
      db.prepare('DELETE FROM teams WHERE id = ?').bind(teamId),
      ...solo.map((sp) => db.prepare('INSERT OR IGNORE INTO participants (id,tournament_id,player_id,seed,faction_id,joined_at) VALUES (?,?,?,?,?,?)').bind(sp.id, t.id, sp.player_id, sp.seed, sp.faction_id, sp.joined_at)),
    ]);
    throw e;
  }
}

/**
 * Splits a team before it has played. Members (or staff) only. Both players stay entered,
 * waiting for a partner; a member who is leaving goes, and only their partner stays.
 */
export async function dissolveTeam(db: D1Database, actor: SessionUser, t: TournamentRow, participantId: string, staff: boolean, leaving = !staff) {
  const pa = await first<{ id: string; player_id: string; team_id: string | null }>(db, 'SELECT pa.id, pa.player_id, tp.team_id FROM participants pa JOIN players tp ON tp.id = pa.player_id WHERE pa.id = ? AND pa.tournament_id = ?', participantId, t.id);
  if (!pa?.team_id) throw new HttpError(404, 'not_found', 'Team not found');
  if (!staff && !(actor.playerId && (await first(db, 'SELECT 1 FROM team_members WHERE team_id = ? AND player_id = ?', pa.team_id, actor.playerId))))
    throw new HttpError(403, 'forbidden', 'Only team members can leave a team');
  const started = await first(db, "SELECT 1 FROM matches WHERE (participant_a = ?1 OR participant_b = ?1) AND status IN ('completed','in_progress','needs_resolution') LIMIT 1", pa.id);
  if (started) throw new HttpError(409, 'played', 'This team has already played. An organiser can withdraw it instead.');
  if (await bracketDrawn(db, t.id)) throw new HttpError(409, 'bracket', 'The playoffs are already drawn. Reset the playoffs first (Control tab), then change the teams.');
  const members = await all<{ player_id: string }>(db, 'SELECT player_id FROM team_members WHERE team_id = ?', pa.team_id);
  if (leaving && !members.some((m) => m.player_id === actor.playerId)) throw new HttpError(403, 'forbidden', 'You are not in this team');
  const stay = members.filter((m) => !leaving || m.player_id !== actor.playerId);
  await db.batch([
    db.prepare("DELETE FROM matches WHERE (participant_a = ?1 OR participant_b = ?1) AND status IN ('pending','scheduled')").bind(pa.id),
    db.prepare('DELETE FROM participants WHERE id = ?').bind(pa.id),
    db.prepare('DELETE FROM players WHERE id = ?').bind(pa.player_id),
    db.prepare('DELETE FROM teams WHERE id = ?').bind(pa.team_id),
    ...stay.map((m) =>
      db.prepare("INSERT INTO participants (id,tournament_id,player_id) VALUES (?,?,?) ON CONFLICT (tournament_id, player_id) DO UPDATE SET status = 'active'").bind(newId('pa_'), t.id, m.player_id),
    ),
  ]);
  await audit(db, t.community_id, actor.id, 'team.dissolve', 'tournament', t.id, { teamId: pa.team_id }, undefined);
}


export interface DrawCard {
  id: string;
  name: string;
  avatar: string | null;
  colour: string | null;
}
export interface DrawData {
  players: DrawCard[];
  teams: { name: string; a: string; b: string }[];
  leftover: string[];
}

/**
 * The live team draw: dissolves every team (none may have played), shuffles all entrants
 * and pairs them at random, then rebuilds the league fixtures. The result is stored so the
 * draw page can animate it for everyone watching; it reveals a few seconds from now.
 */
export async function drawTeams(db: D1Database, actor: SessionUser, t: TournamentRow) {
  const cfg = parseJson<TournamentConfig>(t.config, null as never);
  if (!isTeamEvent(cfg)) throw new HttpError(400, 'not_team_event', 'This tournament is not a team event');
  const played = await first(db, "SELECT 1 FROM matches WHERE tournament_id = ? AND status IN ('completed','in_progress','needs_resolution') LIMIT 1", t.id);
  if (played) throw new HttpError(409, 'played', 'Matches have been played, so the teams can no longer be re-drawn. Split and re-pair individual teams instead.');
  if (await bracketDrawn(db, t.id)) throw new HttpError(409, 'bracket', 'The playoffs are already drawn. Reset the playoffs first (Control tab), then draw the teams.');
  const parts = await all<{ id: string; player_id: string; team_id: string | null }>(
    db,
    "SELECT pa.id, pa.player_id, p.team_id FROM participants pa JOIN players p ON p.id = pa.player_id WHERE pa.tournament_id = ? AND pa.status = 'active'",
    t.id,
  );
  const members = await teamMembers(db, t.id);
  const playerIds = [...new Set([...parts.filter((p) => !p.team_id).map((p) => p.player_id), ...members.map((m) => m.player_id)])];
  if (playerIds.length < 2) throw new HttpError(400, 'too_few', 'At least two players are needed for a draw');
  for (const p of parts.filter((x) => x.team_id)) await dissolveTeam(db, actor, t, p.id, true);
  // Fair shuffle (Fisher–Yates with crypto randomness).
  const ids = [...playerIds];
  const rnd = new Uint32Array(ids.length);
  crypto.getRandomValues(rnd);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = rnd[i] % (i + 1);
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  const info = await all<{ id: string; display_name: string; avatar_media_id: string | null; colour: string | null }>(
    db,
    `SELECT p.id, p.display_name, p.avatar_media_id, f.colour FROM players p LEFT JOIN factions f ON f.id = p.preferred_faction_id WHERE p.id IN (${ids.map(() => '?').join(',')})`,
    ...ids,
  );
  const fresh = (await first<TournamentRow>(db, 'SELECT * FROM tournaments WHERE id = ?', t.id))!;
  const teams: DrawData['teams'] = [];
  for (let i = 0; i + 1 < ids.length; i += 2) {
    const r = await createTeam(db, actor, fresh, ids[i], ids[i + 1], { staff: true, overrideCutoff: true });
    teams.push({ name: r.name, a: ids[i], b: ids[i + 1] });
  }
  const leftover = ids.length % 2 ? [ids[ids.length - 1]] : [];
  // Rebuild fixtures for the new teams if the league had them (or the event is running).
  const hadLeague = await first(db, "SELECT 1 FROM stages WHERE tournament_id = ? AND type = 'round_robin' AND status != 'pending'", t.id);
  // The draw itself stands if fixtures can't be built, but the organiser is told why.
  let fixturesProblem: string | null = null;
  if (hadLeague || t.status === 'active') {
    if (leftover.length) fixturesProblem = 'One player is left without a partner, so fixtures were not generated. Pair or remove them, then use Control → Generate fixtures.';
    else if (teams.length < 2) fixturesProblem = 'At least two teams are needed before fixtures can be generated.';
    else
      await generateLeague(db, actor, t.id).catch((e) => {
        if (!(e instanceof HttpError)) logError('draw fixtures', e);
        fixturesProblem = `Fixtures were not generated: ${e instanceof HttpError ? e.message : 'something went wrong on our side. Use Control → Generate fixtures.'}`;
      });
  }
  const data: DrawData = {
    players: ids.map((id) => {
      const p = info.find((x) => x.id === id);
      return { id, name: p?.display_name ?? '?', avatar: p?.avatar_media_id ?? null, colour: p?.colour ?? null };
    }),
    teams,
    leftover,
  };
  const id = newId('drw_');
  const revealAt = new Date(Date.now() + 6000).toISOString();
  await run(db, 'INSERT INTO team_draws (id, tournament_id, created_by, reveal_at, data) VALUES (?,?,?,?,?)', id, t.id, actor.id, revealAt, JSON.stringify(data));
  await audit(db, t.community_id, actor.id, 'team.draw', 'tournament', t.id, undefined, { drawId: id, teams: teams.length });
  await activity(db, { communityId: t.community_id, tournamentId: t.id, kind: 'team_draw', actorId: actor.id, entityType: 'tournament', entityId: t.id, data: { teams: teams.length } });
  return { id, revealAt, data, fixturesProblem };
}

export async function latestDraw(db: D1Database, tid: string) {
  const r = await first<{ id: string; created_at: string; reveal_at: string; data: string }>(db, 'SELECT id, created_at, reveal_at, data FROM team_draws WHERE tournament_id = ? ORDER BY created_at DESC LIMIT 1', tid);
  return r ? { id: r.id, createdAt: r.created_at, revealAt: r.reveal_at, data: parseJson<DrawData>(r.data, { players: [], teams: [], leftover: [] }) } : null;
}

/** A team member picks (and optionally locks in) their own faction. Staff can set or unlock anyone's. */
export async function setMemberFaction(db: D1Database, actor: SessionUser, t: TournamentRow, participantId: string, playerId: string, factionId: string | null, lock: boolean | undefined, staff: boolean) {
  const row = await first<{ team_id: string; faction_locked_at: string | null }>(
    db,
    'SELECT tm.team_id, tm.faction_locked_at FROM participants pa JOIN players tp ON tp.id = pa.player_id JOIN team_members tm ON tm.team_id = tp.team_id WHERE pa.id = ? AND pa.tournament_id = ? AND tm.player_id = ?',
    participantId,
    t.id,
    playerId,
  );
  if (!row) throw new HttpError(404, 'not_found', 'That player is not in this team');
  if (!staff && actor.playerId !== playerId) throw new HttpError(403, 'forbidden', 'You can only choose your own faction');
  if (row.faction_locked_at && !staff) throw new HttpError(409, 'locked', 'Your faction is locked in. Ask an organiser if you need to change it.');
  if (factionId) {
    const f = await first(db, "SELECT 1 FROM factions WHERE id = ? AND game_id = ? AND status = 'active'", factionId, t.game_id);
    if (!f) throw new HttpError(400, 'validation', 'Unknown faction');
  }
  if (lock && !factionId) throw new HttpError(400, 'validation', 'Choose a faction before locking it in');
  const lockedAt = lock ? new Date().toISOString() : lock === false ? null : row.faction_locked_at;
  await run(db, 'UPDATE team_members SET faction_id = ?, faction_locked_at = ? WHERE team_id = ? AND player_id = ?', factionId, lockedAt, row.team_id, playerId);
  await audit(db, t.community_id, actor.id, 'team.faction', 'tournament', t.id, undefined, { playerId, factionId, locked: !!lockedAt });
}
