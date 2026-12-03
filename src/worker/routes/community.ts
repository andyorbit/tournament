import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { HttpError, all, body, first, hasRole, newId, nowIso, parseJson, requireRole, requireUser, run } from '../lib/util';
import { requireView } from '../lib/access';
import { rateLimit } from '../lib/rate';
import { activity } from '../lib/audit';

export const community = new Hono<AppEnv>();

community.get('/activity', async (c) => {
  await requireView(c);
  const kind = c.req.query('kind') ?? '';
  const tid = c.req.query('tournament') ?? '';
  const before = c.req.query('before') ?? '9999';
  const anon = !c.get('user');
  const rows = await all<Record<string, unknown> & { entity_type: string | null; entity_id: string | null; kind: string; tournament_id: string | null; data: string }>(
    c.env.DB,
    `SELECT a.*, p.display_name actor_name, p.avatar_media_id actor_avatar, t.name tournament_name, t.slug tournament_slug
       FROM activity a LEFT JOIN players p ON p.user_id = a.actor_id LEFT JOIN tournaments t ON t.id = a.tournament_id
      WHERE a.community_id = ? AND a.updated_at < ? AND (? = '' OR a.kind = ?) AND (? = '' OR a.tournament_id = ?)
        AND (t.id IS NULL OR (t.is_sandbox = 0 AND t.deleted_at IS NULL AND (? = 0 OR t.visibility = 'public')))
      ORDER BY a.updated_at DESC LIMIT 30`,
    c.get('communityId'),
    before,
    kind,
    kind,
    tid,
    tid,
    anon ? 1 : 0,
  );
  // Attach small context: match players and preview images.
  const out = [];
  for (const r of rows) {
    let match = null;
    let previews: unknown[] = [];
    let post = null;
    let champion = null;
    if (r.entity_type === 'match' && r.entity_id) {
      match = await first(
        c.env.DB,
        `SELECT m.id, m.round_label, m.outcome, m.winner, m.participant_a, m.participant_b, m.score_a, m.score_b, m.games_a, m.games_b, p1.display_name a_name, p2.display_name b_name, p1.avatar_media_id a_avatar, p2.avatar_media_id b_avatar
           FROM matches m LEFT JOIN participants x ON x.id = m.participant_a LEFT JOIN participants y ON y.id = m.participant_b LEFT JOIN players p1 ON p1.id = x.player_id LEFT JOIN players p2 ON p2.id = y.player_id WHERE m.id = ?`,
        r.entity_id,
      );
      if (['screenshots', 'match_completed'].includes(r.kind))
        previews = (await all(c.env.DB, "SELECT md.id, md.width, md.height, md.alt_text, md.variants FROM attachments a JOIN media md ON md.id = a.media_id WHERE a.entity_type = 'match' AND a.entity_id = ? AND a.role = 'gallery' AND md.status = 'ready' AND md.category = 'image' ORDER BY a.featured DESC, md.created_at DESC LIMIT 4", r.entity_id)).map((p) => ({ ...(p as object), variants: parseJson((p as { variants: string }).variants, {}) }));
    }
    if (r.entity_type === 'post' && r.entity_id) {
      post = await first(c.env.DB, 'SELECT id, body, kind, featured, created_at, author_id FROM posts WHERE id = ? AND deleted_at IS NULL', r.entity_id);
      if (!post) continue;
      previews = (await all(c.env.DB, "SELECT md.id, md.width, md.height, md.alt_text, md.variants FROM attachments a JOIN media md ON md.id = a.media_id WHERE a.entity_type = 'post' AND a.entity_id = ? AND md.status = 'ready' AND md.category = 'image' ORDER BY a.sort_order LIMIT 6", r.entity_id)).map((p) => ({ ...(p as object), variants: parseJson((p as { variants: string }).variants, {}) }));
    }
    if (r.kind === 'champion_crowned' && r.entity_id) champion = await first(c.env.DB, 'SELECT p.id, p.display_name, p.avatar_media_id FROM participants pa JOIN players p ON p.id = pa.player_id WHERE pa.id = ?', r.entity_id);
    const reactions = await all(c.env.DB, "SELECT emoji, COUNT(*) n, MAX(user_id = ?) mine FROM reactions WHERE entity_type = 'activity' AND entity_id = ? GROUP BY emoji", c.get('user')?.id ?? '', r.id);
    out.push({ ...r, data: parseJson(r.data, {}), match, previews, post, champion, reactions });
  }
  return c.json({ activity: out });
});

