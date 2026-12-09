import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { HttpError, all, body, first, hasRole, newId, nowIso, parseJson, requireRole, requireUser, run } from '../lib/util';
import { requireView } from '../lib/access';
import { rateLimit } from '../lib/rate';
import { audit, activity } from '../lib/audit';
import { resultSchema } from '../../shared/schemas';
import { canActOnMatch, getParticipants, publicMatchResult, reportResult, resetMatch, scheduleMatch, type MatchRow, type TournamentRow } from '../services/tournament';
import { cancelMatchDeliveries, emitEvent } from '../services/notify';
import { icsEvent, icsWrap } from './calendar';

export const matches = new Hono<AppEnv>();

async function loadMatch(c: { env: AppEnv['Bindings']; get: (k: 'communityId') => string }, id: string) {
  const m = await first<MatchRow>(c.env.DB, 'SELECT * FROM matches WHERE id = ?', id);
  if (!m) throw new HttpError(404, 'not_found', 'Match not found');
  const t = await first<TournamentRow>(c.env.DB, 'SELECT * FROM tournaments WHERE id = ? AND community_id = ? AND deleted_at IS NULL', m.tournament_id, c.get('communityId'));
  if (!t) throw new HttpError(404, 'not_found', 'Match not found');
  return { m, t };
}

