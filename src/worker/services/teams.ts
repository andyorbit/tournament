import type { SessionUser } from '../env';
import type { TournamentConfig } from '../../shared/engine/types';
import { HttpError, all, first, newId, parseJson, run } from '../lib/util';
import { audit, activity } from '../lib/audit';
import { addParticipant, lateEntryStatus, type TournamentRow } from './tournament';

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
}

export async function teamMembers(db: D1Database, tid: string): Promise<TeamMember[]> {
  return all<TeamMember>(
    db,
    `SELECT pa.id participant_id, mp.id player_id, mp.display_name, mp.avatar_media_id, mp.user_id,
            f.name faction_name, f.colour faction_colour, f.icon_preset faction_preset, f.icon_media_id faction_icon_media_id
       FROM participants pa JOIN players tp ON tp.id = pa.player_id AND tp.team_id IS NOT NULL
       JOIN team_members tm ON tm.team_id = tp.team_id JOIN players mp ON mp.id = tm.player_id
       LEFT JOIN factions f ON f.id = mp.preferred_faction_id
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

export async function createTeam(
  db: D1Database,
  actor: SessionUser,
  t: TournamentRow,
  aId: string,
  bId: string,
  opts: { name?: string | null; staff: boolean; overrideCutoff?: boolean },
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
  // Players entered on their own (e.g. before the event became 2v2) are folded into the team,
  // as long as they haven't played; their unplayed solo fixtures go.
  const solo = await all<{ id: string; player_id: string }>(db, "SELECT id, player_id FROM participants WHERE tournament_id = ? AND player_id IN (?,?) AND status = 'active'", t.id, aId, bId);
  for (const sp of solo) {
    if (!opts.staff) throw new HttpError(409, 'entered_solo', 'You are entered on your own; ask an organiser to pair you.');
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
    // Undo the team if the tournament refused it (full, closed, ...).
    await db.batch([db.prepare('DELETE FROM players WHERE id = ?').bind(teamPlayerId), db.prepare('DELETE FROM teams WHERE id = ?').bind(teamId)]);
    throw e;
  }
}

/** Splits a team before it has played. Members (or staff) only. */
export async function dissolveTeam(db: D1Database, actor: SessionUser, t: TournamentRow, participantId: string, staff: boolean) {
  const pa = await first<{ id: string; player_id: string; team_id: string | null }>(db, 'SELECT pa.id, pa.player_id, tp.team_id FROM participants pa JOIN players tp ON tp.id = pa.player_id WHERE pa.id = ? AND pa.tournament_id = ?', participantId, t.id);
  if (!pa?.team_id) throw new HttpError(404, 'not_found', 'Team not found');
  if (!staff && !(actor.playerId && (await first(db, 'SELECT 1 FROM team_members WHERE team_id = ? AND player_id = ?', pa.team_id, actor.playerId))))
    throw new HttpError(403, 'forbidden', 'Only team members can leave a team');
  const started = await first(db, "SELECT 1 FROM matches WHERE (participant_a = ?1 OR participant_b = ?1) AND status IN ('completed','in_progress','needs_resolution') LIMIT 1", pa.id);
  if (started) throw new HttpError(409, 'played', 'This team has already played. An organiser can withdraw it instead.');
  await db.batch([
    db.prepare("DELETE FROM matches WHERE (participant_a = ?1 OR participant_b = ?1) AND status IN ('pending','scheduled')").bind(pa.id),
    db.prepare('DELETE FROM participants WHERE id = ?').bind(pa.id),
    db.prepare('DELETE FROM players WHERE id = ?').bind(pa.player_id),
    db.prepare('DELETE FROM teams WHERE id = ?').bind(pa.team_id),
  ]);
  await audit(db, t.community_id, actor.id, 'team.dissolve', 'tournament', t.id, { teamId: pa.team_id }, undefined);
}