community.post('/posts', async (c) => {
  const u = requireUser(c);
  if (u.role === 'spectator') throw new HttpError(403, 'forbidden', 'Spectators cannot post');
  await rateLimit(c, 'post', 10, 600, u.id);
  const b = await body(c, z.object({ body: z.string().trim().min(1).max(4000), tournamentId: z.string().max(40).nullish(), kind: z.enum(['post', 'announcement', 'showcase']).default('post') }));
  if (b.kind === 'announcement' && !hasRole(u, 'moderator')) throw new HttpError(403, 'forbidden', 'Only moderators can post announcements');
  const id = newId('po_');
  await run(c.env.DB, 'INSERT INTO posts (id, community_id, author_id, tournament_id, body, kind) VALUES (?,?,?,?,?,?)', id, u.communityId, u.id, b.tournamentId ?? null, b.body, b.kind);
  await activity(c.env.DB, { communityId: u.communityId, tournamentId: b.tournamentId ?? null, kind: b.kind === 'announcement' ? 'announcement' : 'post', actorId: u.id, entityType: 'post', entityId: id });
  return c.json({ id });
});

community.delete('/posts/:id', async (c) => {
  const u = requireUser(c);
  const p = await first<{ author_id: string }>(c.env.DB, 'SELECT author_id FROM posts WHERE id = ?', c.req.param('id'));
  if (!p) throw new HttpError(404, 'not_found', 'Not found');
  if (p.author_id !== u.id && !hasRole(u, 'moderator')) throw new HttpError(403, 'forbidden', 'Not your post');
  await run(c.env.DB, 'UPDATE posts SET deleted_at = ? WHERE id = ?', nowIso(), c.req.param('id'));
  await run(c.env.DB, "DELETE FROM activity WHERE entity_type = 'post' AND entity_id = ?", c.req.param('id'));
  return c.json({ ok: true });
});

community.post('/activity/:id/feature', async (c) => {
  requireRole(c, 'moderator');
  const b = await body(c, z.object({ featured: z.boolean() }));
  const a = await first<{ data: string }>(c.env.DB, 'SELECT data FROM activity WHERE id = ?', c.req.param('id'));
  if (!a) throw new HttpError(404, 'not_found', 'Not found');
  await run(c.env.DB, 'UPDATE activity SET data = ? WHERE id = ?', JSON.stringify({ ...parseJson(a.data, {}), featured: b.featured }), c.req.param('id'));
  return c.json({ ok: true });
});

