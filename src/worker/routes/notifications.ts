import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { HttpError, all, body, first, newId, nowIso, parseJson, requireRole, requireUser, run } from '../lib/util';
import { rateLimit } from '../lib/rate';
import { audit } from '../lib/audit';
import { CHANNELS, TRIGGERS, sendEmail } from '../services/notify';
import { DEFAULT_TEMPLATES, TEMPLATE_VARIABLES, renderTemplate, unknownVariables } from '../../shared/templates';

export const notifications = new Hono<AppEnv>();

notifications.get('/inbox', async (c) => {
  const u = requireUser(c);
  const rows = await all(c.env.DB, 'SELECT id, title, body, url, read_at, created_at FROM inbox WHERE user_id = ? ORDER BY created_at DESC LIMIT 100', u.id);
  return c.json({ items: rows, unread: rows.filter((r) => !(r as { read_at: string | null }).read_at).length });
});

notifications.post('/inbox/read', async (c) => {
  const u = requireUser(c);
  const b = await body(c, z.object({ ids: z.array(z.string().max(40)).max(200).optional() }));
  if (b.ids?.length) await run(c.env.DB, `UPDATE inbox SET read_at = ? WHERE user_id = ? AND id IN (${b.ids.map(() => '?').join(',')})`, nowIso(), u.id, ...b.ids);
  else await run(c.env.DB, 'UPDATE inbox SET read_at = ? WHERE user_id = ? AND read_at IS NULL', nowIso(), u.id);
  return c.json({ ok: true });
});

const prefInput = z.object({
  channels: z.object({ inbox: z.boolean(), email: z.boolean(), discord: z.boolean(), push: z.boolean() }).partial().optional(),
  categories: z.record(z.string().max(40), z.boolean()).optional(),
  quietStart: z.string().regex(/^\d\d:\d\d$/).nullish(),
  quietEnd: z.string().regex(/^\d\d:\d\d$/).nullish(),
  mutedUntil: z.string().datetime().nullish(),
  communityActivity: z.boolean().optional(),
  digest: z.enum(['none', 'weekly']).optional(),
});

notifications.get('/me/notification-preferences', async (c) => {
  const u = requireUser(c);
  await run(c.env.DB, 'INSERT OR IGNORE INTO notification_preferences (user_id) VALUES (?)', u.id);
  const p = await first<{ channels: string; categories: string; quiet_start: string | null; quiet_end: string | null; muted_until: string | null; community_activity: number; digest: string }>(c.env.DB, 'SELECT * FROM notification_preferences WHERE user_id = ?', u.id);
  const rules = await all(c.env.DB, 'SELECT name, trigger, offset_minutes, channels, enabled FROM notification_rules WHERE community_id = ? ORDER BY sort_order', u.communityId);
  const discordLinked = !!(await first(c.env.DB, "SELECT 1 FROM auth_identities WHERE user_id = ? AND provider = 'discord'", u.id));
  return c.json({
    preferences: { channels: parseJson(p!.channels, {}), categories: parseJson(p!.categories, {}), quietStart: p!.quiet_start, quietEnd: p!.quiet_end, mutedUntil: p!.muted_until, communityActivity: !!p!.community_activity, digest: p!.digest },
    adminDefaults: rules.map((r) => ({ ...(r as object), channels: parseJson((r as { channels: string }).channels, []) })),
    availability: { email: !!(c.env.EMAIL && c.env.EMAIL_FROM) || c.env.ENVIRONMENT === 'development', emailVerified: u.emailVerified, discordLinked, push: !!c.env.VAPID_PUBLIC_KEY },
    triggers: TRIGGERS,
  });
});

