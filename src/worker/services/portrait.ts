import { HttpError, all, first } from '../lib/util';

const PICTURE_READY = "EXISTS (SELECT 1 FROM media m WHERE m.id = p.avatar_media_id AND m.status = 'ready')";

export async function hasPortrait(db: D1Database, playerId: string | null): Promise<boolean> {
  return !!playerId && !!(await first(db, `SELECT 1 FROM players p WHERE p.id = ? AND ${PICTURE_READY}`, playerId));
}

/** Everyone who signs up for a tournament needs a profile picture. `selfId` is the person signing up, so the message fits. */
export async function requirePortraits(db: D1Database, playerIds: string[], selfId: string | null) {
  const missing = await all<{ id: string; display_name: string }>(db, `SELECT p.id, p.display_name FROM players p WHERE p.id IN (${playerIds.map(() => '?').join(',')}) AND NOT ${PICTURE_READY}`, ...playerIds);
  if (!missing.length) return;
  if (missing.some((p) => p.id === selfId)) throw new HttpError(409, 'portrait_required', 'You need a profile picture to enter a tournament. Add one on your profile page, then join.');
  throw new HttpError(409, 'partner_portrait_required', `${missing[0].display_name} needs to add a profile picture before you can team up.`);
}

/** The unfinished tournament a player is in (on their own or in a team), if any. */
export const currentTournament = (db: D1Database, playerId: string) =>
  first<{ name: string }>(
    db,
    `SELECT t.name FROM participants pa JOIN tournaments t ON t.id = pa.tournament_id
      WHERE pa.status = 'active' AND t.deleted_at IS NULL AND t.status NOT IN ('completed','archived','cancelled')
        AND (pa.player_id = ?1 OR pa.player_id IN (SELECT tp.id FROM players tp JOIN team_members tm ON tm.team_id = tp.team_id WHERE tm.player_id = ?1)) LIMIT 1`,
    playerId,
  );
