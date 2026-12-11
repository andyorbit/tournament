import { Hono } from 'hono';
import { currentTournament } from '../services/portrait';
import { importDiscordAvatar } from '../services/discordAvatar';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { HttpError, all, body, first, hasRole, newId, nowIso, parseJson, requireRole, requireUser, run } from '../lib/util';
import { pendingInvites } from '../services/tournamentInvites';
import { requireView } from '../lib/access';
import { audit } from '../lib/audit';
import { randomToken, sha256Hex } from '../lib/crypto';
import { achievementsFor, eloFor, playerMatches, resultOf, summarise } from '../services/stats';
import { leagueStandings } from '../services/tournament';

export const players = new Hono<AppEnv>();

const PUBLIC_FIELDS = 'p.id, p.display_name, p.nickname, p.bio, p.avatar_media_id, p.banner_media_id, p.preferred_faction_id, p.army_name, p.social_links, p.favourite_games, p.visibility, p.created_at, p.user_id IS NOT NULL registered, p.anonymised';

players.get('/', async (c) => {
  await requireView(c);
  const u = c.get('user');
  const rows = await all<Record<string, unknown> & { id: string; visibility: string }>(
    c.env.DB,
    `SELECT ${PUBLIC_FIELDS}, f.name faction_name, f.colour faction_colour, f.icon_preset faction_preset, us.role,
       (SELECT COUNT(*) FROM tournaments t JOIN participants pa ON pa.id = t.champion_participant_id WHERE pa.player_id = p.id AND t.is_sandbox = 0) titles
       FROM players p LEFT JOIN factions f ON f.id = p.preferred_faction_id LEFT JOIN users us ON us.id = p.user_id
      WHERE p.community_id = ? AND p.anonymised = 0 AND p.team_id IS NULL ORDER BY p.display_name`,
    c.get('communityId'),
  );
  const visible = rows.filter((r) => (u ? true : r.visibility === 'public'));
  const records = await all<{ player_id: string; w: number; d: number; l: number }>(
    c.env.DB,
    `SELECT pa.player_id,
       SUM(CASE WHEN m.winner = pa.id THEN 1 ELSE 0 END) w,
       SUM(CASE WHEN m.outcome = 'draw' AND m.winner IS NULL THEN 1 ELSE 0 END) d,
       SUM(CASE WHEN m.winner IS NOT NULL AND m.winner != pa.id THEN 1 ELSE 0 END) l
     FROM participants pa JOIN matches m ON (m.participant_a = pa.id OR m.participant_b = pa.id) AND m.status = 'completed' AND m.outcome != 'abandoned'
     JOIN tournaments t ON t.id = m.tournament_id AND t.is_sandbox = 0 GROUP BY pa.player_id`,
  );
  const rec = new Map(records.map((r) => [r.player_id, r]));
  return c.json({ players: visible.map((p) => ({ ...p, social_links: parseJson(p.social_links as string, {}), record: rec.get(p.id) ?? { w: 0, d: 0, l: 0 }, role: hasRole(u, 'admin') ? p.role : undefined })) });
});