notifications.put('/me/notification-preferences', async (c) => {
  const u = requireUser(c);
  const b = await body(c, prefInput);
  await run(c.env.DB, 'INSERT OR IGNORE INTO notification_preferences (user_id) VALUES (?)', u.id);
  const cur = await first<{ channels: string; categories: string }>(c.env.DB, 'SELECT channels, categories FROM notification_preferences WHERE user_id = ?', u.id);
  await run(
    c.env.DB,
    `UPDATE notification_preferences SET channels = ?, categories = ?, quiet_start = CASE WHEN ? THEN ? ELSE quiet_start END, quiet_end = CASE WHEN ? THEN ? ELSE quiet_end END,
       muted_until = CASE WHEN ? THEN ? ELSE muted_until END, community_activity = COALESCE(?, community_activity), digest = COALESCE(?, digest) WHERE user_id = ?`,
    JSON.stringify({ ...parseJson(cur!.channels, {}), ...(b.channels ?? {}) }),
    JSON.stringify({ ...parseJson(cur!.categories, {}), ...(b.categories ?? {}) }),
    b.quietStart !== undefined ? 1 : 0,
    b.quietStart ?? null,
    b.quietEnd !== undefined ? 1 : 0,
    b.quietEnd ?? null,
    b.mutedUntil !== undefined ? 1 : 0,
    b.mutedUntil ?? null,
    b.communityActivity === undefined ? null : b.communityActivity ? 1 : 0,
    b.digest ?? null,
    u.id,
  );
  return c.json({ ok: true });
});

/** Sends a real test through each channel the player can receive, and reports exactly what happened. */
notifications.post('/me/test-notification', async (c) => {
  const u = requireUser(c);
  await rateLimit(c, 'test-notify', 5, 3600, u.id);
  const results: Record<string, string> = {};
  await run(c.env.DB, 'INSERT INTO inbox (id, user_id, title, body, url) VALUES (?,?,?,?,?)', newId('in_'), u.id, 'Test notification', 'Your notification inbox works.', '/notifications');
  results.inbox = 'Delivered';
  const e = await sendEmail(c.env, u.id, 'Test notification', 'Your email notifications work.', 'Your email notifications work.', c.env.APP_URL);
  results.email = e.ok ? (c.env.ENVIRONMENT === 'development' && !c.env.EMAIL ? 'Logged to the dev console (no email provider in development)' : 'Sent') : e.skipped ?? e.error ?? 'Failed';
  results.discord = 'Discord messages go to tournament channels via webhooks — use "Send test" in Administration → Discord.';
  results.push = c.env.VAPID_PUBLIC_KEY ? 'Web Push delivery is not implemented yet' : 'Web Push is not configured on this site';
  return c.json({ results });
});

// ---- Admin: rules, templates, deliveries ----
const ruleInput = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(500).nullish(),
  enabled: z.boolean(),
  trigger: z.enum(TRIGGERS),
  offsetMinutes: z.number().int().min(-60 * 24 * 14).max(60 * 24 * 14),
  recipients: z.enum(['participants', 'tournament_players', 'all_players', 'admins']),
  channels: z.array(z.enum(CHANNELS)).min(1),
  scopeType: z.enum(['global', 'game', 'tournament']),
  scopeId: z.string().max(40).nullish(),
  respectQuietHours: z.boolean(),
  expiresAfterMinutes: z.number().int().min(0).max(60 * 24 * 7),
  templateId: z.string().max(40).nullish(),
});

notifications.get('/admin/notification-rules', async (c) => {
  const u = requireRole(c, 'admin');
  const rules = await all(c.env.DB, 'SELECT * FROM notification_rules WHERE community_id = ? ORDER BY sort_order, created_at', u.communityId);
  const templates = await all(c.env.DB, 'SELECT * FROM notification_templates WHERE community_id = ?', u.communityId);
  return c.json({ rules: rules.map((r) => ({ ...(r as object), channels: parseJson((r as { channels: string }).channels, []) })), templates, defaults: DEFAULT_TEMPLATES, variables: TEMPLATE_VARIABLES, triggers: TRIGGERS });
});

notifications.post('/admin/notification-rules', async (c) => {
  const u = requireRole(c, 'admin');
  const b = await body(c, ruleInput);
  const id = newId('nr_');
  await run(c.env.DB, 'INSERT INTO notification_rules (id,community_id,scope_type,scope_id,name,description,enabled,trigger,offset_minutes,recipients,channels,template_id,respect_quiet_hours,expires_after_minutes,sort_order) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,99)', id, u.communityId, b.scopeType, b.scopeId ?? null, b.name, b.description ?? null, b.enabled ? 1 : 0, b.trigger, b.offsetMinutes, b.recipients, JSON.stringify(b.channels), b.templateId ?? null, b.respectQuietHours ? 1 : 0, b.expiresAfterMinutes);
  await audit(c.env.DB, u.communityId, u.id, 'rule.create', 'notification_rule', id, undefined, b);
  return c.json({ id });
});

