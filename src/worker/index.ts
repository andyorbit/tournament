import { Hono } from 'hono';
import type { AppEnv, Env } from './env';
import { HttpError, logError, first, all, run } from './lib/util';
import { loadSession } from './lib/session';
import { auth } from './routes/auth';
import { site } from './routes/site';
import { games } from './routes/games';
import { tournaments } from './routes/tournaments';
import { matches, notesRoutes } from './routes/matches';
import { media, mediaServe } from './routes/media';
import { players, me } from './routes/players';
import { community } from './routes/community';
import { notifications } from './routes/notifications';
import { admin } from './routes/admin';
import { calendar } from './routes/calendar';
import { dev } from './routes/dev';
import { dispatch, expandEvents } from './services/notify';

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://cdn.discordapp.com https://i.ytimg.com",
  "media-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self'",
  'frame-src https://www.youtube-nocookie.com',
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self' https://discord.com",
].join('; ');

const app = new Hono<AppEnv>();

app.use('*', async (c, next) => {
  await next();
  c.header('Content-Security-Policy', CSP);
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('X-Frame-Options', 'DENY');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (c.env.ENVIRONMENT !== 'development') c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
});

// CSRF: state-changing API calls must come from our own origin. Cookies are SameSite=Lax as well.
app.use('/api/*', async (c, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    const origin = c.req.header('origin');
    const self = new URL(c.req.url).origin;
    const allowed = new Set([self, new URL(c.env.APP_URL).origin]);
    if (!origin || !allowed.has(origin)) throw new HttpError(403, 'bad_origin', 'Cross-site request blocked');
  }
  c.set('user', await loadSession(c));
  const community = await first<{ id: string }>(c.env.DB, 'SELECT id FROM communities ORDER BY created_at LIMIT 1');
  c.set('communityId', c.get('user')?.communityId ?? community?.id ?? '');
  // Never cache API responses in shared caches.
  await next();
  if (!c.res.headers.get('cache-control')) c.header('Cache-Control', 'private, no-store');
});

app.use('/media/*', async (c, next) => {
  c.set('user', await loadSession(c));
  const community = await first<{ id: string }>(c.env.DB, 'SELECT id FROM communities ORDER BY created_at LIMIT 1');
  c.set('communityId', c.get('user')?.communityId ?? community?.id ?? '');
  await next();
});

app.route('/api/auth', auth);
app.route('/api/site', site);
app.route('/api/games', games);
app.route('/api/tournaments', tournaments);
app.route('/api/matches', matches);
app.route('/api', media);
app.route('/api/players', players);
app.route('/api/me', me);
app.route('/api', notesRoutes);
app.route('/api', community);
app.route('/api', notifications);
app.route('/api/admin', admin);
app.route('/api/dev', dev);
app.route('/media', mediaServe);
app.route('/cal', calendar);

app.get('/api/health', (c) => c.json({ ok: true, env: c.env.ENVIRONMENT }));
app.all('/api/*', () => {
  throw new HttpError(404, 'not_found', 'Unknown API route');
});

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.code, message: err.message, details: err.details }, err.status as 400);
  logError(`${c.req.method} ${new URL(c.req.url).pathname}`, err);
  return c.json({ error: 'internal', message: 'Something went wrong on our side. Please try again.' }, 500);
});

async function scheduled(env: Env) {
  try {
    await expandEvents(env.DB);
    await dispatch(env);
    // Orphaned uploads: pending for more than 24h.
    const cutoff = new Date(Date.now() - 86400_000).toISOString();
    const orphans = await all<{ id: string; storage_key: string; variants: string | null }>(env.DB, "SELECT id, storage_key, variants FROM media WHERE status = 'pending' AND created_at < ? LIMIT 50", cutoff);
    for (const o of orphans) {
      const vs = Object.values(JSON.parse(o.variants ?? '{}') as Record<string, { key: string }>).map((v) => v.key);
      await env.MEDIA.delete([o.storage_key, ...vs]);
      await run(env.DB, 'DELETE FROM media WHERE id = ?', o.id);
    }
    // Housekeeping
    await run(env.DB, 'DELETE FROM sessions WHERE expires_at < ?', new Date().toISOString());
    await run(env.DB, 'DELETE FROM auth_tokens WHERE expires_at < ?', new Date(Date.now() - 86400_000).toISOString());
    await run(env.DB, 'DELETE FROM rate_limits WHERE window_start < ?', Math.floor(Date.now() / 1000) - 86400);
  } catch (e) {
    logError('scheduled', e);
  }
}

export default {
  fetch: app.fetch,
  scheduled: (_ctrl: ScheduledController, env: Env, ctx: ExecutionContext) => ctx.waitUntil(scheduled(env)),
} satisfies ExportedHandler<Env>;

export { app };