players.get('/:id', async (c) => {
  const p = await first<Record<string, unknown> & { id: string; visibility: string; user_id?: string }>(c.env.DB, `SELECT ${PUBLIC_FIELDS}, p.user_id FROM players p WHERE p.id = ? AND p.community_id = ?`, c.req.param('id'), c.get('communityId'));
  if (!p) throw new HttpError(404, 'not_found', 'Player not found');
  const u = c.get('user');
  const isSelf = !!u && p.user_id === u.id;
  if (!isSelf && !hasRole(u, 'admin')) await requireView(c, { profileVisibility: p.visibility === 'private' ? 'community' : p.visibility });
  const gameId = c.req.query('game') || undefined;
  const ms = await playerMatches(c.env.DB, p.id, gameId);
  const stats = summarise(ms);
  const games = [...new Map(ms.map((m) => [m.game_id, { id: m.game_id, name: m.game_name }])).values()];
  const elo = gameId || games[0] ? (await eloFor(c.env.DB, gameId ?? games[0].id)).get(p.id) ?? null : null;
  const tournaments = await all<{ id: string; slug: string; name: string; status: string; faction: string | null; army_name: string | null; champion: number; participant_id: string }>(
    c.env.DB,
    `SELECT t.id, t.slug, t.name, t.status, f.name faction, pa.army_name, (t.champion_participant_id = pa.id) champion, pa.id participant_id
       FROM participants pa JOIN tournaments t ON t.id = pa.tournament_id LEFT JOIN factions f ON f.id = pa.faction_id
      WHERE pa.player_id = ? AND t.is_sandbox = 0 AND t.deleted_at IS NULL AND pa.status != 'removed' ORDER BY t.created_at DESC`,
    p.id,
  );
  const placements = [];
  for (const t of tournaments) {
    let place: string | null = t.champion ? 'Champion' : null;
    if (!place) {
      const f = await first<{ winner: string | null; a: string; b: string; status: string }>(c.env.DB, "SELECT winner, participant_a a, participant_b b, status FROM matches WHERE tournament_id = ? AND bracket_key = 'F'", t.id);
      if (f?.status === 'completed' && (f.a === t.participant_id || f.b === t.participant_id)) place = 'Finalist';
    }
    const st = await leagueStandings(c.env.DB, t.id);
    const row = st?.rows.find((r) => r.participantId === t.participant_id);
    placements.push({ ...t, place, leaguePosition: row?.position ?? null });
  }
  const achievements = await achievementsFor(c.env.DB, p.id, ms);
  const defs = await all(c.env.DB, 'SELECT key, name, description, icon FROM achievements WHERE enabled = 1');
  const gallery = await all(
    c.env.DB,
    `SELECT md.id, md.width, md.height, md.caption, md.alt_text, md.variants, a.entity_id match_id, a.role FROM attachments a JOIN media md ON md.id = a.media_id
      WHERE md.uploaded_by = ? AND md.status = 'ready' AND md.category = 'image' AND a.role IN ('gallery','showcase') ORDER BY md.created_at DESC LIMIT 48`,
    p.user_id ?? '',
  );
  const showcase = await all(
    c.env.DB,
    `SELECT md.id, md.width, md.height, md.caption, md.alt_text, md.variants, md.category, md.original_filename, md.mime, md.size, a.id attachment_id FROM attachments a JOIN media md ON md.id = a.media_id
      WHERE a.entity_type = 'player' AND a.entity_id = ? AND a.role = 'showcase' AND md.status = 'ready' ORDER BY a.sort_order`,
    p.id,
  );
  const identities = await all(c.env.DB, "SELECT provider, provider_username, avatar_url FROM auth_identities WHERE user_id = ? AND provider = 'discord'", p.user_id ?? '');
  return c.json({
    player: { ...p, user_id: undefined, favourite_games: parseJson(p.favourite_games as string | null, null), social_links: parseJson(p.social_links as string, {}), isSelf, discord: identities[0] ?? null },
    stats: { ...stats, elo, scope: gameId ? 'game' : 'lifetime' },
    games,
    matches: ms.slice(-30).reverse().map((m) => ({ ...m, result: resultOf(m) })),
    tournaments: placements,
    achievements: achievements.map((a) => ({ ...a, ...(defs as { key: string }[]).find((d) => d.key === a.key) })),
    gallery: gallery.map((g) => ({ ...(g as object), variants: parseJson((g as { variants: string }).variants, {}) })),
    showcase: showcase.map((g) => ({ ...(g as object), variants: parseJson((g as { variants: string }).variants, {}) })),
  });
});

players.get('/:id/head-to-head/:other', async (c) => {
  await requireView(c);
  const ms = (await playerMatches(c.env.DB, c.req.param('id'))).filter((m) => m.opp_player === c.req.param('other'));
  return c.json({ summary: summarise(ms), matches: ms.reverse() });
});

