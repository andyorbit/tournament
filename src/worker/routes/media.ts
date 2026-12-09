import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AppEnv, SessionUser } from '../env';
import { HttpError, all, body, first, hasRole, newId, nowIso, parseJson, requireRole, requireUser, run } from '../lib/util';
import { rateLimit } from '../lib/rate';
import { audit, activity } from '../lib/audit';
import { canActOnMatch, type MatchRow } from '../services/tournament';
import { emitEvent } from '../services/notify';

export const media = new Hono<AppEnv>();
export const mediaServe = new Hono<AppEnv>();

const IMAGE = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const VIDEO = ['video/mp4', 'video/webm'];
const BLOCKED_EXT = /\.(exe|bat|cmd|com|sh|ps1|psm1|js|mjs|vbs|jar|msi|dll|scr|apk|app|html?|xhtml|svg|svgz|php|py|pl|rb|lnk|hta|cpl|reg)$/i;
const DOC_EXT: Record<string, string> = { pdf: 'document', txt: 'document', md: 'document', csv: 'document', json: 'config', xml: 'config', ini: 'config', zip: 'config', rec: 'replay', replay: 'replay', rpl: 'replay', sga: 'replay' };

interface Limits {
  imageMaxBytes: number;
  attachmentMaxBytes: number;
  videoMaxBytes: number;
  videoEnabled: boolean;
  playerQuotaBytes: number;
  storageWarnBytes: number;
}

async function limits(db: D1Database): Promise<Limits> {
  const r = await first<{ value: string }>(db, "SELECT value FROM site_config WHERE key = 'limits'");
  return { imageMaxBytes: 25e6, attachmentMaxBytes: 50e6, videoMaxBytes: 95e6, videoEnabled: false, playerQuotaBytes: 2e9, storageWarnBytes: 8e9, ...parseJson(r?.value, {}) };
}

