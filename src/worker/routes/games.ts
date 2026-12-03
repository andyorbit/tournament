import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { HttpError, all, body, first, newId, parseJson, requireRole, run, slugify } from '../lib/util';
import { requireView } from '../lib/access';
import { audit } from '../lib/audit';
import { themeSchema, tournamentConfigSchema } from '../../shared/schemas';

export const games = new Hono<AppEnv>();

const status = z.enum(['active', 'disabled', 'archived']);
const fieldDef = z.object({
  key: z.string().regex(/^[a-z0-9_]{1,30}$/),
  label: z.string().min(1).max(60),
  type: z.enum(['text', 'number', 'duration', 'boolean', 'select', 'multiselect', 'url', 'image', 'file']),
  appliesTo: z.enum(['player', 'participant', 'match', 'game', 'result']),
  options: z.array(z.string().max(60)).max(50).optional(),
  hidden: z.boolean().optional(),
});

const gameInput = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(4000).nullish(),
  genre: z.string().max(60).nullish(),
  version: z.string().max(40).nullish(),
  logoMediaId: z.string().max(40).nullish(),
  bannerMediaId: z.string().max(40).nullish(),
  theme: themeSchema.nullish(),
  terminology: z.record(z.string().max(20), z.string().max(40)).nullish(),
  features: z.object({ factions: z.boolean(), heroes: z.boolean(), maps: z.boolean(), score: z.boolean() }).partial().nullish(),
  matchTypes: z.array(z.string().max(20)).max(10).nullish(),
  customFields: z.array(fieldDef).max(40).nullish(),
  status: z.enum(['active', 'archived']).optional(),
});

async function gameFull(db: D1Database, id: string) {
  const g = await first<Record<string, unknown> & { id: string; theme: string | null; terminology: string | null; features: string | null; match_types: string | null; custom_fields: string | null }>(db, 'SELECT * FROM games WHERE id = ? OR slug = ?', id, id);
  if (!g) throw new HttpError(404, 'not_found', 'Game not found');
  const [factions, heroes, maps] = await Promise.all([
    all(db, 'SELECT * FROM factions WHERE game_id = ? ORDER BY sort_order, name', g.id),
    all(db, 'SELECT * FROM heroes WHERE game_id = ? ORDER BY sort_order, name', g.id),
    all(db, 'SELECT * FROM maps WHERE game_id = ? ORDER BY sort_order, name', g.id),
  ]);
  const templates = await all(db, 'SELECT id, name, description, config FROM tournament_templates WHERE game_id = ? OR game_id IS NULL ORDER BY created_at', g.id);
  return {
    ...g,
    theme: parseJson(g.theme, {}),
    terminology: { faction: 'Faction', hero: 'Hero', map: 'Map', army: 'Army', ...parseJson(g.terminology, {}) },
    features: { factions: true, heroes: true, maps: true, score: false, ...parseJson(g.features, {}) },
    match_types: parseJson(g.match_types, ['1v1']),
    custom_fields: parseJson(g.custom_fields, []),
    factions,
    heroes,
    maps,
    templates: templates.map((t) => ({ ...(t as object), config: parseJson((t as { config: string }).config, {}) })),
  };
}

games.get('/', async (c) => {
  await requireView(c);
  const rows = await all(c.env.DB, "SELECT id, slug, name, genre, version, logo_media_id, banner_media_id, status FROM games WHERE community_id = ? ORDER BY status = 'archived', name", c.get('communityId'));
  return c.json({ games: rows });
});

games.get('/:id', async (c) => {
  await requireView(c);
  return c.json({ game: await gameFull(c.env.DB, c.req.param('id')) });
});

games.post('/', async (c) => {
  const u = requireRole(c, 'admin');
  const b = await body(c, gameInput);
  const id = newId('g_');
  let slug = slugify(b.name);
  if (await first(c.env.DB, 'SELECT 1 FROM games WHERE community_id = ? AND slug = ?', u.communityId, slug)) slug += '-' + id.slice(-4);
  await run(
    c.env.DB,
    'INSERT INTO games (id,community_id,slug,name,description,genre,version,logo_media_id,banner_media_id,theme,terminology,features,match_types,custom_fields) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id,
    u.communityId,
    slug,
    b.name,
    b.description ?? null,
    b.genre ?? null,
    b.version ?? null,
    b.logoMediaId ?? null,
    b.bannerMediaId ?? null,
    JSON.stringify(b.theme ?? {}),
    JSON.stringify(b.terminology ?? {}),
    JSON.stringify(b.features ?? {}),
    JSON.stringify(b.matchTypes ?? ['1v1']),
    JSON.stringify(b.customFields ?? []),
  );
  await audit(c.env.DB, u.communityId, u.id, 'game.create', 'game', id, undefined, b);
  return c.json({ game: await gameFull(c.env.DB, id) });
});

games.put('/:id', async (c) => {
  const u = requireRole(c, 'admin');
  const b = await body(c, gameInput.partial());
  const before = await gameFull(c.env.DB, c.req.param('id'));
  const map: Record<string, unknown> = {
    name: b.name,
    description: b.description,
    genre: b.genre,
    version: b.version,
    logo_media_id: b.logoMediaId,
    banner_media_id: b.bannerMediaId,
    theme: b.theme === undefined ? undefined : JSON.stringify(b.theme ?? {}),
    terminology: b.terminology === undefined ? undefined : JSON.stringify(b.terminology ?? {}),
    features: b.features === undefined ? undefined : JSON.stringify(b.features ?? {}),
    match_types: b.matchTypes === undefined ? undefined : JSON.stringify(b.matchTypes),
    custom_fields: b.customFields === undefined ? undefined : JSON.stringify(b.customFields),
    status: b.status,
  };
  const sets = Object.entries(map).filter(([, v]) => v !== undefined);
  if (sets.length) await run(c.env.DB, `UPDATE games SET ${sets.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ? AND community_id = ?`, ...sets.map(([, v]) => v), before.id, u.communityId);
  await audit(c.env.DB, u.communityId, u.id, 'game.update', 'game', before.id as string, undefined, b);
  return c.json({ game: await gameFull(c.env.DB, before.id as string) });
});