const profileInput = z.object({
  displayName: z.string().trim().min(1).max(40).optional(),
  nickname: z.string().max(40).nullish(),
  bio: z.string().max(2000).nullish(),
  preferredFactionId: z.string().max(40).nullish(),
  armyName: z.string().max(60).nullish(),
  socialLinks: z.record(z.string().max(20), z.string().url().max(200).refine((s) => s.startsWith('https://'), 'Links must use https')).nullish(),
  visibility: z.enum(['public', 'community', 'private']).optional(),
  avatarMediaId: z.string().max(40).nullish(),
  bannerMediaId: z.string().max(40).nullish(),
  timezone: z.string().max(60).optional(),
  games: z.array(z.string().max(40)).max(50).optional(),
});

async function updateProfile(db: D1Database, playerId: string, b: z.infer<typeof profileInput>, userId: string | null) {
  const map: [string, unknown][] = (
    [
      ['display_name', b.displayName],
      ['nickname', b.nickname],
      ['bio', b.bio],
      ['preferred_faction_id', b.preferredFactionId],
      ['army_name', b.armyName],
      ['social_links', b.socialLinks === undefined ? undefined : JSON.stringify(b.socialLinks ?? {})],
      ['visibility', b.visibility],
      ['avatar_media_id', b.avatarMediaId],
      ['banner_media_id', b.bannerMediaId],
      ['favourite_games', b.games === undefined ? undefined : JSON.stringify(b.games)],
    ] as [string, unknown][]
  ).filter(([, v]) => v !== undefined);
  if (map.length) await run(db, `UPDATE players SET ${map.map(([k]) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...map.map(([, v]) => v ?? null), nowIso(), playerId);
  if (b.timezone && userId) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: b.timezone });
    } catch {
      throw new HttpError(400, 'validation', 'Unknown time zone');
    }
    await run(db, 'UPDATE users SET timezone = ? WHERE id = ?', b.timezone, userId);
  }
}

players.put('/me', async (c) => {
  const u = requireUser(c);
  if (!u.playerId) throw new HttpError(400, 'no_player', 'No player profile');
  const b = await body(c, profileInput);
  for (const mid of [b.avatarMediaId, b.bannerMediaId]) {
    if (mid) {
      const ok = await first(c.env.DB, "SELECT 1 FROM media WHERE id = ? AND (uploaded_by = ? OR collection IS NOT NULL) AND status = 'ready' AND category = 'image'", mid, u.id);
      if (!ok) throw new HttpError(400, 'validation', 'Choose one of your own images');
    }
  }
  if (b.avatarMediaId === null) {
    const t = await currentTournament(c.env.DB, u.playerId);
    if (t) throw new HttpError(409, 'portrait_required', `You're in ${t.name}, so you need a profile picture. You can replace it, but not remove it.`);
  }
  await updateProfile(c.env.DB, u.playerId, b, u.id);
  return c.json({ ok: true });
});

/** Import the linked Discord avatar into R2 (fetch limited to Discord's CDN — no SSRF). */
players.post('/me/discord-avatar', async (c) => {
  const u = requireUser(c);
  return c.json({ id: await importDiscordAvatar(c.env, u.id) });
});

// ---- Admin player management ----
players.post('/', async (c) => {
  const u = requireRole(c, 'moderator');
  const b = await body(c, z.object({ displayName: z.string().trim().min(1).max(40), preferredFactionId: z.string().max(40).nullish() }));
  const id = newId('p_');
  await run(c.env.DB, 'INSERT INTO players (id, community_id, display_name, preferred_faction_id) VALUES (?,?,?,?)', id, u.communityId, b.displayName, b.preferredFactionId ?? null);
  await audit(c.env.DB, u.communityId, u.id, 'player.create', 'player', id, undefined, b);
  return c.json({ id });
});