notifications.put('/admin/notification-rules/:id', async (c) => {
  const u = requireRole(c, 'admin');
  const b = await body(c, ruleInput);
  await run(c.env.DB, 'UPDATE notification_rules SET scope_type = ?, scope_id = ?, name = ?, description = ?, enabled = ?, trigger = ?, offset_minutes = ?, recipients = ?, channels = ?, template_id = ?, respect_quiet_hours = ?, expires_after_minutes = ? WHERE id = ? AND community_id = ?', b.scopeType, b.scopeId ?? null, b.name, b.description ?? null, b.enabled ? 1 : 0, b.trigger, b.offsetMinutes, b.recipients, JSON.stringify(b.channels), b.templateId ?? null, b.respectQuietHours ? 1 : 0, b.expiresAfterMinutes, c.req.param('id'), u.communityId);
  // Future reminders follow the new rule; pending ones from the old definition are dropped.
  if (!b.enabled) await run(c.env.DB, "UPDATE deliveries SET status = 'cancelled', last_error = 'rule paused' WHERE rule_id = ? AND status = 'pending'", c.req.param('id'));
  await audit(c.env.DB, u.communityId, u.id, 'rule.update', 'notification_rule', c.req.param('id'), undefined, b);
  return c.json({ ok: true });
});

notifications.post('/admin/notification-rules/:id/duplicate', async (c) => {
  const u = requireRole(c, 'admin');
  const r = await first<Record<string, unknown>>(c.env.DB, 'SELECT * FROM notification_rules WHERE id = ? AND community_id = ?', c.req.param('id'), u.communityId);
  if (!r) throw new HttpError(404, 'not_found', 'Rule not found');
  const id = newId('nr_');
  await run(c.env.DB, 'INSERT INTO notification_rules (id,community_id,scope_type,scope_id,name,description,enabled,trigger,offset_minutes,recipients,channels,template_id,respect_quiet_hours,expires_after_minutes,sort_order) VALUES (?,?,?,?,?,?,0,?,?,?,?,?,?,?,?)', id, u.communityId, r.scope_type, r.scope_id, `${r.name} (copy)`, r.description, r.trigger, r.offset_minutes, r.recipients, r.channels, r.template_id, r.respect_quiet_hours, r.expires_after_minutes, r.sort_order);
  return c.json({ id, note: 'Copies start paused so they never double up with the original.' });
});

notifications.delete('/admin/notification-rules/:id', async (c) => {
  const u = requireRole(c, 'admin');
  await run(c.env.DB, "UPDATE deliveries SET status = 'cancelled', last_error = 'rule deleted' WHERE rule_id = ? AND status = 'pending'", c.req.param('id'));
  await run(c.env.DB, 'DELETE FROM notification_rules WHERE id = ? AND community_id = ?', c.req.param('id'), u.communityId);
  await audit(c.env.DB, u.communityId, u.id, 'rule.delete', 'notification_rule', c.req.param('id'));
  return c.json({ ok: true });
});

const tplInput = z.object({ trigger: z.string().max(40), name: z.string().min(1).max(80), subject: z.string().min(1).max(200), body: z.string().min(1).max(4000), discord: z.string().max(1800).nullish(), pushTitle: z.string().max(100).nullish(), pushBody: z.string().max(300).nullish() });

notifications.post('/admin/notification-templates', async (c) => {
  const u = requireRole(c, 'admin');
  const b = await body(c, tplInput);
  const bad = [b.subject, b.body, b.discord ?? '', b.pushTitle ?? '', b.pushBody ?? ''].flatMap(unknownVariables);
  if (bad.length) throw new HttpError(400, 'validation', `Unknown variables: ${[...new Set(bad)].join(', ')}`);
  const id = c.req.query('id') || newId('tpl_');
  await run(c.env.DB, 'INSERT INTO notification_templates (id, community_id, trigger, name, subject, body, discord, push_title, push_body) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET trigger = excluded.trigger, name = excluded.name, subject = excluded.subject, body = excluded.body, discord = excluded.discord, push_title = excluded.push_title, push_body = excluded.push_body', id, u.communityId, b.trigger, b.name, b.subject, b.body, b.discord ?? null, b.pushTitle ?? null, b.pushBody ?? null);
  return c.json({ id });
});