// ---- Factions / heroes / maps (generic editor) ----
const entityInputs = {
  factions: z.object({ name: z.string().min(1).max(60), short_name: z.string().max(10).nullish(), description: z.string().max(2000).nullish(), colour: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullish(), icon_media_id: z.string().max(40).nullish(), banner_media_id: z.string().max(40).nullish(), icon_preset: z.string().max(20).nullish(), status: status.optional() }),
  heroes: z.object({ name: z.string().min(1).max(60), faction_id: z.string().max(40).nullish(), description: z.string().max(2000).nullish(), portrait_media_id: z.string().max(40).nullish(), status: status.optional() }),
  maps: z.object({ name: z.string().min(1).max(80), description: z.string().max(2000).nullish(), players: z.string().max(20).nullish(), image_media_id: z.string().max(40).nullish(), status: status.optional() }),
} as const;
type Kind = keyof typeof entityInputs;
const isKind = (k: string): k is Kind => k in entityInputs;

games.post('/:id/c/:kind', async (c) => {
  const u = requireRole(c, 'admin');
  const kind = c.req.param('kind');
  if (!isKind(kind)) throw new HttpError(404, 'not_found', 'Unknown collection');
  const g = await gameFull(c.env.DB, c.req.param('id'));
  const b = (await body(c, entityInputs[kind])) as Record<string, unknown>;
  const id = newId(kind.slice(0, 2) + '_');
  const max = await first<{ m: number }>(c.env.DB, `SELECT COALESCE(MAX(sort_order), -1) m FROM ${kind} WHERE game_id = ?`, g.id);
  const cols = Object.keys(b);
  await run(c.env.DB, `INSERT INTO ${kind} (id, game_id, sort_order, ${cols.join(',')}) VALUES (?,?,?,${cols.map(() => '?').join(',')})`, id, g.id, (max?.m ?? -1) + 1, ...cols.map((k) => b[k] ?? null));
  await audit(c.env.DB, u.communityId, u.id, `${kind}.create`, kind, id, undefined, b);
  return c.json({ id });
});

games.put('/:id/c/:kind/:eid', async (c) => {
  const u = requireRole(c, 'admin');
  const kind = c.req.param('kind');
  if (!isKind(kind)) throw new HttpError(404, 'not_found', 'Unknown collection');
  const b = (await body(c, entityInputs[kind].partial())) as Record<string, unknown>;
  const cols = Object.keys(b);
  if (!cols.length) return c.json({ ok: true });
  // Archived/disabled items stay referenced by historical matches; nothing is hard-deleted.
  await run(c.env.DB, `UPDATE ${kind} SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND game_id = (SELECT id FROM games WHERE (id = ? OR slug = ?) AND community_id = ?)`, ...cols.map((k) => b[k] ?? null), c.req.param('eid'), c.req.param('id'), c.req.param('id'), u.communityId);
  await audit(c.env.DB, u.communityId, u.id, `${kind}.update`, kind, c.req.param('eid'), undefined, b);
  return c.json({ ok: true });
});

games.post('/:id/c/:kind/reorder', async (c) => {
  const u = requireRole(c, 'admin');
  const kind = c.req.param('kind');
  if (!isKind(kind)) throw new HttpError(404, 'not_found', 'Unknown collection');
  const b = await body(c, z.object({ order: z.array(z.string().max(40)).max(500) }));
  const g = await gameFull(c.env.DB, c.req.param('id'));
  await c.env.DB.batch(b.order.map((id, i) => c.env.DB.prepare(`UPDATE ${kind} SET sort_order = ? WHERE id = ? AND game_id = ?`).bind(i, id, g.id)));
  await audit(c.env.DB, u.communityId, u.id, `${kind}.reorder`, 'game', g.id as string);
  return c.json({ ok: true });
});

// ---- Templates ----
games.post('/:id/templates', async (c) => {
  const u = requireRole(c, 'admin');
  const g = await gameFull(c.env.DB, c.req.param('id'));
  const b = await body(c, z.object({ name: z.string().min(1).max(80), description: z.string().max(1000).nullish(), config: tournamentConfigSchema }));
  const id = newId('tt_');
  await run(c.env.DB, 'INSERT INTO tournament_templates (id,community_id,game_id,name,description,config) VALUES (?,?,?,?,?,?)', id, u.communityId, g.id, b.name, b.description ?? null, JSON.stringify(b.config));
  return c.json({ id });
});

games.put('/:id/templates/:tid', async (c) => {
  const u = requireRole(c, 'admin');
  const b = await body(c, z.object({ name: z.string().min(1).max(80), description: z.string().max(1000).nullish(), config: tournamentConfigSchema }));
  await run(c.env.DB, 'UPDATE tournament_templates SET name = ?, description = ?, config = ? WHERE id = ? AND community_id = ?', b.name, b.description ?? null, JSON.stringify(b.config), c.req.param('tid'), u.communityId);
  return c.json({ ok: true });
});