players.put('/:id', async (c) => {
  const u = requireRole(c, 'moderator');
  const b = await body(c, profileInput);
  for (const mid of [b.avatarMediaId, b.bannerMediaId]) {
    if (mid && !(await first(c.env.DB, "SELECT 1 FROM media WHERE id = ? AND community_id = ? AND status = 'ready' AND category = 'image'", mid, u.communityId)))
      throw new HttpError(400, 'validation', 'Unknown image');
  }
  const p = await first<{ id: string; user_id: string | null }>(c.env.DB, 'SELECT id, user_id FROM players WHERE id = ? AND community_id = ?', c.req.param('id'), u.communityId);
  if (!p) throw new HttpError(404, 'not_found', 'Player not found');
  await updateProfile(c.env.DB, p.id, { ...b, timezone: undefined }, null);
  await audit(c.env.DB, u.communityId, u.id, 'player.update', 'player', p.id, undefined, b);
  return c.json({ ok: true });
});

// ---- Personal dashboard ----
export const me = new Hono<AppEnv>();

me.get('/dashboard', async (c) => {
  const u = requireUser(c);
  if (!u.playerId) return c.json({ next: null, outstanding: [], tournaments: [], invites: [] });
  // "Me" includes any 2v2 teams I'm in.
  const teamIds = (await all<{ id: string }>(c.env.DB, 'SELECT pl.id FROM players pl JOIN team_members tm ON tm.team_id = pl.team_id WHERE tm.player_id = ?', u.playerId)).map((r) => r.id);
  const myIds = [u.playerId, ...teamIds];
  const inList = myIds.map(() => '?').join(',');
  const outstanding = await all<Record<string, unknown> & { id: string; tournament_id: string; scheduled_at: string | null; participant_a: string; participant_b: string }>(
    c.env.DB,
    `SELECT m.*, t.name tournament_name, t.slug tournament_slug, t.discord, s.config stage_config,
            pa.player_id a_player, pb.player_id b_player, p1.display_name a_name, p2.display_name b_name, p1.avatar_media_id a_avatar, p2.avatar_media_id b_avatar,
            f1.name a_faction, f2.name b_faction, f1.icon_preset a_preset, f2.icon_preset b_preset, f1.colour a_colour, f2.colour b_colour
       FROM matches m JOIN tournaments t ON t.id = m.tournament_id AND t.deleted_at IS NULL AND t.status IN ('active','scheduled','paused')
       JOIN stages s ON s.id = m.stage_id
       JOIN participants pa ON pa.id = m.participant_a JOIN participants pb ON pb.id = m.participant_b
       JOIN players p1 ON p1.id = pa.player_id JOIN players p2 ON p2.id = pb.player_id
       LEFT JOIN factions f1 ON f1.id = pa.faction_id LEFT JOIN factions f2 ON f2.id = pb.faction_id
      WHERE (pa.player_id IN (${inList}) OR pb.player_id IN (${inList})) AND m.status IN ('pending','scheduled','in_progress','needs_resolution')
      ORDER BY m.status = 'in_progress' DESC, m.scheduled_at IS NULL, m.scheduled_at, m.round, m.sequence`,
    ...myIds,
    ...myIds,
  );
  const statuses = await all<{ tournament_id: string; player_id: string; state: string; match_id: string | null }>(c.env.DB, 'SELECT tournament_id, player_id, state, match_id FROM player_status WHERE tournament_id IN (SELECT DISTINCT tournament_id FROM participants WHERE player_id = ?)', u.playerId);
  const myTournaments = await all<{ id: string; slug: string; name: string; status: string; participant_id: string }>(c.env.DB, `SELECT t.id, t.slug, t.name, t.status, pa.id participant_id FROM participants pa JOIN tournaments t ON t.id = pa.tournament_id WHERE pa.player_id IN (${inList}) AND pa.status = 'active' AND t.deleted_at IS NULL AND t.is_sandbox = 0 AND t.status NOT IN ('archived','cancelled','draft') ORDER BY t.created_at DESC`, ...myIds);
  const positions = [];
  for (const t of myTournaments) {
    const st = await leagueStandings(c.env.DB, t.id);
    const row = st?.rows.find((r) => r.participantId === t.participant_id);
    const total = await first<{ done: number; all: number }>(c.env.DB, "SELECT SUM(status = 'completed') done, COUNT(*) \"all\" FROM matches WHERE tournament_id = ? AND status != 'cancelled'", t.id);
    positions.push({ ...t, position: row?.position ?? null, of: st?.rows.length ?? null, points: row?.points ?? null, form: row?.form ?? [], qualifies: row?.qualifies ?? null, progress: total });
  }
  const recent = await all(
    c.env.DB,
    `SELECT a.*, p.display_name actor_name, p.avatar_media_id actor_avatar FROM activity a LEFT JOIN players p ON p.user_id = a.actor_id
      WHERE a.community_id = ? AND (a.tournament_id IS NULL OR a.tournament_id IN (SELECT tournament_id FROM participants WHERE player_id = ?)) ORDER BY a.updated_at DESC LIMIT 12`,
    u.communityId,
    u.playerId,
  );
  const unread = await first<{ n: number }>(c.env.DB, 'SELECT COUNT(*) n FROM inbox WHERE user_id = ? AND read_at IS NULL', u.id);
  const shots = await all(c.env.DB, "SELECT md.id, md.width, md.height, md.alt_text, md.caption, md.variants, a.entity_id match_id FROM attachments a JOIN media md ON md.id = a.media_id WHERE a.role = 'gallery' AND md.category = 'image' AND md.status = 'ready' AND md.community_id = ? ORDER BY md.created_at DESC LIMIT 8", u.communityId);
  const decorate = (m: (typeof outstanding)[number]) => {
    const discord = parseJson<{ rooms?: { name: string; url?: string }[]; guildUrl?: string }>(m.discord as string, {});
    const mine = myIds.includes(m.a_player as string) ? 'a' : 'b';
    return {
      ...m,
      discord: undefined,
      stage_config: undefined,
      mySide: mine,
      roomUrl: discord.rooms?.find((r) => r.name === m.room)?.url ?? discord.guildUrl ?? null,
      opponentReady: statuses.some((s) => s.tournament_id === m.tournament_id && s.player_id === (mine === 'a' ? m.b_player : m.a_player) && s.state === 'ready'),
      iAmReady: statuses.some((s) => s.tournament_id === m.tournament_id && s.player_id === u.playerId && s.state === 'ready'),
    };
  };
  return c.json({
    next: outstanding[0] ? decorate(outstanding[0]) : null,
    outstanding: outstanding.map(decorate),
    tournaments: positions,
    activity: recent,
    invites: await pendingInvites(c.env.DB, u.playerId),
    unread: unread?.n ?? 0,
    screenshots: shots.map((s) => ({ ...(s as object), variants: parseJson((s as { variants: string }).variants, {}) })),
    serverTime: nowIso(),
  });
});