/** The battle report: one request with everything the match page needs. */
matches.get('/:id', async (c) => {
  const { m, t } = await loadMatch(c, c.req.param('id'));
  await requireView(c, { tournamentVisibility: t.visibility });
  const u = c.get('user');
  const parts = await getParticipants(c.env.DB, t.id);
  const pa = parts.find((p) => p.id === m.participant_a) ?? null;
  const pb = parts.find((p) => p.id === m.participant_b) ?? null;
  const stage = await first<{ name: string; type: string; config: string }>(c.env.DB, 'SELECT name, type, config FROM stages WHERE id = ?', m.stage_id);
  const game = await first<{ id: string; name: string; terminology: string | null; features: string | null }>(c.env.DB, 'SELECT id, name, terminology, features FROM games WHERE id = ?', t.game_id);
  const [heroes, maps, gallery, attachments, notes, reactions, history, games] = await Promise.all([
    all<{ id: string; name: string; faction_id: string | null; portrait_media_id: string | null; status: string }>(c.env.DB, 'SELECT id, name, faction_id, portrait_media_id, status FROM heroes WHERE game_id = ? ORDER BY sort_order', t.game_id),
    all<{ id: string; name: string; image_media_id: string | null; status: string }>(c.env.DB, 'SELECT id, name, image_media_id, status FROM maps WHERE game_id = ? ORDER BY sort_order', t.game_id),
    all(
      c.env.DB,
      `SELECT a.id attachment_id, a.featured, a.sort_order, a.entity_type, a.entity_id, a.created_by, md.id, md.mime, md.width, md.height, md.caption, md.alt_text, md.variants, md.created_at, md.size, md.original_filename, p.display_name uploader
         FROM attachments a JOIN media md ON md.id = a.media_id LEFT JOIN players p ON p.user_id = a.created_by
        WHERE ((a.entity_type = 'match' AND a.entity_id = ?) OR (a.entity_type = 'match_game' AND a.entity_id IN (SELECT id FROM match_games WHERE match_id = ?)))
          AND a.role = 'gallery' AND md.status = 'ready' ORDER BY a.featured DESC, a.sort_order, md.created_at`,
      m.id,
      m.id,
    ),
    all(
      c.env.DB,
      `SELECT a.id attachment_id, a.created_by, md.id, md.mime, md.size, md.category, md.original_filename, md.caption, md.created_at, p.display_name uploader
         FROM attachments a JOIN media md ON md.id = a.media_id LEFT JOIN players p ON p.user_id = a.created_by
        WHERE a.entity_type = 'match' AND a.entity_id = ? AND a.role = 'attachment' AND md.status = 'ready' ORDER BY md.created_at`,
      m.id,
    ),
    all(c.env.DB, 'SELECT n.id, n.kind, n.body, n.created_at, n.updated_at, n.author_id, p.display_name author, p.avatar_media_id avatar FROM notes n LEFT JOIN players p ON p.user_id = n.author_id WHERE n.entity_type = ? AND n.entity_id = ? AND n.deleted_at IS NULL ORDER BY n.created_at', 'match', m.id),
    all(c.env.DB, 'SELECT entity_type, entity_id, emoji, COUNT(*) n, MAX(user_id = ?) mine FROM reactions WHERE (entity_type = ? AND entity_id = ?) OR (entity_type = ? AND entity_id IN (SELECT id FROM notes WHERE entity_id = ?)) GROUP BY entity_type, entity_id, emoji', u?.id ?? '', 'match', m.id, 'note', m.id),
    hasRole(u, 'moderator') ? all(c.env.DB, 'SELECT h.previous, h.next, h.created_at, p.display_name who FROM result_history h LEFT JOIN players p ON p.user_id = h.changed_by WHERE h.match_id = ? ORDER BY h.created_at DESC LIMIT 20', m.id) : Promise.resolve([]),
    all(c.env.DB, 'SELECT * FROM match_games WHERE match_id = ? ORDER BY game_number', m.id),
  ]);
  const discord = parseJson<{ guildUrl?: string; rooms?: { name: string; url?: string }[] }>(t.discord, {});
  const roomUrl = discord.rooms?.find((r) => r.name === m.room)?.url ?? null;
  // Head-to-head history between these two players across all tournaments.
  let h2h: unknown[] = [];
  if (pa && pb) {
    h2h = await all(
      c.env.DB,
      `SELECT m.id, m.completed_at, m.outcome, m.winner, t.name tournament, m.round_label, pw.player_id winner_player
         FROM matches m JOIN participants x ON x.id = m.participant_a JOIN participants y ON y.id = m.participant_b JOIN tournaments t ON t.id = m.tournament_id
         LEFT JOIN participants pw ON pw.id = m.winner
        WHERE m.status = 'completed' AND m.id != ? AND t.is_sandbox = 0 AND ((x.player_id = ? AND y.player_id = ?) OR (x.player_id = ? AND y.player_id = ?)) ORDER BY m.completed_at DESC LIMIT 10`,
      m.id,
      pa.player_id,
      pb.player_id,
      pb.player_id,
      pa.player_id,
    );
  }
  return c.json({
    match: m,
    tournament: { id: t.id, slug: t.slug, name: t.name, status: t.status, gameVersion: t.game_version, heroMediaId: t.hero_media_id, config: parseJson(t.config, {}) },
    stage: stage ? { name: stage.name, type: stage.type, config: parseJson(stage.config, {}) } : null,
    game: game ? { ...game, terminology: { faction: 'Faction', hero: 'Hero', map: 'Map', ...parseJson(game.terminology, {}) }, features: parseJson(game.features, {}) } : null,
    a: pa ? { ...pa, user_id: undefined } : null,
    b: pb ? { ...pb, user_id: undefined } : null,
    heroes,
    maps,
    gallery: gallery.map((g) => ({ ...(g as object), variants: parseJson((g as { variants: string }).variants, {}) })),
    attachments,
    notes,
    reactions,
    history,
    games,
    h2h,
    roomUrl,
    discordUrl: discord.guildUrl ?? null,
    canEdit: u ? await canActOnMatch(c.env.DB, u, m) : false,
    canModerate: hasRole(u, 'moderator'),
    serverTime: nowIso(),
  });
});

matches.post('/:id/result', async (c) => {
  const u = requireUser(c);
  await rateLimit(c, 'result', 30, 600, u.id);
  const b = await body(c, resultSchema);
  const r = await reportResult(c.env.DB, u, c.req.param('id'), b);
  return c.json(r);
});

matches.post('/:id/schedule', async (c) => {
  const u = requireUser(c);
  const b = await body(c, z.object({ at: z.string().datetime().nullable(), confirmed: z.boolean().default(true), override: z.boolean().optional(), room: z.string().max(40).nullish() }));
  const { m } = await loadMatch(c, c.req.param('id'));
  await scheduleMatch(c.env.DB, u, m.id, b.at, { confirmed: b.confirmed, override: b.override, room: b.room });
  return c.json({ ok: true });
});

