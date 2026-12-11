import type { Env, SessionUser } from '../env';
import type { TournamentConfig } from '../../shared/engine/types';
import { playsGame } from '../../shared/invites';
import { HttpError, all, first, newId, nowIso, parseJson, run } from '../lib/util';
import { audit } from '../lib/audit';
import { discordUrl } from '../lib/discord';
import { isDiscordWebhook } from './notify';
import { addParticipant, lateEntryStatus, type TournamentRow } from './tournament';

/** SQL: is player `p` entered in tournament ?1, alone or as part of a team? */
const ENTERED = `EXISTS (SELECT 1 FROM participants pa WHERE pa.tournament_id = ?1 AND pa.status = 'active'
    AND (pa.player_id = p.id OR pa.player_id IN (SELECT tp.id FROM players tp JOIN team_members tm ON tm.team_id = tp.team_id WHERE tm.player_id = p.id)))`;

export interface InviteCandidate {
  id: string;
  name: string;
  avatar: string | null;
  discord: boolean;
  games: string[] | null;
  plays: boolean;
  status: 'entered' | 'invited' | 'declined' | null;
}

/** Everyone with an account who could be invited, and how far they have got. */
export async function inviteCandidates(db: D1Database, communityId: string, gameId: string, tournamentId: string | null): Promise<InviteCandidate[]> {
  const rows = await all<{ id: string; display_name: string; avatar_media_id: string | null; favourite_games: string | null; discord: number; status: string | null; entered: number }>(
    db,
    `SELECT p.id, p.display_name, p.avatar_media_id, p.favourite_games, ti.status,
            EXISTS (SELECT 1 FROM auth_identities ai WHERE ai.user_id = u.id AND ai.provider = 'discord') discord, ${ENTERED} entered
       FROM players p JOIN users u ON u.id = p.user_id AND u.status = 'active' AND u.role != 'spectator'
       LEFT JOIN tournament_invites ti ON ti.player_id = p.id AND ti.tournament_id = ?1
      WHERE p.community_id = ?2 AND p.team_id IS NULL AND p.anonymised = 0 ORDER BY p.display_name COLLATE NOCASE`,
    tournamentId ?? '',
    communityId,
  );
  return rows.map((r) => {
    const games = parseJson<string[] | null>(r.favourite_games, null);
    return { id: r.id, name: r.display_name, avatar: r.avatar_media_id, discord: !!r.discord, games, plays: playsGame(games, gameId), status: r.entered ? 'entered' : ((r.status as 'invited' | 'declined' | null) ?? null) };
  });
}

/**
 * The channel invitations go to: the tournament's own announcements webhook, or, for a new
 * tournament without one, the one most recently set up on another tournament in the community.
 */
export async function inviteChannel(db: D1Database, communityId: string, tournamentId: string | null) {
  const rows = await all<{ id: string; name: string; discord: string | null }>(
    db,
    'SELECT id, name, discord FROM tournaments WHERE community_id = ? AND deleted_at IS NULL AND is_sandbox = 0 ORDER BY id = ? DESC, created_at DESC',
    communityId,
    tournamentId ?? '',
  );
  for (const r of rows) {
    const url = parseJson<{ announceWebhook?: string }>(r.discord, {}).announceWebhook;
    if (url && isDiscordWebhook(url)) return { url, borrowedFrom: r.id === tournamentId ? null : r.name };
  }
  return null;
}