// ---- Availability ----
const slot = z.object({ kind: z.enum(['weekly', 'exception']), weekday: z.number().int().min(0).max(6).nullish(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(), start: z.string().regex(/^\d\d:\d\d$/), end: z.string().regex(/^\d\d:\d\d$/), available: z.boolean().default(true) });

me.get('/availability', async (c) => {
  const u = requireUser(c);
  return c.json({ slots: await all(c.env.DB, 'SELECT kind, weekday, date, start_time start, end_time "end", available FROM availability WHERE player_id = ? ORDER BY kind, weekday, date, start_time', u.playerId ?? ''), timezone: u.timezone });
});

me.put('/availability', async (c) => {
  const u = requireUser(c);
  if (!u.playerId) throw new HttpError(400, 'no_player', 'No player profile');
  const b = await body(c, z.object({ slots: z.array(slot).max(200) }));
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM availability WHERE player_id = ?').bind(u.playerId),
    ...b.slots.map((s) => c.env.DB.prepare('INSERT INTO availability (id, player_id, kind, weekday, date, start_time, end_time, available) VALUES (?,?,?,?,?,?,?,?)').bind(newId('av_'), u.playerId, s.kind, s.weekday ?? null, s.date ?? null, s.start, s.end, s.available ? 1 : 0)),
  ]);
  return c.json({ ok: true });
});