/** Shared timer: server-stored start time. Purely organisational — never decides outcomes. */
matches.post('/:id/start', async (c) => {
  const u = requireUser(c);
  const { m, t } = await loadMatch(c, c.req.param('id'));
  if (!(await canActOnMatch(c.env.DB, u, m))) throw new HttpError(403, 'forbidden', 'Only the players or a moderator can start this match');
  if (!m.participant_a || !m.participant_b) throw new HttpError(409, 'not_ready', 'Opponent not yet known');
  if (['completed', 'cancelled', 'bye'].includes(m.status)) throw new HttpError(409, 'done', 'This match is finished');
  const b = await body(c, z.object({ startedAt: z.string().datetime().optional() }));
  if (b.startedAt && !hasRole(u, 'moderator')) throw new HttpError(403, 'forbidden', 'Only moderators can correct start times');
  const at = b.startedAt ?? nowIso();
  await run(c.env.DB, "UPDATE matches SET status = 'in_progress', started_at = ?, version = version + 1, updated_at = ? WHERE id = ?", at, nowIso(), m.id);
  const ids = await all<{ player_id: string }>(c.env.DB, 'SELECT player_id FROM participants WHERE id IN (?,?)', m.participant_a, m.participant_b);
  await c.env.DB.batch(ids.map((p) => c.env.DB.prepare("INSERT INTO player_status (tournament_id, player_id, state, match_id, updated_at) VALUES (?,?,'playing',?,?) ON CONFLICT(tournament_id, player_id) DO UPDATE SET state = 'playing', match_id = excluded.match_id, updated_at = excluded.updated_at").bind(t.id, p.player_id, m.id, nowIso())));
  await cancelMatchDeliveries(c.env.DB, m.id, 'match started');
  if (!b.startedAt) await emitEvent(c.env.DB, { communityId: t.community_id, tournamentId: t.id, type: 'match_started', entityId: m.id, sandbox: !!t.is_sandbox });
  await audit(c.env.DB, t.community_id, u.id, b.startedAt ? 'match.start_corrected' : 'match.start', 'match', m.id, { startedAt: m.started_at }, { startedAt: at });
  return c.json({ ok: true, startedAt: at });
});

matches.post('/:id/ready', async (c) => {
  const u = requireUser(c);
  const { m, t } = await loadMatch(c, c.req.param('id'));
  if (!u.playerId || !(await canActOnMatch(c.env.DB, u, m))) throw new HttpError(403, 'forbidden', 'Only the players can mark readiness');
  const b = await body(c, z.object({ ready: z.boolean() }));
  if (b.ready) {
    await run(c.env.DB, "INSERT INTO player_status (tournament_id, player_id, state, match_id, updated_at) VALUES (?,?,'ready',?,?) ON CONFLICT(tournament_id, player_id) DO UPDATE SET state = 'ready', match_id = excluded.match_id, updated_at = excluded.updated_at", t.id, u.playerId, m.id, nowIso());
    await emitEvent(c.env.DB, { communityId: t.community_id, tournamentId: t.id, type: 'opponent_ready', entityId: m.id, payload: { playerId: u.playerId }, sandbox: !!t.is_sandbox });
  } else await run(c.env.DB, 'DELETE FROM player_status WHERE tournament_id = ? AND player_id = ?', t.id, u.playerId);
  return c.json({ ok: true });
});