const plain = (s: string) => s.replace(/@/g, '@\u200b').replace(/([*_~`|>\\[\]])/g, '\\$1');

/** Invite registered players: an inbox message each, plus one Discord post that pings those with Discord linked. */
export async function invitePlayers(env: Env, actor: SessionUser, t: TournamentRow, playerIds: string[], opts: { discord: boolean; message?: string | null }) {
  const db = env.DB;
  if (t.is_sandbox) throw new HttpError(409, 'sandbox', 'Sandboxes never notify anyone');
  const open = t.status === 'registration_open' || (await lateEntryStatus(db, t)).open;
  if (!open) throw new HttpError(409, 'closed', 'Open registration first (Control tab), so the people you invite can accept.');
  const wanted = new Set(playerIds);
  const chosen = (await inviteCandidates(db, actor.communityId, t.game_id, t.id)).filter((p) => wanted.has(p.id) && p.status !== 'entered');
  if (!chosen.length) throw new HttpError(400, 'nobody', 'Everyone you picked is already in this tournament');
  const people = await all<{ player_id: string; user_id: string; discord_id: string | null; channels: string | null; muted_until: string | null }>(
    db,
    `SELECT p.id player_id, p.user_id, ai.provider_user_id discord_id, np.channels, np.muted_until
       FROM players p LEFT JOIN auth_identities ai ON ai.user_id = p.user_id AND ai.provider = 'discord' LEFT JOIN notification_preferences np ON np.user_id = p.user_id
      WHERE p.id IN (SELECT value FROM json_each(?))`,
    JSON.stringify(chosen.map((p) => p.id)),
  );
  const path = `/t/${t.slug}`;
  const now = nowIso();
  await db.batch(
    people.flatMap((p) => [
      db
        .prepare("INSERT INTO tournament_invites (tournament_id, player_id, invited_by, invited_at) VALUES (?,?,?,?) ON CONFLICT (tournament_id, player_id) DO UPDATE SET status = 'invited', invited_by = excluded.invited_by, invited_at = excluded.invited_at, responded_at = NULL")
        .bind(t.id, p.player_id, actor.id, now),
      db.prepare('INSERT INTO inbox (id, user_id, title, body, url) VALUES (?,?,?,?,?)').bind(newId('in_'), p.user_id, `You're invited: ${t.name}`, opts.message || 'Open the tournament page to accept or decline.', path),
    ]),
  );

  // Respect members who turned Discord notifications off or muted them: named, but not pinged.
  const pingable = people.filter((p) => p.discord_id && parseJson<{ discord?: boolean }>(p.channels, {}).discord !== false && !(p.muted_until && p.muted_until > now));
  const pinged = new Set(pingable.map((p) => p.player_id));
  const notPinged = chosen.filter((p) => !pinged.has(p.id)).map((p) => p.name);
  let discord: { posted: boolean; error?: string } = { posted: false };
  if (opts.discord) {
    const channel = await inviteChannel(db, actor.communityId, t.id);
    if (!channel) discord = { posted: false, error: 'No Discord announcements webhook is set up on any tournament yet.' };
    else discord = await postInvite(env, channel.url, t, path, pingable.map((p) => p.discord_id!), notPinged, opts.message ?? null);
  }
  await audit(db, t.community_id, actor.id, 'tournament.invite', 'tournament', t.id, undefined, { players: chosen.length, discord });
  return { invited: chosen.length, pinged: discord.posted ? pinged.size : 0, notPinged, discord };
}

async function postInvite(env: Env, url: string, t: TournamentRow, path: string, ids: string[], others: string[], message: string | null) {
  const cfg = parseJson<TournamentConfig>(t.config, null as never);
  const game = await first<{ name: string }>(env.DB, 'SELECT name FROM games WHERE id = ?', t.game_id);
  const link = `${env.APP_URL.replace(/\/$/, '')}${path}`;
  const lines = [
    `**${plain(game?.name ?? 'Tournament')}** · ${cfg.teamSize > 1 ? '2v2' : '1v1'} · up to ${cfg.maxParticipants} ${cfg.teamSize > 1 ? 'teams' : 'players'}`,
    message ? plain(message) : '',
    others.length ? `Also invited: ${others.map(plain).join(', ')}`.slice(0, 1500) : '',
    `**[Accept or decline here](${link})**`,
  ].filter(Boolean);
  // Discord caps a message at 2000 characters, so large groups are pinged over several messages.
  const groups: string[][] = [];
  for (let i = 0; i < Math.max(1, ids.length); i += 60) groups.push(ids.slice(i, i + 60));
  for (const [i, g] of groups.entries()) {
    const res = await fetch(`${discordUrl(env, url)}?wait=true`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        content: `⚔️ ${g.map((id) => `<@${id}>`).join(' ')} You're invited to a new tournament!`.replace('  ', ' '),
        allowed_mentions: { parse: [], users: g },
        embeds: i === 0 ? [{ title: t.name.slice(0, 250), url: link, color: 0xc9a24a, description: lines.join('\n\n').slice(0, 4000) }] : [],
      }),
    }).catch(() => null);
    if (!res?.ok) return { posted: i > 0, error: res?.status === 429 ? 'Discord is rate limiting this channel. Try again in a minute.' : `Discord rejected the post${res ? ` (HTTP ${res.status})` : ''}.` };
  }
  return { posted: true };
}