/** Everyone's weekly availability (times are in each player's own zone, returned with it). */
me.get('/availability/all', async (c) => {
  requireUser(c);
  const tid = c.req.query('tournament');
  const rows = await all(
    c.env.DB,
    `SELECT a.player_id, p.display_name, u.timezone, a.kind, a.weekday, a.date, a.start_time start, a.end_time "end", a.available FROM availability a JOIN players p ON p.id = a.player_id LEFT JOIN users u ON u.id = p.user_id
      WHERE p.community_id = ? AND (? IS NULL OR p.id IN (SELECT player_id FROM participants WHERE tournament_id = ?))`,
    c.get('communityId'),
    tid ?? null,
    tid ?? null,
  );
  return c.json({ slots: rows });
});

// ---- Calendar token, data export, account deletion ----
me.post('/calendar-token', async (c) => {
  const u = requireUser(c);
  const token = randomToken(24);
  await run(c.env.DB, 'UPDATE users SET calendar_token_hash = ? WHERE id = ?', await sha256Hex(token), u.id);
  return c.json({ url: `${c.env.APP_URL}/cal/${token}.ics` });
});

me.get('/export', async (c) => {
  const u = requireUser(c);
  const user = await first(c.env.DB, 'SELECT id, role, email, timezone, created_at FROM users WHERE id = ?', u.id);
  const player = await first(c.env.DB, 'SELECT * FROM players WHERE user_id = ?', u.id);
  const data = {
    exportedAt: nowIso(),
    user,
    player,
    identities: await all(c.env.DB, 'SELECT provider, provider_username, created_at FROM auth_identities WHERE user_id = ?', u.id),
    availability: await all(c.env.DB, 'SELECT * FROM availability WHERE player_id = ?', u.playerId ?? ''),
    notes: await all(c.env.DB, 'SELECT entity_type, entity_id, kind, body, created_at FROM notes WHERE author_id = ? AND deleted_at IS NULL', u.id),
    uploads: await all(c.env.DB, "SELECT id, original_filename, mime, size, created_at FROM media WHERE uploaded_by = ? AND status = 'ready'", u.id),
    preferences: await first(c.env.DB, 'SELECT * FROM notification_preferences WHERE user_id = ?', u.id),
  };
  return new Response(JSON.stringify(data, null, 2), { headers: { 'content-type': 'application/json', 'content-disposition': 'attachment; filename="my-data.json"' } });
});

/** Deletes the account and personal data; competitive history is kept but anonymised. */
me.post('/delete', async (c) => {
  const u = requireUser(c);
  const b = await body(c, z.object({ confirm: z.literal('DELETE') }));
  void b;
  if (u.role === 'owner') {
    const owners = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) n FROM users WHERE role = 'owner' AND status = 'active'");
    if ((owners?.n ?? 0) < 2) throw new HttpError(409, 'last_owner', 'Transfer ownership before deleting the only owner account');
  }
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE players SET display_name = 'Former player', nickname = NULL, bio = NULL, avatar_media_id = NULL, banner_media_id = NULL, social_links = NULL, army_name = NULL, user_id = NULL, anonymised = 1, visibility = 'community' WHERE user_id = ?").bind(u.id),
    c.env.DB.prepare("UPDATE media SET status = 'deleted', deleted_at = ? WHERE uploaded_by = ?").bind(nowIso(), u.id),
    c.env.DB.prepare('DELETE FROM availability WHERE player_id = ?').bind(u.playerId ?? ''),
    c.env.DB.prepare('DELETE FROM auth_identities WHERE user_id = ?').bind(u.id),
    c.env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').bind(u.id),
    c.env.DB.prepare("UPDATE users SET email = NULL, password_hash = NULL, status = 'deleted', calendar_token_hash = NULL WHERE id = ?").bind(u.id),
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id),
  ]);
  await audit(c.env.DB, u.communityId, null, 'account.delete', 'user', u.id);
  return c.json({ ok: true });
});