notifications.post('/admin/notification-templates/preview', async (c) => {
  requireRole(c, 'admin');
  const b = await body(c, tplInput.pick({ subject: true, body: true, discord: true }));
  const sample = { siteName: 'Crucible', playerName: 'Valerius', opponentName: 'Grukk', faction: 'Space Marines', map: 'Map A', tournamentName: 'Autumn Crusade', gameName: 'Dawn of War IV', matchTitle: 'Valerius vs Grukk', matchDate: 'Thursday 15 October', matchTime: '21:00 BST', timeUntil: '1 hour', round: 'Round 3', result: 'Valerius won', room: 'Match Room 1', matchUrl: 'https://example/matches/1' };
  return c.json({
    subject: renderTemplate(b.subject, sample, 'text'),
    text: renderTemplate(b.body, sample, 'text'),
    discord: renderTemplate(b.discord ?? b.body, sample, 'discord'),
    unknown: [...new Set([b.subject, b.body, b.discord ?? ''].flatMap(unknownVariables))],
  });
});

notifications.get('/admin/deliveries', async (c) => {
  const u = requireRole(c, 'admin');
  const status = c.req.query('status') ?? '';
  const rows = await all(
    c.env.DB,
    `SELECT d.id, d.channel, d.trigger, d.status, d.due_at, d.sent_at, d.attempts, d.last_error, d.match_id, r.name rule_name, p.display_name recipient
       FROM deliveries d LEFT JOIN notification_rules r ON r.id = d.rule_id LEFT JOIN players p ON p.user_id = d.user_id
      WHERE (? = '' OR d.status = ?) AND (d.tournament_id IS NULL OR d.tournament_id IN (SELECT id FROM tournaments WHERE community_id = ?))
      ORDER BY d.due_at DESC LIMIT 200`,
    status,
    status,
    u.communityId,
  );
  const counts = await all(c.env.DB, 'SELECT status, COUNT(*) n FROM deliveries GROUP BY status');
  return c.json({ deliveries: rows, counts });
});

notifications.post('/admin/deliveries/:id/retry', async (c) => {
  requireRole(c, 'admin');
  await run(c.env.DB, "UPDATE deliveries SET status = 'pending', next_attempt_at = NULL, expires_at = NULL, attempts = 0 WHERE id = ? AND status = 'failed'", c.req.param('id'));
  return c.json({ ok: true });
});

/**
 * Posts a picture card (fixtures/results/standings) drawn in the organiser's browser to the
 * tournament's Discord webhook. Only PNGs, only to the tournament's own validated webhook, never
 * with @everyone/role mentions.
 */
const cardMeta = z.object({
  tournamentId: z.string().max(40),
  channel: z.enum(['announceWebhook', 'resultsWebhook']),
  title: z.string().trim().min(1).max(200),
  message: z.string().max(1500).optional().default(''),
  url: z.string().max(300).optional(),
});
notifications.post('/admin/discord/card', async (c) => {
  const u = requireRole(c, 'moderator');
  await rateLimit(c, 'discord-card', 12, 600, u.id);
  const form = await c.req.formData().catch(() => null);
  const file = form?.get('image');
  const meta = cardMeta.safeParse(JSON.parse(String(form?.get('meta') ?? '{}')));
  if (!meta.success) throw new HttpError(400, 'validation', 'Invalid post details');
  const buf = await readCardImage(file);
  const m = meta.data;
  const t = await first<{ discord: string | null; name: string; slug: string; is_sandbox: number }>(c.env.DB, 'SELECT discord, name, slug, is_sandbox FROM tournaments WHERE id = ? AND community_id = ? AND deleted_at IS NULL', m.tournamentId, u.communityId);
  if (!t) throw new HttpError(404, 'not_found', 'Tournament not found');
  if (t.is_sandbox) throw new HttpError(409, 'sandbox', 'Sandboxes never post to Discord');
  const cfg = parseJson<Record<string, string>>(t.discord, {});
  const url = cfg[m.channel] || (m.channel === 'resultsWebhook' ? cfg.announceWebhook : '');
  const { isDiscordWebhook } = await import('../services/notify');
  if (!url || !isDiscordWebhook(url)) throw new HttpError(400, 'not_configured', 'Save a valid Discord webhook URL on the Discord tab first');
  const link = `${c.env.APP_URL}/t/${encodeURIComponent(t.slug)}${m.url && /^\/[\w\-/]*$/.test(m.url) ? m.url : ''}`;
  const board = form?.get('board') ? await readCardImage(form.get('board')) : null;
  await postCardToDiscord(url, buf, m.title, link, m.message, board ? [{ buf: board, title: `${t.name}: updated standings`, link: `${c.env.APP_URL}/t/${encodeURIComponent(t.slug)}/standings` }] : []);
  await audit(c.env.DB, u.communityId, u.id, 'discord.card', 'tournament', m.tournamentId, undefined, { channel: m.channel, title: m.title });
  return c.json({ ok: true });
});