matches.put('/:id/meta', async (c) => {
  const u = requireUser(c);
  const { m, t } = await loadMatch(c, c.req.param('id'));
  if (!(await canActOnMatch(c.env.DB, u, m))) throw new HttpError(403, 'forbidden', 'Not your match');
  const b = await body(c, z.object({ title: z.string().max(100).nullish(), coverMediaId: z.string().max(40).nullish(), room: z.string().max(40).nullish(), mapId: z.string().max(40).nullish(), heroA: z.string().max(40).nullish(), heroB: z.string().max(40).nullish(), durationMinutes: z.number().int().min(0).max(1440).nullish() }));
  const cfg = parseJson<{ heroLock?: boolean }>(t.config, {});
  if (cfg.heroLock && (b.heroA !== undefined || b.heroB !== undefined) && !hasRole(u, 'moderator')) throw new HttpError(409, 'locked', 'Heroes are locked in this tournament');
  const sets: [string, unknown][] = (
    [
      ['title', b.title],
      ['cover_media_id', b.coverMediaId],
      ['room', b.room],
      ['map_id', b.mapId],
      ['hero_a', b.heroA],
      ['hero_b', b.heroB],
      ['duration_minutes', b.durationMinutes],
    ] as [string, unknown][]
  ).filter(([, v]) => v !== undefined);
  if (sets.length) await run(c.env.DB, `UPDATE matches SET ${sets.map(([k]) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...sets.map(([, v]) => v ?? null), nowIso(), m.id);
  return c.json({ ok: true });
});

matches.post('/:id/reset', async (c) => {
  const u = requireRole(c, 'admin');
  const b = await body(c, z.object({ cascade: z.boolean().default(true) }));
  return c.json(await resetMatch(c.env.DB, u, c.req.param('id'), b.cascade));
});

matches.post('/:id/cancel', async (c) => {
  const u = requireRole(c, 'moderator');
  const { m, t } = await loadMatch(c, c.req.param('id'));
  if (m.status === 'completed') throw new HttpError(409, 'completed', 'Reset the result before cancelling');
  await run(c.env.DB, "UPDATE matches SET status = 'cancelled', version = version + 1, updated_at = ? WHERE id = ?", nowIso(), m.id);
  await cancelMatchDeliveries(c.env.DB, m.id, 'cancelled');
  await emitEvent(c.env.DB, { communityId: t.community_id, tournamentId: t.id, type: 'match_cancelled', entityId: m.id, sandbox: !!t.is_sandbox });
  await audit(c.env.DB, t.community_id, u.id, 'match.cancel', 'match', m.id, publicMatchResult(m));
  return c.json({ ok: true });
});

matches.post('/:id/restore', async (c) => {
  const u = requireRole(c, 'moderator');
  const { m, t } = await loadMatch(c, c.req.param('id'));
  if (m.status !== 'cancelled') throw new HttpError(409, 'not_cancelled', 'Match is not cancelled');
  await run(c.env.DB, "UPDATE matches SET status = CASE WHEN outcome IS NOT NULL THEN 'completed' WHEN scheduled_at IS NULL THEN 'pending' ELSE 'scheduled' END, version = version + 1 WHERE id = ?", m.id);
  await audit(c.env.DB, t.community_id, u.id, 'match.restore', 'match', m.id);
  return c.json({ ok: true });
});

/** Admin creates a manual fixture (e.g. a tiebreak match or a custom pairing). */
matches.post('/', async (c) => {
  const u = requireRole(c, 'admin');
  const b = await body(c, z.object({ tournamentId: z.string().max(40), stageId: z.string().max(40), a: z.string().max(40), b: z.string().max(40), roundLabel: z.string().max(60).optional(), bestOf: z.number().int().min(1).max(9).default(1) }));
  if (b.a === b.b) throw new HttpError(400, 'validation', 'A player cannot play themselves');
  const ok = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) n FROM participants WHERE tournament_id = ? AND id IN (?, ?) AND status = 'active'", b.tournamentId, b.a, b.b);
  const st = await first(c.env.DB, "SELECT 1 FROM stages s JOIN tournaments t ON t.id = s.tournament_id WHERE s.id = ? AND t.id = ? AND t.community_id = ?", b.stageId, b.tournamentId, u.communityId);
  if (ok?.n !== 2 || !st) throw new HttpError(400, 'validation', 'Unknown participants or stage');
  const id = newId('m_');
  const maxRound = await first<{ r: number }>(c.env.DB, 'SELECT COALESCE(MAX(round),0) r FROM matches WHERE stage_id = ?', b.stageId);
  await run(c.env.DB, "INSERT INTO matches (id,tournament_id,stage_id,round,round_label,sequence,participant_a,participant_b,best_of,status) VALUES (?,?,?,?,?,1,?,?,?,'pending')", id, b.tournamentId, b.stageId, (maxRound?.r ?? 0) + 1, b.roundLabel ?? 'Extra match', b.a, b.b, b.bestOf);
  await audit(c.env.DB, u.communityId, u.id, 'match.create', 'match', id, undefined, b);
  return c.json({ id });
});

matches.get('/:id/ics', async (c) => {
  const { m, t } = await loadMatch(c, c.req.param('id'));
  await requireView(c, { tournamentVisibility: t.visibility });
  if (!m.scheduled_at) throw new HttpError(404, 'not_scheduled', 'This match has no time yet');
  const parts = await getParticipants(c.env.DB, t.id);
  const n = (id: string | null) => parts.find((p) => p.id === id)?.display_name ?? 'TBD';
  return new Response(icsWrap([icsEvent({ uid: m.id, sequence: m.calendar_sequence, start: m.scheduled_at, minutes: 45, title: `${n(m.participant_a)} vs ${n(m.participant_b)} — ${t.name}`, url: `${c.env.APP_URL}/matches/${m.id}`, location: m.room ?? '' })]), {
    headers: { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': `attachment; filename="match-${m.id}.ics"` },
  });
});

// ---- Notes, comments and reactions ----
const noteInput = z.object({ body: z.string().trim().min(1).max(8000), kind: z.enum(['note', 'comment']).default('note') });

matches.post('/:id/notes', async (c) => {
  const u = requireUser(c);
  await rateLimit(c, 'note', 30, 600, u.id);
  const { m, t } = await loadMatch(c, c.req.param('id'));
  const b = await body(c, noteInput);
  // Notes are for participants/moderators; anyone signed in may comment.
  if (b.kind === 'note' && !(await canActOnMatch(c.env.DB, u, m))) throw new HttpError(403, 'forbidden', 'Only the players can add battle notes — try a comment instead');
  const id = newId('n_');
  await run(c.env.DB, 'INSERT INTO notes (id, entity_type, entity_id, author_id, kind, body) VALUES (?,?,?,?,?,?)', id, 'match', m.id, u.id, b.kind, b.body);
  await activity(c.env.DB, { communityId: t.community_id, tournamentId: t.id, kind: b.kind === 'note' ? 'match_note' : 'comment', actorId: u.id, entityType: 'match', entityId: m.id, groupKey: `${b.kind}:${m.id}:${u.id}:${new Date().toISOString().slice(0, 13)}` });
  return c.json({ id });
});

export const notesRoutes = new Hono<AppEnv>();

notesRoutes.put('/notes/:id', async (c) => {
  const u = requireUser(c);
  const n = await first<{ author_id: string }>(c.env.DB, 'SELECT author_id FROM notes WHERE id = ? AND deleted_at IS NULL', c.req.param('id'));
  if (!n) throw new HttpError(404, 'not_found', 'Note not found');
  if (n.author_id !== u.id && !hasRole(u, 'moderator')) throw new HttpError(403, 'forbidden', 'You can only edit your own notes');
  const b = await body(c, noteInput.pick({ body: true }));
  await run(c.env.DB, 'UPDATE notes SET body = ?, updated_at = ? WHERE id = ?', b.body, nowIso(), c.req.param('id'));
  return c.json({ ok: true });
});

notesRoutes.delete('/notes/:id', async (c) => {
  const u = requireUser(c);
  const n = await first<{ author_id: string }>(c.env.DB, 'SELECT author_id FROM notes WHERE id = ? AND deleted_at IS NULL', c.req.param('id'));
  if (!n) throw new HttpError(404, 'not_found', 'Note not found');
  if (n.author_id !== u.id && !hasRole(u, 'moderator')) throw new HttpError(403, 'forbidden', 'You can only remove your own notes');
  await run(c.env.DB, 'UPDATE notes SET deleted_at = ? WHERE id = ?', nowIso(), c.req.param('id'));
  if (n.author_id !== u.id) await audit(c.env.DB, u.communityId, u.id, 'note.moderate', 'note', c.req.param('id'));
  return c.json({ ok: true });
});

const EMOJI = ['🔥', '⚔️', '💀', '👑', '😂', '👏', '😮'];
notesRoutes.post('/reactions', async (c) => {
  const u = requireUser(c);
  await rateLimit(c, 'react', 60, 300, u.id);
  const b = await body(c, z.object({ entityType: z.enum(['match', 'note', 'media', 'post', 'activity']), entityId: z.string().max(40), emoji: z.string().refine((e) => EMOJI.includes(e), 'Unsupported reaction') }));
  const del = await c.env.DB.prepare('DELETE FROM reactions WHERE entity_type = ? AND entity_id = ? AND user_id = ? AND emoji = ?').bind(b.entityType, b.entityId, u.id, b.emoji).run();
  if (!del.meta.changes) await run(c.env.DB, 'INSERT INTO reactions (entity_type, entity_id, user_id, emoji) VALUES (?,?,?,?)', b.entityType, b.entityId, u.id, b.emoji);
  return c.json({ ok: true, active: !del.meta.changes });
});

/**
 * Post the picture card for a just-finished match to the results channel. The player who
 * reported (either side, or a team member) or staff may post it once, within 30 minutes.
 * The plain-text Discord result post waits briefly for this and is skipped if it arrives.
 */
matches.post('/:id/result-card', async (c) => {
  const u = requireUser(c);
  const { m, t } = await loadMatch(c, c.req.param('id'));
  if (!(await canActOnMatch(c.env.DB, u, m))) throw new HttpError(403, 'forbidden', 'Only the players in this match can post its result');
  await rateLimit(c, 'result-card', 10, 600, u.id);
  if (m.status !== 'completed' || !m.completed_at) throw new HttpError(409, 'not_completed', 'This match has no result yet');
  const staff = hasRole(u, 'moderator');
  if (!staff && Date.now() - Date.parse(m.completed_at) > 30 * 60_000) throw new HttpError(409, 'too_late', 'Result cards can be posted for 30 minutes after the result');
  const done = await first(c.env.DB, "SELECT 1 FROM audit_log WHERE action = 'discord.result_card' AND entity_id = ?", m.id);
  if (done && !staff) throw new HttpError(409, 'already_posted', 'The result card for this match has already been posted');
  if (t.is_sandbox) throw new HttpError(409, 'sandbox', 'Sandboxes never post to Discord');
  const cfg = parseJson<Record<string, string>>(t.discord, {});
  const url = cfg.resultsWebhook || cfg.announceWebhook;
  const { isDiscordWebhook } = await import('../services/notify');
  if (!url || !isDiscordWebhook(url)) throw new HttpError(400, 'not_configured', 'This tournament has no Discord channel set up');
  const form = await c.req.formData().catch(() => null);
  const { readCardImage, postCardToDiscord } = await import('./notifications');
  const buf = await readCardImage(form?.get('image'));
  const board = form?.get('board') ? await readCardImage(form.get('board')) : null;
  const parts = await getParticipants(c.env.DB, t.id);
  const nameOf = (id: string | null) => parts.find((p) => p.id === id)?.display_name ?? '?';
  const title = `${m.round_label ?? 'Result'}: ${nameOf(m.participant_a)} vs ${nameOf(m.participant_b)}`;
  const tUrl = `${c.env.APP_URL}/t/${encodeURIComponent(t.slug)}`;
  await postCardToDiscord(url, buf, title, `${c.env.APP_URL}/matches/${m.id}`, '', board ? [{ buf: board, title: `${t.name}: updated standings`, link: `${tUrl}/standings` }] : []);
  await audit(c.env.DB, t.community_id, u.id, 'discord.result_card', 'match', m.id, undefined, { tournamentId: t.id });
  return c.json({ ok: true });
});