/**
 * A player enters a tournament themselves: open registration, late entry, or an invitation
 * (which counts as approval to join late). Every refusal is an explicit error.
 */
export async function optIn(db: D1Database, actor: SessionUser, t: TournamentRow, factionId: string | null) {
  if (!actor.playerId || actor.role === 'spectator') throw new HttpError(403, 'forbidden', 'Spectators cannot join tournaments');
  const invited = !!(await first(db, 'SELECT 1 FROM tournament_invites WHERE tournament_id = ? AND player_id = ?', t.id, actor.playerId));
  const before = await first<{ status: string }>(db, 'SELECT status FROM participants WHERE tournament_id = ? AND player_id = ?', t.id, actor.playerId);
  if (before && before.status !== 'active' && !invited) throw new HttpError(409, 'withdrawn', 'You were withdrawn from this tournament. Ask an organiser to add you back.');
  const late = await lateEntryStatus(db, t);
  if (t.status !== 'registration_open' && !(late.open && (late.selfJoin || invited))) throw new HttpError(409, 'closed', 'Registration is not open for this tournament');
  if (factionId && !(await first(db, "SELECT 1 FROM factions WHERE id = ? AND game_id = ? AND status = 'active'", factionId, t.game_id))) throw new HttpError(400, 'validation', 'Unknown faction');
  return addParticipant(db, actor.id, t, actor.playerId, factionId, { selfJoin: !invited, enforceMax: true, requirePortrait: true });
}

export async function declineInvite(db: D1Database, actor: SessionUser, t: TournamentRow) {
  const r = await run(db, "UPDATE tournament_invites SET status = 'declined', responded_at = ? WHERE tournament_id = ? AND player_id = ?", nowIso(), t.id, actor.playerId);
  if (!r.meta.changes) throw new HttpError(404, 'not_found', 'You have no invitation to this tournament');
}

/** Invitations still waiting for this player's answer, for tournaments they can actually join. */
export async function pendingInvites(db: D1Database, playerId: string) {
  const rows = await all<TournamentRow & { game: string }>(
    db,
    `SELECT t.*, g.name game FROM tournament_invites ti JOIN tournaments t ON t.id = ti.tournament_id JOIN games g ON g.id = t.game_id
      WHERE ti.player_id = ?1 AND ti.status = 'invited' AND t.deleted_at IS NULL AND t.status IN ('registration_open','scheduled','active','paused')
        AND NOT EXISTS (SELECT 1 FROM participants pa WHERE pa.tournament_id = t.id AND pa.status = 'active'
          AND (pa.player_id = ?1 OR pa.player_id IN (SELECT tp.id FROM players tp JOIN team_members tm ON tm.team_id = tp.team_id WHERE tm.player_id = ?1)))
      ORDER BY ti.invited_at DESC`,
    playerId,
  );
  const out: { id: string; slug: string; name: string; game: string }[] = [];
  for (const t of rows) if (t.status === 'registration_open' || (await lateEntryStatus(db, t)).open) out.push({ id: t.id, slug: t.slug, name: t.name, game: t.game });
  return out;
}