/** Validate an uploaded card image (PNG, size) and return its bytes. */
export async function readCardImage(file: unknown): Promise<Uint8Array<ArrayBuffer>> {
  if (!(file instanceof File)) throw new HttpError(400, 'validation', 'No image attached');
  if (file.size > 7_500_000) throw new HttpError(413, 'too_large', 'The image is too large for Discord (max ~7.5 MB)');
  const buf = new Uint8Array(await file.arrayBuffer());
  if (!(buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)) throw new HttpError(400, 'bad_image', 'The image must be a PNG');
  return buf;
}

/** Post a picture card to a (validated) Discord webhook. Mass mentions are neutralised. */
export async function postCardToDiscord(url: string, buf: Uint8Array<ArrayBuffer>, title: string, link: string, message = '', extra: { buf: Uint8Array<ArrayBuffer>; title: string; link: string }[] = []) {
  const cards = [{ buf, title, link }, ...extra].slice(0, 4);
  const fd = new FormData();
  fd.append(
    'payload_json',
    JSON.stringify({
      content: message.replace(/@(everyone|here)/gi, '@​$1') || undefined,
      allowed_mentions: { parse: [] },
      // One embed per picture; different links keep Discord from merging them into a gallery.
      embeds: cards.map((x, i) => ({ title: x.title.slice(0, 250), url: x.link, color: 0xc9a24a, image: { url: `attachment://card${i}.png` } })),
      attachments: cards.map((_, i) => ({ id: i, filename: `card${i}.png` })),
    }),
  );
  cards.forEach((x, i) => fd.append(`files[${i}]`, new Blob([x.buf], { type: 'image/png' }), `card${i}.png`));
  const res = await fetch(url + '?wait=true', { method: 'POST', body: fd });
  if (res.status === 429) throw new HttpError(429, 'rate_limited', 'Discord is rate limiting this webhook — try again in a minute');
  if (!res.ok) throw new HttpError(502, 'discord_error', `Discord rejected the post (HTTP ${res.status})`);
}

notifications.post('/admin/discord/test', async (c) => {
  const u = requireRole(c, 'admin');
  await rateLimit(c, 'discord-test', 10, 600, u.id);
  const b = await body(c, z.object({ tournamentId: z.string().max(40), which: z.enum(['announceWebhook', 'resultsWebhook']) }));
  const t = await first<{ discord: string | null; name: string }>(c.env.DB, 'SELECT discord, name FROM tournaments WHERE id = ? AND community_id = ?', b.tournamentId, u.communityId);
  const url = parseJson<Record<string, string>>(t?.discord, {})[b.which];
  const { isDiscordWebhook } = await import('../services/notify');
  if (!url || !isDiscordWebhook(url)) throw new HttpError(400, 'not_configured', 'Save a valid Discord webhook URL first');
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: `✅ Test message from ${t!.name.replace(/@/g, '')} — notifications are connected.`, allowed_mentions: { parse: [] } }) });
  return c.json({ ok: res.ok, status: res.status });
});