/** Magic-byte sniffing — the declared MIME type must match the file's real content. */
export function sniff(bytes: Uint8Array): string | null {
  const s = (o: number, sig: number[]) => sig.every((b, i) => bytes[o + i] === b);
  if (s(0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (s(0, [0x89, 0x50, 0x4e, 0x47])) return 'image/png';
  if (s(0, [0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  if (s(0, [0x52, 0x49, 0x46, 0x46]) && s(8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp';
  if (s(4, [0x66, 0x74, 0x79, 0x70])) return 'video/mp4';
  if (s(0, [0x1a, 0x45, 0xdf, 0xa3])) return 'video/webm';
  if (s(0, [0x25, 0x50, 0x44, 0x46])) return 'application/pdf';
  if (s(0, [0x4d, 0x5a])) return 'application/x-msdownload';
  if (s(0, [0x7f, 0x45, 0x4c, 0x46])) return 'application/x-elf';
  return null;
}

export function classify(filename: string, mime: string, lim: Limits): { category: string; max: number; mime: string } {
  if (BLOCKED_EXT.test(filename)) throw new HttpError(400, 'blocked_type', 'That file type is not allowed');
  if (IMAGE.includes(mime)) return { category: 'image', max: lim.imageMaxBytes, mime };
  if (VIDEO.includes(mime)) {
    if (!lim.videoEnabled) throw new HttpError(400, 'video_disabled', 'Video uploads are turned off. Share a YouTube link instead, or ask an admin to enable video storage.');
    return { category: 'video', max: lim.videoMaxBytes, mime };
  }
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  const cat = DOC_EXT[ext];
  if (!cat) throw new HttpError(400, 'unsupported_type', `.${ext} files are not on the allowed list`);
  // Non-media files are always stored and served as opaque downloads.
  return { category: cat, max: lim.attachmentMaxBytes, mime: ext === 'pdf' ? 'application/pdf' : 'application/octet-stream' };
}

const ENTITY = z.enum(['match', 'match_game', 'tournament', 'player', 'faction', 'hero', 'map', 'game', 'post', 'library', 'site']);
const ROLE = z.enum(['gallery', 'attachment', 'avatar', 'banner', 'showcase', 'library']);

async function assertCanAttach(c: Context<AppEnv>, u: SessionUser, entityType: string, entityId: string) {
  const db = c.env.DB;
  switch (entityType) {
    case 'match': {
      const m = await first<MatchRow>(db, 'SELECT m.* FROM matches m JOIN tournaments t ON t.id = m.tournament_id WHERE m.id = ? AND t.community_id = ?', entityId, u.communityId);
      if (!m || !(await canActOnMatch(db, u, m))) throw new HttpError(403, 'forbidden', 'Only the players or moderators can add media to this match');
      return m.tournament_id;
    }
    case 'match_game': {
      const m = await first<MatchRow>(db, 'SELECT m.* FROM match_games g JOIN matches m ON m.id = g.match_id WHERE g.id = ?', entityId);
      if (!m || !(await canActOnMatch(db, u, m))) throw new HttpError(403, 'forbidden', 'Not your match');
      return m.tournament_id;
    }
    case 'player':
      if (entityId !== u.playerId) {
        // Moderators and admins can set pictures for other players in their own community.
        if (!hasRole(u, 'moderator')) throw new HttpError(403, 'forbidden', 'You can only change your own profile');
        if (!(await first(db, 'SELECT 1 FROM players WHERE id = ? AND community_id = ?', entityId, u.communityId))) throw new HttpError(404, 'not_found', 'Player not found');
      }
      return null;
    case 'post': {
      const p = await first<{ author_id: string }>(db, 'SELECT author_id FROM posts WHERE id = ?', entityId);
      if (!p || (p.author_id !== u.id && !hasRole(u, 'moderator'))) throw new HttpError(403, 'forbidden', 'Not your post');
      return null;
    }
    default:
      if (!hasRole(u, 'admin')) throw new HttpError(403, 'forbidden', 'Only administrators can manage this artwork');
      return null;
  }
}

media.post('/uploads', async (c) => {
  const u = requireUser(c);
  if (u.role === 'spectator') throw new HttpError(403, 'forbidden', 'Spectators cannot upload');
  await rateLimit(c, 'upload', 200, 3600, u.id);
  const b = await body(
    c,
    z.object({
      filename: z.string().min(1).max(200),
      size: z.number().int().min(1),
      mime: z.string().max(100),
      entityType: ENTITY,
      entityId: z.string().max(40),
      role: ROLE,
      width: z.number().int().min(1).max(20000).optional(),
      height: z.number().int().min(1).max(20000).optional(),
      sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
      replaces: z.string().max(40).optional(),
      caption: z.string().max(500).optional(),
      alt: z.string().max(500).optional(),
    }),
  );
  const lim = await limits(c.env.DB);
  const cls = classify(b.filename, b.mime, lim);
  if (b.size > cls.max) throw new HttpError(413, 'too_large', `Files of this type can be up to ${Math.round(cls.max / 1e6)} MB`);
  if (['avatar', 'banner'].includes(b.role) && cls.category !== 'image') throw new HttpError(400, 'validation', 'Avatars and banners must be images');
  await assertCanAttach(c, u, b.entityType, b.entityId);
  if (b.replaces) requireRole(c, 'admin');
  if (!hasRole(u, 'admin')) {
    const used = await first<{ s: number }>(c.env.DB, "SELECT COALESCE(SUM(size),0) s FROM media WHERE uploaded_by = ? AND status != 'deleted'", u.id);
    if ((used?.s ?? 0) + b.size > lim.playerQuotaBytes) throw new HttpError(413, 'quota', 'You have reached your storage allowance. Remove some old uploads or ask an admin.');
  }
  const dup = b.sha256 ? await first<{ id: string }>(c.env.DB, "SELECT id FROM media WHERE sha256 = ? AND status = 'ready' AND community_id = ?", b.sha256, u.communityId) : null;
  const id = newId('md_');
  const d = new Date();
  const key = `${u.communityId}/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${id}-${crypto.randomUUID()}`;
  await run(
    c.env.DB,
    'INSERT INTO media (id, community_id, storage_key, original_filename, mime, size, width, height, category, sha256, uploaded_by, caption, alt_text, tags, collection) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id,
    u.communityId,
    key,
    b.filename.replace(/[^\w.\- ()]/g, '_').slice(0, 120),
    cls.mime,
    b.size,
    b.width ?? null,
    b.height ?? null,
    cls.category,
    b.sha256 ?? null,
    u.id,
    b.caption ?? null,
    b.alt ?? null,
    JSON.stringify({ entityType: b.entityType, entityId: b.entityId, role: b.role, replaces: b.replaces ?? null }),
    null,
  );
  return c.json({ mediaId: id, uploadUrl: `/api/uploads/${id}`, duplicateOf: dup?.id ?? null, category: cls.category });
});

async function pendingFor(c: Context<AppEnv>, id: string) {
  const u = requireUser(c);
  const m = await first<{ id: string; storage_key: string; size: number; mime: string; status: string; uploaded_by: string; variants: string | null; category: string; tags: string }>(c.env.DB, 'SELECT * FROM media WHERE id = ?', id);
  if (!m || m.uploaded_by !== u.id) throw new HttpError(404, 'not_found', 'Upload not found');
  return { u, m };
}

/** Stream the original straight into R2 — never buffered in Worker memory. */
media.put('/uploads/:id', async (c) => {
  const { m } = await pendingFor(c, c.req.param('id'));
  if (m.status !== 'pending') throw new HttpError(409, 'done', 'Upload already finished');
  const len = Number(c.req.header('content-length'));
  if (!len || len !== m.size) throw new HttpError(400, 'size_mismatch', 'File size does not match what was declared');
  if (!c.req.raw.body) throw new HttpError(400, 'empty', 'No file body');
  await c.env.MEDIA.put(m.storage_key, c.req.raw.body, { httpMetadata: { contentType: m.mime }, customMetadata: { mediaId: m.id } });
  const head = await c.env.MEDIA.get(m.storage_key, { range: { offset: 0, length: 16 } });
  const bytes = new Uint8Array(head ? await head.arrayBuffer() : new ArrayBuffer(0));
  const real = sniff(bytes);
  const bad = (['image', 'video'].includes(m.category) && real !== m.mime) || (m.mime === 'application/pdf' && real !== 'application/pdf') || real === 'application/x-msdownload' || real === 'application/x-elf';
  if (bad) {
    await c.env.MEDIA.delete(m.storage_key);
    await run(c.env.DB, "UPDATE media SET status = 'deleted', deleted_at = ? WHERE id = ?", nowIso(), m.id);
    throw new HttpError(400, 'content_mismatch', "The file's contents don't match its type");
  }
  return c.json({ ok: true });
});

/** Client-generated derivatives (thumbnail / medium), validated server-side. */
media.put('/uploads/:id/variant/:name', async (c) => {
  const { m } = await pendingFor(c, c.req.param('id'));
  const name = c.req.param('name');
  if (!['thumb', 'medium'].includes(name)) throw new HttpError(400, 'validation', 'Unknown variant');
  const ct = c.req.header('content-type') ?? '';
  if (!['image/webp', 'image/jpeg'].includes(ct)) throw new HttpError(400, 'validation', 'Variants must be WebP or JPEG');
  const len = Number(c.req.header('content-length'));
  if (!len || len > 4e6) throw new HttpError(413, 'too_large', 'Variant too large');
  const buf = new Uint8Array(await c.req.arrayBuffer());
  if (sniff(buf) !== ct) throw new HttpError(400, 'content_mismatch', 'Variant is not a valid image');
  const key = `${m.storage_key}/${name}`;
  await c.env.MEDIA.put(key, buf, { httpMetadata: { contentType: ct } });
  const w = Number(c.req.header('x-width')) || null;
  const h = Number(c.req.header('x-height')) || null;
  const variants = { ...parseJson<Record<string, unknown>>(m.variants, {}), [name]: { key, size: buf.length, mime: ct, w, h } };
  await run(c.env.DB, 'UPDATE media SET variants = ? WHERE id = ?', JSON.stringify(variants), m.id);
  return c.json({ ok: true });
});

media.post('/uploads/:id/complete', async (c) => {
  const { u, m } = await pendingFor(c, c.req.param('id'));
  if (m.status !== 'pending') throw new HttpError(409, 'done', 'Upload already finished');
  const obj = await c.env.MEDIA.head(m.storage_key);
  if (!obj || obj.size !== m.size) throw new HttpError(400, 'incomplete', 'The file did not finish uploading');
  const meta = parseJson<{ entityType: string; entityId: string; role: string; replaces: string | null }>(m.tags, null as never);
  const tid = await assertCanAttach(c, u, meta.entityType, meta.entityId);
  if (meta.replaces) {
    // Replace an existing library asset in place: every reference updates automatically.
    const old = await first<{ id: string; storage_key: string; variants: string | null }>(c.env.DB, "SELECT id, storage_key, variants FROM media WHERE id = ? AND community_id = ? AND status = 'ready'", meta.replaces, u.communityId);
    if (!old) throw new HttpError(404, 'not_found', 'Asset to replace not found');
    const oldKeys = [old.storage_key, ...Object.values(parseJson<Record<string, { key: string }>>(old.variants, {})).map((v) => v.key)];
    await run(c.env.DB, 'UPDATE media SET storage_key = ?, mime = ?, size = ?, variants = ?, original_filename = (SELECT original_filename FROM media WHERE id = ?), width = (SELECT width FROM media WHERE id = ?), height = (SELECT height FROM media WHERE id = ?) WHERE id = ?', m.storage_key, m.mime, m.size, m.variants, m.id, m.id, m.id, old.id);
    await run(c.env.DB, 'DELETE FROM media WHERE id = ?', m.id);
    await c.env.MEDIA.delete(oldKeys);
    await audit(c.env.DB, u.communityId, u.id, 'media.replace', 'media', old.id);
    return c.json({ id: old.id, replaced: true });
  }
  await run(c.env.DB, "UPDATE media SET status = 'ready', tags = '[]', collection = ? WHERE id = ?", meta.entityType === 'library' ? 'Library' : null, m.id);
  if (meta.role === 'avatar' || meta.role === 'banner') {
    await run(c.env.DB, `UPDATE players SET ${meta.role === 'avatar' ? 'avatar_media_id' : 'banner_media_id'} = ?, updated_at = ? WHERE id = ?`, m.id, nowIso(), meta.entityId);
  } else if (!['library', 'site'].includes(meta.entityType)) {
    const max = await first<{ m: number }>(c.env.DB, 'SELECT COALESCE(MAX(sort_order),0) m FROM attachments WHERE entity_type = ? AND entity_id = ?', meta.entityType, meta.entityId);
    const isFirstShot = meta.role === 'gallery' && meta.entityType === 'match' && !(await first(c.env.DB, "SELECT 1 FROM attachments WHERE entity_type = 'match' AND entity_id = ? AND role = 'gallery'", meta.entityId));
    await run(c.env.DB, 'INSERT INTO attachments (id, media_id, entity_type, entity_id, role, sort_order, featured, created_by) VALUES (?,?,?,?,?,?,?,?)', newId('at_'), m.id, meta.entityType, meta.entityId, meta.role === 'gallery' && m.category !== 'image' ? 'attachment' : meta.role, (max?.m ?? 0) + 1, isFirstShot ? 1 : 0, u.id);
    if (meta.entityType === 'match') {
      const kind = m.category === 'image' ? 'screenshots' : m.category === 'replay' ? 'replay' : m.category === 'video' ? 'recording' : 'attachment';
      // Bulk uploads collapse into one feed entry per player, match and hour.
      await activity(c.env.DB, { communityId: u.communityId, tournamentId: tid, kind, actorId: u.id, entityType: 'match', entityId: meta.entityId, groupKey: `${kind}:${meta.entityId}:${u.id}:${new Date().toISOString().slice(0, 13)}` });
      if (kind === 'replay' || kind === 'recording') await emitEvent(c.env.DB, { communityId: u.communityId, tournamentId: tid, type: kind === 'replay' ? 'replay_added' : 'recording_added', entityId: meta.entityId });
    }
    if (meta.role === 'showcase') await activity(c.env.DB, { communityId: u.communityId, kind: 'showcase', actorId: u.id, entityType: 'player', entityId: meta.entityId, groupKey: `showcase:${meta.entityId}:${new Date().toISOString().slice(0, 10)}` });
  }
  return c.json({ id: m.id });
});

media.delete('/uploads/:id', async (c) => {
  const { m } = await pendingFor(c, c.req.param('id'));
  if (m.status !== 'pending') throw new HttpError(409, 'done', 'Upload already finished');
  const keys = [m.storage_key, ...Object.values(parseJson<Record<string, { key: string }>>(m.variants, {})).map((v) => v.key)];
  await c.env.MEDIA.delete(keys);
  await run(c.env.DB, 'DELETE FROM media WHERE id = ?', m.id);
  return c.json({ ok: true });
});

// ---- Attachments (gallery management) ----
async function attachmentGuard(c: Context<AppEnv>, attId: string) {
  const u = requireUser(c);
  const a = await first<{ id: string; entity_type: string; entity_id: string; created_by: string; media_id: string }>(c.env.DB, 'SELECT * FROM attachments WHERE id = ?', attId);
  if (!a) throw new HttpError(404, 'not_found', 'Not found');
  const own = a.created_by === u.id;
  if (!own && !hasRole(u, 'moderator')) {
    await assertCanAttach(c, u, a.entity_type, a.entity_id); // participants may curate their match gallery
  }
  return { u, a, own };
}

media.post('/attachments/:id/feature', async (c) => {
  const { a } = await attachmentGuard(c, c.req.param('id'));
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE attachments SET featured = 0 WHERE entity_type = ? AND entity_id = ?').bind(a.entity_type, a.entity_id),
    c.env.DB.prepare('UPDATE attachments SET featured = 1 WHERE id = ?').bind(a.id),
    ...(a.entity_type === 'match' ? [c.env.DB.prepare('UPDATE matches SET cover_media_id = ? WHERE id = ?').bind(a.media_id, a.entity_id)] : []),
  ]);
  return c.json({ ok: true });
});

media.put('/attachments/reorder', async (c) => {
  const u = requireUser(c);
  const b = await body(c, z.object({ entityType: ENTITY, entityId: z.string().max(40), order: z.array(z.string().max(40)).max(2000) }));
  await assertCanAttach(c, u, b.entityType, b.entityId);
  await c.env.DB.batch(b.order.map((id, i) => c.env.DB.prepare('UPDATE attachments SET sort_order = ? WHERE id = ? AND entity_type = ? AND entity_id = ?').bind(i, id, b.entityType, b.entityId)));
  return c.json({ ok: true });
});

media.put('/attachments/:id', async (c) => {
  const { a } = await attachmentGuard(c, c.req.param('id'));
  const b = await body(c, z.object({ caption: z.string().max(500).nullish(), alt: z.string().max(500).nullish() }));
  await run(c.env.DB, 'UPDATE media SET caption = COALESCE(?, caption), alt_text = COALESCE(?, alt_text) WHERE id = ?', b.caption ?? null, b.alt ?? null, a.media_id);
  return c.json({ ok: true });
});

media.delete('/attachments/:id', async (c) => {
  const { u, a } = await attachmentGuard(c, c.req.param('id'));
  await run(c.env.DB, 'DELETE FROM attachments WHERE id = ?', a.id);
  const other = await first(c.env.DB, 'SELECT 1 FROM attachments WHERE media_id = ?', a.media_id);
  if (!other) await run(c.env.DB, "UPDATE media SET status = 'deleted', deleted_at = ? WHERE id = ?", nowIso(), a.media_id); // soft delete; purged later
  await run(c.env.DB, 'UPDATE matches SET cover_media_id = NULL WHERE cover_media_id = ?', a.media_id);
  if (a.created_by !== u.id) await audit(c.env.DB, u.communityId, u.id, 'media.remove', 'attachment', a.id);
  return c.json({ ok: true });
});

// ---- Library (admin) ----
async function usageOf(db: D1Database, id: string) {
  const refs: string[] = [];
  const add = async (sql: string, label: string) => {
    const r = await all<{ name: string }>(db, sql, id);
    r.forEach((x) => refs.push(`${label}: ${x.name}`));
  };
  await add("SELECT entity_type || ' ' || entity_id name FROM attachments WHERE media_id = ?", 'Attached to');
  await add('SELECT display_name name FROM players WHERE avatar_media_id = ?1 OR banner_media_id = ?1', 'Player');
  await add('SELECT name FROM games WHERE logo_media_id = ?1 OR banner_media_id = ?1', 'Game');
  await add('SELECT name FROM factions WHERE icon_media_id = ?1 OR banner_media_id = ?1', 'Faction');
  await add('SELECT name FROM heroes WHERE portrait_media_id = ?', 'Hero');
  await add('SELECT name FROM maps WHERE image_media_id = ?', 'Map');
  await add('SELECT name FROM tournaments WHERE hero_media_id = ?', 'Tournament');
  const theme = await first<{ value: string }>(db, "SELECT value FROM site_config WHERE key = 'theme'");
  if (theme?.value.includes(`media:${id}`)) refs.push('Site theme');
  const themed = await all<{ name: string }>(db, "SELECT name FROM tournaments WHERE theme LIKE '%' || ? || '%' UNION SELECT name FROM games WHERE theme LIKE '%' || ? || '%'", `media:${id}`, `media:${id}`);
  themed.forEach((t) => refs.push(`Theme of ${t.name}`));
  return refs;
}

media.get('/media', async (c) => {
  const u = requireUser(c);
  const isAdmin = hasRole(u, 'admin');
  const q = c.req.query('q') ?? '';
  const cat = c.req.query('category') ?? '';
  const collection = c.req.query('collection') ?? '';
  const before = c.req.query('before') ?? '9999';
  const mine = c.req.query('mine') === '1' || !isAdmin;
  const rows = await all(
    c.env.DB,
    `SELECT m.id, m.original_filename, m.mime, m.size, m.width, m.height, m.category, m.caption, m.alt_text, m.tags, m.collection, m.created_at, m.variants, p.display_name uploader,
            (SELECT COUNT(*) FROM attachments a WHERE a.media_id = m.id) refs
       FROM media m LEFT JOIN players p ON p.user_id = m.uploaded_by
      WHERE m.community_id = ? AND m.status = 'ready' AND m.created_at < ? AND (? = '' OR m.category = ?) AND (? = '' OR m.collection = ?)
        AND (? = '' OR m.original_filename LIKE '%' || ? || '%' OR m.caption LIKE '%' || ? || '%' OR m.tags LIKE '%' || ? || '%')
        AND (? = 0 OR m.uploaded_by = ?)
      ORDER BY m.created_at DESC LIMIT 60`,
    u.communityId,
    before,
    cat,
    cat,
    collection,
    collection,
    q,
    q,
    q,
    q,
    mine ? 1 : 0,
    u.id,
  );
  const collections = await all<{ collection: string }>(c.env.DB, "SELECT DISTINCT collection FROM media WHERE community_id = ? AND collection IS NOT NULL AND status = 'ready'", u.communityId);
  return c.json({ media: rows.map((r) => ({ ...(r as object), variants: parseJson((r as { variants: string }).variants, {}), tags: parseJson((r as { tags: string }).tags, []) })), collections: collections.map((x) => x.collection) });
});

media.get('/media/usage', async (c) => {
  const u = requireRole(c, 'admin');
  const byCat = await all(c.env.DB, "SELECT category, COUNT(*) n, SUM(size) bytes FROM media WHERE community_id = ? AND status = 'ready' GROUP BY category", u.communityId);
  const byUser = await all(c.env.DB, "SELECT p.display_name name, COUNT(*) n, SUM(m.size) bytes FROM media m LEFT JOIN players p ON p.user_id = m.uploaded_by WHERE m.community_id = ? AND m.status = 'ready' GROUP BY m.uploaded_by ORDER BY bytes DESC LIMIT 20", u.communityId);
  const deleted = await first<{ n: number; bytes: number }>(c.env.DB, "SELECT COUNT(*) n, COALESCE(SUM(size),0) bytes FROM media WHERE community_id = ? AND status = 'deleted'", u.communityId);
  return c.json({ byCategory: byCat, byUser, deleted, limits: await limits(c.env.DB), note: 'Totals count original files recorded in the database; thumbnails add a little more. This is not a Cloudflare billing cap.' });
});

media.get('/media/:id/usage', async (c) => {
  requireRole(c, 'admin');
  return c.json({ references: await usageOf(c.env.DB, c.req.param('id')) });
});

media.put('/media/:id', async (c) => {
  const u = requireUser(c);
  const m = await first<{ uploaded_by: string }>(c.env.DB, 'SELECT uploaded_by FROM media WHERE id = ? AND community_id = ?', c.req.param('id'), u.communityId);
  if (!m) throw new HttpError(404, 'not_found', 'Not found');
  if (m.uploaded_by !== u.id && !hasRole(u, 'admin')) throw new HttpError(403, 'forbidden', 'Not your file');
  const b = await body(c, z.object({ caption: z.string().max(500).nullish(), alt: z.string().max(500).nullish(), tags: z.array(z.string().max(30)).max(20).optional(), collection: z.string().max(60).nullish() }));
  await run(c.env.DB, 'UPDATE media SET caption = CASE WHEN ? THEN ? ELSE caption END, alt_text = CASE WHEN ? THEN ? ELSE alt_text END, tags = COALESCE(?, tags), collection = CASE WHEN ? THEN ? ELSE collection END WHERE id = ?', b.caption !== undefined ? 1 : 0, b.caption ?? null, b.alt !== undefined ? 1 : 0, b.alt ?? null, b.tags ? JSON.stringify(b.tags) : null, b.collection !== undefined ? 1 : 0, b.collection ?? null, c.req.param('id'));
  return c.json({ ok: true });
});

media.post('/media/bulk', async (c) => {
  const u = requireRole(c, 'admin');
  const b = await body(c, z.object({ ids: z.array(z.string().max(40)).min(1).max(200), collection: z.string().max(60).nullish(), addTags: z.array(z.string().max(30)).max(10).optional() }));
  for (const id of b.ids) {
    const m = await first<{ tags: string }>(c.env.DB, 'SELECT tags FROM media WHERE id = ? AND community_id = ?', id, u.communityId);
    if (!m) continue;
    const tags = [...new Set([...parseJson<string[]>(m.tags, []), ...(b.addTags ?? [])])];
    await run(c.env.DB, 'UPDATE media SET tags = ?, collection = CASE WHEN ? THEN ? ELSE collection END WHERE id = ?', JSON.stringify(tags), b.collection !== undefined ? 1 : 0, b.collection ?? null, id);
  }
  return c.json({ ok: true });
});

media.delete('/media/:id', async (c) => {
  const u = requireUser(c);
  const m = await first<{ uploaded_by: string }>(c.env.DB, "SELECT uploaded_by FROM media WHERE id = ? AND community_id = ? AND status = 'ready'", c.req.param('id'), u.communityId);
  if (!m) throw new HttpError(404, 'not_found', 'Not found');
  if (m.uploaded_by !== u.id && !hasRole(u, 'admin')) throw new HttpError(403, 'forbidden', 'Not your file');
  const refs = await usageOf(c.env.DB, c.req.param('id'));
  if (refs.length && c.req.query('force') !== '1') throw new HttpError(409, 'in_use', 'This file is still used', { references: refs });
  await run(c.env.DB, "UPDATE media SET status = 'deleted', deleted_at = ? WHERE id = ?", nowIso(), c.req.param('id'));
  await run(c.env.DB, 'DELETE FROM attachments WHERE media_id = ?', c.req.param('id'));
  await audit(c.env.DB, u.communityId, u.id, 'media.delete', 'media', c.req.param('id'), { references: refs });
  return c.json({ ok: true, restorableFor: '30 days' });
});

media.post('/media/:id/restore', async (c) => {
  const u = requireRole(c, 'admin');
  await run(c.env.DB, "UPDATE media SET status = 'ready', deleted_at = NULL WHERE id = ? AND community_id = ? AND status = 'deleted'", c.req.param('id'), u.communityId);
  return c.json({ ok: true });
});

media.get('/media/inventory.csv', async (c) => {
  const u = requireRole(c, 'admin');
  const rows = await all<Record<string, unknown>>(c.env.DB, "SELECT id, storage_key, original_filename, mime, size, width, height, category, sha256, created_at, status FROM media WHERE community_id = ? ORDER BY created_at", u.communityId);
  const head = ['id', 'storage_key', 'original_filename', 'mime', 'size', 'width', 'height', 'category', 'sha256', 'created_at', 'status'];
  const csv = [head.join(','), ...rows.map((r) => head.map((h) => `"${String(r[h] ?? '').replace(/"/g, '""')}"`).join(','))].join('\r\n');
  return new Response(csv, { headers: { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="media-inventory.csv"' } });
});

// ---- Delivery ----
async function anonymousAllowed(db: D1Database, mediaId: string, communityId: string): Promise<boolean> {
  const theme = await first<{ value: string }>(db, "SELECT value FROM site_config WHERE key = 'theme'");
  if (theme?.value.includes(`media:${mediaId}`)) return true; // site branding is always public (login page)
  const community = await first<{ access_mode: string }>(db, 'SELECT access_mode FROM communities WHERE id = ?', communityId);
  if (!community || community.access_mode === 'private') return false;
  const refs = await all<{ entity_type: string; entity_id: string }>(db, 'SELECT entity_type, entity_id FROM attachments WHERE media_id = ?', mediaId);
  for (const r of refs) {
    if (r.entity_type === 'match') {
      const t = await first<{ visibility: string }>(db, 'SELECT t.visibility FROM matches m JOIN tournaments t ON t.id = m.tournament_id WHERE m.id = ?', r.entity_id);
      if (t?.visibility !== 'public') return false;
    } else if (r.entity_type === 'player') {
      const p = await first<{ visibility: string }>(db, 'SELECT visibility FROM players WHERE id = ?', r.entity_id);
      if (p?.visibility !== 'public') return false;
    }
  }
  const avatar = await first<{ visibility: string }>(db, 'SELECT visibility FROM players WHERE avatar_media_id = ?1 OR banner_media_id = ?1', mediaId);
  if (avatar && avatar.visibility !== 'public') return false;
  return true;
}

mediaServe.get('/:id/:variant?', async (c) => {
  const id = c.req.param('id');
  const variant = c.req.param('variant') ?? 'original';
  const m = await first<{ id: string; community_id: string; storage_key: string; mime: string; variants: string | null; status: string; original_filename: string | null; category: string }>(c.env.DB, 'SELECT * FROM media WHERE id = ?', id);
  if (!m || m.status !== 'ready') return c.text('Not found', 404);
  if (!c.get('user') && !(await anonymousAllowed(c.env.DB, m.id, m.community_id))) return c.text('Sign in required', 401);
  const vs = parseJson<Record<string, { key: string; mime: string }>>(m.variants, {});
  // Fall back gracefully: thumb -> medium -> original.
  const v = variant === 'original' ? null : vs[variant] ?? (variant === 'thumb' ? vs.medium : null);
  const key = v?.key ?? m.storage_key;
  const mime = v?.mime ?? m.mime;
  const obj = await c.env.MEDIA.get(key, { onlyIf: c.req.raw.headers });
  if (!obj) return c.text('Not found', 404);
  const headers = new Headers();
  headers.set('etag', obj.httpEtag);
  headers.set('cache-control', 'private, max-age=3600');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('content-security-policy', "default-src 'none'; sandbox");
  const inline = IMAGE.includes(mime) || VIDEO.includes(mime);
  headers.set('content-type', inline ? mime : 'application/octet-stream');
  const download = c.req.query('download') === '1' || !inline;
  if (download) headers.set('content-disposition', `attachment; filename="${(m.original_filename ?? 'file').replace(/[^\w.\- ()]/g, '_')}"`);
  if (!('body' in obj)) return new Response(null, { status: 304, headers });
  return new Response((obj as R2ObjectBody).body, { headers });
});