community.get('/hall-of-fame', async (c) => {
  await requireView(c);
  const anon = !c.get('user');
  const champs = await all<Record<string, unknown> & { id: string; final_id: string | null }>(
    c.env.DB,
    `SELECT t.id, t.slug, t.name, t.starts_at, t.ends_at, t.hero_media_id, g.name game_name, p.id player_id, p.display_name champion, p.avatar_media_id champion_avatar, f.name faction, f.icon_preset faction_preset, f.colour faction_colour,
            fm.id final_id, fm.cover_media_id final_cover, fm.score_a, fm.score_b, fm.games_a, fm.games_b, ru.display_name runner_up, ru.avatar_media_id runner_up_avatar
       FROM tournaments t JOIN games g ON g.id = t.game_id JOIN participants pa ON pa.id = t.champion_participant_id JOIN players p ON p.id = pa.player_id LEFT JOIN factions f ON f.id = pa.faction_id
       LEFT JOIN matches fm ON fm.tournament_id = t.id AND fm.bracket_key = 'F'
       LEFT JOIN participants rp ON rp.id = CASE WHEN fm.participant_a = t.champion_participant_id THEN fm.participant_b ELSE fm.participant_a END LEFT JOIN players ru ON ru.id = rp.player_id
      WHERE t.community_id = ? AND t.is_sandbox = 0 AND t.deleted_at IS NULL AND (? = 0 OR t.visibility = 'public') ORDER BY COALESCE(t.ends_at, t.updated_at) DESC`,
    c.get('communityId'),
    anon ? 1 : 0,
  );
  const out = [];
  for (const ch of champs) {
    const cover = ch.final_id ? await first<{ media_id: string }>(c.env.DB, "SELECT a.media_id FROM attachments a JOIN media m ON m.id = a.media_id WHERE a.entity_type = 'match' AND a.entity_id = ? AND m.status = 'ready' AND m.category = 'image' ORDER BY a.featured DESC LIMIT 1", ch.final_id) : null;
    out.push({ ...ch, cover: (ch.final_cover as string | null) ?? cover?.media_id ?? null });
  }
  const titles = await all(c.env.DB, "SELECT p.id, p.display_name, p.avatar_media_id, COUNT(*) titles FROM tournaments t JOIN participants pa ON pa.id = t.champion_participant_id JOIN players p ON p.id = pa.player_id WHERE t.is_sandbox = 0 AND t.community_id = ? GROUP BY p.id ORDER BY titles DESC", c.get('communityId'));
  return c.json({ champions: out, titles });
});

community.get('/archive', async (c) => {
  await requireView(c);
  const anon = !c.get('user');
  const before = c.req.query('before') ?? '9999';
  const tid = c.req.query('tournament') ?? '';
  const rows = await all<Record<string, unknown> & { id: string; cover_media_id: string | null }>(
    c.env.DB,
    `SELECT m.id, m.title, m.round_label, m.completed_at, m.outcome, m.winner, m.participant_a, m.participant_b, m.score_a, m.score_b, m.games_a, m.games_b, m.cover_media_id,
            t.name tournament_name, t.slug tournament_slug, p1.display_name a_name, p2.display_name b_name, p1.avatar_media_id a_avatar, p2.avatar_media_id b_avatar,
            f1.icon_preset a_preset, f2.icon_preset b_preset, f1.colour a_colour, f2.colour b_colour,
            (SELECT a.media_id FROM attachments a JOIN media md ON md.id = a.media_id WHERE a.entity_type = 'match' AND a.entity_id = m.id AND md.status = 'ready' AND md.category = 'image' ORDER BY a.featured DESC, a.sort_order LIMIT 1) first_shot,
            (SELECT COUNT(*) FROM attachments a WHERE a.entity_type = 'match' AND a.entity_id = m.id AND a.role = 'gallery') shots
       FROM matches m JOIN tournaments t ON t.id = m.tournament_id
       JOIN participants x ON x.id = m.participant_a JOIN participants y ON y.id = m.participant_b JOIN players p1 ON p1.id = x.player_id JOIN players p2 ON p2.id = y.player_id
       LEFT JOIN factions f1 ON f1.id = x.faction_id LEFT JOIN factions f2 ON f2.id = y.faction_id
      WHERE t.community_id = ? AND m.status = 'completed' AND t.is_sandbox = 0 AND t.deleted_at IS NULL AND m.completed_at < ? AND (? = '' OR t.id = ?) AND (? = 0 OR t.visibility = 'public')
      ORDER BY m.completed_at DESC LIMIT 36`,
    c.get('communityId'),
    before,
    tid,
    tid,
    anon ? 1 : 0,
  );
  return c.json({ matches: rows.map((r) => ({ ...r, cover: r.cover_media_id ?? r.first_shot })) });
});
