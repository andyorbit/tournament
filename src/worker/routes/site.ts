import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { DEFAULT_THEME } from '../../shared/defaults';
import { themeSchema } from '../../shared/schemas';
import { body, first, parseJson, requireRole, run } from '../lib/util';
import { audit } from '../lib/audit';

export const site = new Hono<AppEnv>();

/** Public bootstrap info: theme tokens and community basics (no private data). */
site.get('/', async (c) => {
  const theme = await first<{ value: string }>(c.env.DB, "SELECT value FROM site_config WHERE key = 'theme'");
  const community = await first<{ name: string; access_mode: string }>(c.env.DB, 'SELECT name, access_mode FROM communities ORDER BY created_at LIMIT 1');
  const privacy = await first<{ value: string }>(c.env.DB, "SELECT value FROM site_config WHERE key = 'privacy'");
  return c.json({
    theme: { ...DEFAULT_THEME, ...parseJson(theme?.value, {}) },
    community: community ?? { name: 'Crucible', access_mode: 'private' },
    terms: parseJson<{ terms?: string }>(privacy?.value, {}).terms ?? '',
  });
});

site.put('/theme', async (c) => {
  const u = requireRole(c, 'admin');
  const b = await body(c, themeSchema);
  const cur = await first<{ value: string }>(c.env.DB, "SELECT value FROM site_config WHERE key = 'theme'");
  const next = { ...DEFAULT_THEME, ...parseJson(cur?.value, {}), ...b };
  await run(c.env.DB, "INSERT INTO site_config (key, value) VALUES ('theme', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')", JSON.stringify(next));
  await audit(c.env.DB, u.communityId, u.id, 'theme.update', 'site', 'theme', parseJson(cur?.value, {}), next);
  return c.json({ theme: next });
});

site.post('/theme/reset', async (c) => {
  const u = requireRole(c, 'admin');
  await run(c.env.DB, "UPDATE site_config SET value = ? WHERE key = 'theme'", JSON.stringify(DEFAULT_THEME));
  await audit(c.env.DB, u.communityId, u.id, 'theme.reset', 'site', 'theme');
  return c.json({ theme: DEFAULT_THEME });
});

site.put('/settings', async (c) => {
  const u = requireRole(c, 'owner');
  const b = await body(
    c,
    z.object({
      name: z.string().min(1).max(60).optional(),
      accessMode: z.enum(['private', 'public_view', 'open']).optional(),
      terms: z.string().max(20000).optional(),
      limits: z
        .object({
          imageMaxBytes: z.number().int().min(1e5).max(100e6),
          attachmentMaxBytes: z.number().int().min(1e5).max(100e6),
          videoMaxBytes: z.number().int().min(1e5).max(100e6),
          videoEnabled: z.boolean(),
          playerQuotaBytes: z.number().int().min(1e6).max(1e12),
          storageWarnBytes: z.number().int().min(1e6).max(1e13),
        })
        .partial()
        .optional(),
    }),
  );
  if (b.name || b.accessMode) await run(c.env.DB, 'UPDATE communities SET name = COALESCE(?, name), access_mode = COALESCE(?, access_mode) WHERE id = ?', b.name ?? null, b.accessMode ?? null, u.communityId);
  if (b.terms !== undefined) await run(c.env.DB, "INSERT INTO site_config (key,value) VALUES ('privacy', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify({ terms: b.terms }));
  if (b.limits) {
    const cur = await first<{ value: string }>(c.env.DB, "SELECT value FROM site_config WHERE key = 'limits'");
    await run(c.env.DB, "INSERT INTO site_config (key,value) VALUES ('limits', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify({ ...parseJson(cur?.value, {}), ...b.limits }));
  }
  await audit(c.env.DB, u.communityId, u.id, 'settings.update', 'site', 'settings', undefined, b);
  return c.json({ ok: true });
});

site.get('/limits', async (c) => {
  const cur = await first<{ value: string }>(c.env.DB, "SELECT value FROM site_config WHERE key = 'limits'");
  return c.json(parseJson(cur?.value, {}));
});
