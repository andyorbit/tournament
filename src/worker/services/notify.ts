import type { Env } from '../env';
import { all, first, logError, newId, nowIso, parseJson, run } from '../lib/util';
import { inWindow } from '../../shared/engine/time';
import { DEFAULT_TEMPLATES, renderTemplate, type TemplateVars } from '../../shared/templates';

export const TRIGGERS = [
  'registration_open',
  'registration_deadline',
  'tournament_started',
  'match_scheduled',
  'match_upcoming',
  'match_rescheduled',
  'match_cancelled',
  'opponent_ready',
  'match_started',
  'match_completed',
  'result_amended',
  'match_overdue',
  'playoffs_generated',
  'player_qualified',
  'grand_final_upcoming',
  'champion_crowned',
  'rules_changed',
  'replay_added',
  'recording_added',
  'featured_screenshot',
  'availability_requested',
  'weekly_summary',
] as const;
export type Trigger = (typeof TRIGGERS)[number];
export const CHANNELS = ['inbox', 'email', 'discord', 'push'] as const;
export type Channel = (typeof CHANNELS)[number];

export async function emitEvent(db: D1Database, e: { communityId: string; tournamentId?: string | null; type: string; entityId?: string | null; payload?: unknown; sandbox?: boolean }) {
  await run(
    db,
    'INSERT INTO events (id,community_id,tournament_id,type,entity_id,payload,occurred_at,is_sandbox) VALUES (?,?,?,?,?,?,?,?)',
    newId('ev_'),
    e.communityId,
    e.tournamentId ?? null,
    e.type,
    e.entityId ?? null,
    JSON.stringify(e.payload ?? {}),
    nowIso(),
    e.sandbox ? 1 : 0,
  );
}

export async function cancelMatchDeliveries(db: D1Database, matchId: string, reason: string) {
  await run(db, "UPDATE deliveries SET status = 'cancelled', last_error = ? WHERE match_id = ? AND status = 'pending' AND trigger IN ('match_upcoming','grand_final_upcoming')", reason, matchId);
}

interface RuleRow {
  id: string;
  community_id: string;
  scope_type: string;
  scope_id: string | null;
  name: string;
  enabled: number;
  trigger: string;
  offset_minutes: number;
  recipients: string;
  channels: string;
  template_id: string | null;
  respect_quiet_hours: number;
  expires_after_minutes: number;
}

async function rulesFor(db: D1Database, communityId: string, trigger: string, tournamentId: string | null) {
  const t = tournamentId ? await first<{ game_id: string }>(db, 'SELECT game_id FROM tournaments WHERE id = ?', tournamentId) : null;
  const rules = await all<RuleRow>(db, 'SELECT * FROM notification_rules WHERE community_id = ? AND enabled = 1 AND trigger = ?', communityId, trigger);
  return rules.filter((r) => r.scope_type === 'global' || (r.scope_type === 'tournament' && r.scope_id === tournamentId) || (r.scope_type === 'game' && r.scope_id === t?.game_id));
}

async function matchUserIds(db: D1Database, matchId: string): Promise<string[]> {
  const r = await all<{ user_id: string }>(
    db,
    `SELECT p.user_id FROM matches m JOIN participants pa ON pa.id IN (m.participant_a, m.participant_b) JOIN players p ON p.id = pa.player_id
      WHERE m.id = ? AND p.user_id IS NOT NULL`,
    matchId,
  );
  return r.map((x) => x.user_id);
}

async function recipientsFor(db: D1Database, rule: RuleRow, ev: { tournament_id: string | null; entity_id: string | null; type: string; community_id: string }): Promise<string[]> {
  const isMatch = ev.type.startsWith('match_') || ev.type === 'result_amended' || ev.type === 'opponent_ready';
  if (rule.recipients === 'participants' && isMatch && ev.entity_id) return matchUserIds(db, ev.entity_id);
  if (rule.recipients === 'admins') return (await all<{ id: string }>(db, "SELECT id FROM users WHERE community_id = ? AND role IN ('owner','admin') AND status = 'active'", ev.community_id)).map((x) => x.id);
  if (rule.recipients === 'all_players') return (await all<{ id: string }>(db, "SELECT id FROM users WHERE community_id = ? AND status = 'active'", ev.community_id)).map((x) => x.id);
  if (ev.tournament_id) {
    const users = await all<{ user_id: string }>(db, "SELECT p.user_id FROM participants pa JOIN players p ON p.id = pa.player_id WHERE pa.tournament_id = ? AND pa.status = 'active' AND p.user_id IS NOT NULL", ev.tournament_id);
    // community-activity subscribers also hear about tournament-wide events
    const subs = await all<{ user_id: string }>(db, 'SELECT user_id FROM notification_preferences WHERE community_activity = 1');
    return [...new Set([...users.map((u) => u.user_id), ...(rule.recipients === 'tournament_players' ? subs.map((s) => s.user_id) : [])])];
  }
  return [];
}

function deliveryRows(rule: RuleRow, users: string[], base: { dueAt: string; expiresAt: string | null; matchId: string | null; tournamentId: string | null; eventId: string | null; trigger: string; keySuffix: string }) {
  const out: { id: string; dedupe: string; user: string | null; channel: string }[] = [];
  for (const ch of parseJson<string[]>(rule.channels, [])) {
    if (ch === 'discord') {
      out.push({ id: newId('dl_'), dedupe: `${rule.id}:${base.keySuffix}:discord`, user: null, channel: ch });
    } else {
      for (const u of users) out.push({ id: newId('dl_'), dedupe: `${rule.id}:${base.keySuffix}:${u}:${ch}`, user: u, channel: ch });
    }
  }
  return out;
}

/** Create reminder deliveries for a scheduled match from every enabled "before" rule. */
export async function scheduleMatchReminders(db: D1Database, matchId: string) {
  const m = await first<{ id: string; tournament_id: string; scheduled_at: string | null; bracket_key: string | null; status: string }>(db, 'SELECT id, tournament_id, scheduled_at, bracket_key, status FROM matches WHERE id = ?', matchId);
  if (!m?.scheduled_at || ['completed', 'cancelled'].includes(m.status)) return;
  const t = await first<{ community_id: string; is_sandbox: number }>(db, 'SELECT community_id, is_sandbox FROM tournaments WHERE id = ?', m.tournament_id);
  if (!t || t.is_sandbox) return; // simulations never notify
  const rules = [...(await rulesFor(db, t.community_id, 'match_upcoming', m.tournament_id)), ...(m.bracket_key === 'F' ? await rulesFor(db, t.community_id, 'grand_final_upcoming', m.tournament_id) : [])];
  const users = await matchUserIds(db, matchId);
  const stmts: D1PreparedStatement[] = [];
  const now = Date.now();
  for (const r of rules) {
    const due = new Date(Date.parse(m.scheduled_at) + r.offset_minutes * 60000);
    if (due.getTime() < now - 60000) continue; // already in the past: don't send late reminders
    for (const d of deliveryRows(r, users, { dueAt: due.toISOString(), expiresAt: m.scheduled_at, matchId, tournamentId: m.tournament_id, eventId: null, trigger: r.trigger, keySuffix: `${matchId}:${m.scheduled_at}` })) {
      stmts.push(
        db
          .prepare('INSERT OR IGNORE INTO deliveries (id,dedupe_key,rule_id,user_id,channel,trigger,match_id,tournament_id,due_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
          .bind(d.id, d.dedupe, r.id, d.user, d.channel, r.trigger, matchId, m.tournament_id, due.toISOString(), m.scheduled_at),
      );
    }
  }
  if (stmts.length) await db.batch(stmts);
}

interface EventRow {
  id: string;
  community_id: string;
  tournament_id: string | null;
  type: string;
  entity_id: string | null;
  payload: string | null;
  occurred_at: string;
  is_sandbox: number;
}

/** Step 1: expand outbox events into per-recipient deliveries. Idempotent via dedupe keys. */
export async function expandEvents(db: D1Database, limit = 50) {
  const evs = await all<EventRow>(db, 'SELECT * FROM events WHERE processed_at IS NULL ORDER BY occurred_at LIMIT ?', limit);
  for (const ev of evs) {
    try {
      if (!ev.is_sandbox) {
        const rules = await rulesFor(db, ev.community_id, ev.type, ev.tournament_id);
        const stmts: D1PreparedStatement[] = [];
        for (const r of rules) {
          const users = await recipientsFor(db, r, ev);
          const due = new Date(Date.parse(ev.occurred_at) + Math.max(0, r.offset_minutes) * 60000);
          const expires = new Date(due.getTime() + r.expires_after_minutes * 60000).toISOString();
          const isMatch = ev.entity_id?.startsWith('m_') ? ev.entity_id : null;
          for (const d of deliveryRows(r, users, { dueAt: due.toISOString(), expiresAt: expires, matchId: isMatch, tournamentId: ev.tournament_id, eventId: ev.id, trigger: ev.type, keySuffix: ev.id })) {
            stmts.push(
              db
                .prepare('INSERT OR IGNORE INTO deliveries (id,dedupe_key,rule_id,event_id,user_id,channel,trigger,match_id,tournament_id,due_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
                .bind(d.id, d.dedupe, r.id, ev.id, d.user, d.channel, ev.type, isMatch, ev.tournament_id, due.toISOString(), expires),
            );
          }
        }
        if (stmts.length) await db.batch(stmts);
      }
      await run(db, 'UPDATE events SET processed_at = ? WHERE id = ?', nowIso(), ev.id);
    } catch (e) {
      logError('expandEvents', e);
    }
  }
  return evs.length;
}

interface DeliveryRow {
  id: string;
  rule_id: string | null;
  user_id: string | null;
  channel: Channel;
  trigger: string;
  match_id: string | null;
  tournament_id: string | null;
  event_id: string | null;
  due_at: string;
  expires_at: string | null;
  attempts: number;
  payload: string | null;
}

export interface ProviderResult {
  ok: boolean;
  skipped?: string;
  retryAfterSec?: number;
  error?: string;
}

/** Step 2: claim and send due deliveries in a bounded batch. */
export async function dispatch(env: Env, limit = 40) {
  const db = env.DB;
  const now = nowIso();
  // Deliveries claimed by a run that died: outcome unknown, so do NOT resend (avoids floods).
  await run(db, "UPDATE deliveries SET status = 'failed', last_error = 'Outcome unknown after interrupted send; not retried to avoid duplicates' WHERE status = 'claimed' AND claimed_until < ?", now);
  await run(db, "UPDATE deliveries SET status = 'expired' WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at < ?", now);
  const claimUntil = new Date(Date.now() + 5 * 60000).toISOString();
  const claimed = await all<DeliveryRow>(
    db,
    `UPDATE deliveries SET status = 'claimed', claimed_until = ?
      WHERE id IN (SELECT id FROM deliveries WHERE status = 'pending' AND due_at <= ? AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY due_at LIMIT ?)
        AND status = 'pending'
      RETURNING id, rule_id, user_id, channel, trigger, match_id, tournament_id, event_id, due_at, expires_at, attempts, payload`,
    claimUntil,
    now,
    now,
    limit,
  );
  let sent = 0;
  for (const d of claimed) {
    try {
      const r = await deliverOne(env, d);
      if (r.ok) {
        sent++;
        await run(db, "UPDATE deliveries SET status = 'sent', sent_at = ?, attempts = attempts + 1, last_error = NULL WHERE id = ?", nowIso(), d.id);
      } else if (r.skipped === '__deferred__') {
        // quiet hours: already re-queued by deliverOne
      } else if (r.skipped) {
        await run(db, "UPDATE deliveries SET status = 'skipped', last_error = ? WHERE id = ?", r.skipped, d.id);
      } else {
        const attempts = d.attempts + 1;
        const backoff = r.retryAfterSec ?? Math.min(3600, 60 * 2 ** attempts);
        const giveUp = attempts >= 5;
        await run(db, 'UPDATE deliveries SET status = ?, attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?', giveUp ? 'failed' : 'pending', attempts, new Date(Date.now() + backoff * 1000).toISOString(), (r.error ?? 'error').slice(0, 500), d.id);
      }
    } catch (e) {
      logError('dispatch', e);
      await run(db, "UPDATE deliveries SET status = 'pending', attempts = attempts + 1, next_attempt_at = ?, last_error = ? WHERE id = ?", new Date(Date.now() + 120_000).toISOString(), 'internal error', d.id);
    }
  }
  return { claimed: claimed.length, sent };
}

async function buildVars(env: Env, d: DeliveryRow, userId: string | null): Promise<TemplateVars> {
  const db = env.DB;
  const base = env.APP_URL.replace(/\/$/, '');
  const vars: TemplateVars = { siteName: 'Crucible', appUrl: base };
  const site = await first<{ value: string }>(db, "SELECT value FROM site_config WHERE key = 'theme'");
  vars.siteName = parseJson<{ siteName?: string }>(site?.value, {}).siteName ?? 'Crucible';
  if (d.tournament_id) {
    const t = await first<{ name: string; slug: string; discord: string | null; game_name: string }>(db, 'SELECT t.name, t.slug, t.discord, g.name game_name FROM tournaments t JOIN games g ON g.id = t.game_id WHERE t.id = ?', d.tournament_id);
    if (t) {
      vars.tournamentName = t.name;
      vars.gameName = t.game_name;
      vars.tournamentUrl = `${base}/t/${t.slug}`;
      vars.discordUrl = parseJson<{ guildUrl?: string }>(t.discord, {}).guildUrl ?? '';
    }
  }
  let tz = 'Europe/London';
  let myPlayer: string | null = null;
  if (userId) {
    const u = await first<{ timezone: string; display_name: string; pid: string }>(db, 'SELECT u.timezone, p.display_name, p.id pid FROM users u LEFT JOIN players p ON p.user_id = u.id WHERE u.id = ?', userId);
    if (u) {
      tz = u.timezone;
      vars.playerName = u.display_name;
      myPlayer = u.pid;
    }
  }
  if (d.match_id) {
    const m = await first<{ id: string; scheduled_at: string | null; round_label: string | null; room: string | null; outcome: string | null; pa: string; pb: string; na: string; nb: string; fa: string | null; fb: string | null; map_name: string | null; winner: string | null }>(
      db,
      `SELECT m.id, m.scheduled_at, m.round_label, m.room, m.outcome, m.winner, pa.id pa, pb.id pb, p1.display_name na, p2.display_name nb, f1.name fa, f2.name fb, mp.name map_name
         FROM matches m LEFT JOIN participants pa ON pa.id = m.participant_a LEFT JOIN participants pb ON pb.id = m.participant_b
         LEFT JOIN players p1 ON p1.id = pa.player_id LEFT JOIN players p2 ON p2.id = pb.player_id
         LEFT JOIN factions f1 ON f1.id = pa.faction_id LEFT JOIN factions f2 ON f2.id = pb.faction_id LEFT JOIN maps mp ON mp.id = m.map_id
        WHERE m.id = ?`,
      d.match_id,
    );
    if (m) {
      const mine = myPlayer && (await first<{ id: string }>(db, 'SELECT id FROM participants WHERE id = ? AND player_id = ?', m.pb, myPlayer)) ? 'b' : 'a';
      vars.opponentName = mine === 'a' ? m.nb : m.na;
      vars.faction = (mine === 'a' ? m.fa : m.fb) ?? '';
      vars.matchTitle = `${m.na} vs ${m.nb}`;
      vars.round = m.round_label ?? '';
      vars.map = m.map_name ?? '';
      vars.matchUrl = `${base}/matches/${m.id}`;
      vars.room = m.room ?? '';
      if (m.scheduled_at) {
        const dt = new Date(m.scheduled_at);
        vars.matchDate = dt.toLocaleDateString('en-GB', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long' });
        vars.matchTime = dt.toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
        const mins = Math.round((dt.getTime() - Date.now()) / 60000);
        vars.timeUntil = mins >= 120 ? `${Math.round(mins / 60)} hours` : mins > 0 ? `${mins} minutes` : 'now';
      }
      if (m.outcome) vars.result = m.outcome === 'draw' ? 'Draw' : m.winner === m.pa ? `${m.na} won` : m.winner === m.pb ? `${m.nb} won` : m.outcome.replace(/_/g, ' ');
    }
  }
  return vars;
}

async function deliverOne(env: Env, d: DeliveryRow): Promise<ProviderResult> {
  const db = env.DB;
  // Recheck state right before sending.
  if (d.match_id && (d.trigger === 'match_upcoming' || d.trigger === 'grand_final_upcoming')) {
    const m = await first<{ status: string }>(db, 'SELECT status FROM matches WHERE id = ?', d.match_id);
    if (!m || ['completed', 'cancelled', 'bye', 'in_progress'].includes(m.status)) return { ok: false, skipped: 'Match no longer upcoming' };
  }
  if (d.user_id) {
    const pref = await first<{ channels: string; categories: string; quiet_start: string | null; quiet_end: string | null; muted_until: string | null; timezone: string; status: string }>(
      db,
      'SELECT np.channels, np.categories, np.quiet_start, np.quiet_end, np.muted_until, u.timezone, u.status FROM users u LEFT JOIN notification_preferences np ON np.user_id = u.id WHERE u.id = ?',
      d.user_id,
    );
    if (!pref || pref.status !== 'active') return { ok: false, skipped: 'User inactive' };
    const ch = parseJson<Record<string, boolean>>(pref.channels, { inbox: true, email: true, discord: true, push: true });
    if (ch[d.channel] === false) return { ok: false, skipped: 'Channel disabled by player' };
    const cats = parseJson<Record<string, boolean>>(pref.categories, {});
    if (cats[d.trigger] === false && d.channel !== 'inbox') return { ok: false, skipped: 'Category disabled by player' };
    if (pref.muted_until && pref.muted_until > nowIso() && d.channel !== 'inbox') return { ok: false, skipped: 'Player muted notifications' };
    const rule = d.rule_id ? await first<{ respect_quiet_hours: number }>(db, 'SELECT respect_quiet_hours FROM notification_rules WHERE id = ?', d.rule_id) : null;
    if (rule?.respect_quiet_hours && pref.quiet_start && pref.quiet_end && d.channel !== 'inbox' && inWindow(new Date(), pref.timezone, pref.quiet_start, pref.quiet_end)) {
      // Defer by 15 minutes; expiry still applies so stale reminders are never sent.
      await run(db, "UPDATE deliveries SET status = 'pending', next_attempt_at = ? WHERE id = ?", new Date(Date.now() + 15 * 60000).toISOString(), d.id);
      return { ok: false, skipped: '__deferred__' };
    }
  }
  const vars = await buildVars(env, d, d.user_id);
  const custom = d.rule_id ? await first<{ subject: string; body: string; discord: string | null; push_title: string | null; push_body: string | null }>(db, 'SELECT t.* FROM notification_templates t JOIN notification_rules r ON r.template_id = t.id WHERE r.id = ?', d.rule_id) : null;
  const tpl = custom ? { subject: custom.subject, body: custom.body, discord: custom.discord ?? custom.body, pushTitle: custom.push_title ?? custom.subject, pushBody: custom.push_body ?? custom.body } : DEFAULT_TEMPLATES[d.trigger] ?? DEFAULT_TEMPLATES.generic;
  const url = vars.matchUrl ?? vars.tournamentUrl ?? vars.appUrl ?? env.APP_URL;
  switch (d.channel) {
    case 'inbox': {
      if (!d.user_id) return { ok: false, skipped: 'No recipient' };
      await run(db, 'INSERT INTO inbox (id,user_id,title,body,url) VALUES (?,?,?,?,?)', newId('in_'), d.user_id, renderTemplate(tpl.subject, vars, 'text'), renderTemplate(tpl.body, vars, 'text'), url.replace(env.APP_URL.replace(/\/$/, ''), '') || '/');
      return { ok: true };
    }
    case 'email':
      return sendEmail(env, d.user_id, renderTemplate(tpl.subject, vars, 'text'), renderTemplate(tpl.body, vars, 'text'), renderTemplate(tpl.body, vars, 'html'), url);
    case 'discord':
      return sendDiscord(env, d, renderTemplate(tpl.discord, vars, 'discord'), vars);
    case 'push':
      return { ok: false, skipped: env.VAPID_PRIVATE_KEY ? 'Web Push delivery is not implemented yet' : 'Web Push not configured' };
  }
}

export async function sendEmail(env: Env, userId: string | null, subject: string, text: string, html: string, url: string): Promise<ProviderResult> {
  if (!userId) return { ok: false, skipped: 'No recipient' };
  const u = await first<{ email: string | null; email_verified_at: string | null }>(env.DB, 'SELECT email, email_verified_at FROM users WHERE id = ?', userId);
  if (!u?.email || !u.email_verified_at) return { ok: false, skipped: 'Player has no verified email' };
  return sendRawEmail(env, u.email, subject, text, `<div style="font-family:Georgia,serif;background:#0d0e10;color:#ece6d8;padding:24px"><p>${html.replace(/\n/g, '<br>')}</p><p><a style="color:#c9a24a" href="${encodeURI(url)}">Open</a></p></div>`);
}

/**
 * Cloudflare Email Sending via the `EMAIL` binding. Without the binding (or EMAIL_FROM) email is
 * reported as "not configured" — never as sent. In development the message is logged instead.
 * Note: Cloudflare may restrict recipients to addresses verified on the account; the provider
 * surfaces that as an error which is recorded in delivery history.
 */
export async function sendRawEmail(env: Env, to: string, subject: string, text: string, html: string): Promise<ProviderResult> {
  if (env.ENVIRONMENT === 'development' && !env.EMAIL) {
    console.log(`[dev-email] to=${to} subject=${subject}\n${text}`);
    return { ok: true };
  }
  if (!env.EMAIL || !env.EMAIL_FROM) return { ok: false, skipped: 'Email not configured' };
  try {
    await env.EMAIL.send({ to, from: env.EMAIL_FROM, subject, text, html });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `Email provider: ${(e as Error).message}` };
  }
}

export function isDiscordWebhook(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && ['discord.com', 'discordapp.com', 'ptb.discord.com', 'canary.discord.com'].includes(u.hostname) && /^\/api\/webhooks\/\d+\/[\w-]+$/.test(u.pathname);
  } catch {
    return false;
  }
}

async function sendDiscord(env: Env, d: DeliveryRow, content: string, vars: TemplateVars): Promise<ProviderResult> {
  if (!d.tournament_id) return { ok: false, skipped: 'No tournament channel' };
  const t = await first<{ discord: string | null; is_sandbox: number }>(env.DB, 'SELECT discord, is_sandbox FROM tournaments WHERE id = ?', d.tournament_id);
  if (t?.is_sandbox) return { ok: false, skipped: 'Sandbox' };
  const cfg = parseJson<{ announceWebhook?: string; resultsWebhook?: string }>(t?.discord, {});
  const hook = ['match_completed', 'result_amended'].includes(d.trigger) ? cfg.resultsWebhook || cfg.announceWebhook : cfg.announceWebhook;
  if (!hook || !isDiscordWebhook(hook)) return { ok: false, skipped: 'Discord webhook not configured' };
  // Results: the reporter's browser posts a picture card. Give it a few minutes; skip the text if it arrived.
  if (d.trigger === 'match_completed' && d.match_id) {
    const card = await first(env.DB, "SELECT 1 FROM audit_log WHERE action = 'discord.result_card' AND entity_id = ?", d.match_id);
    if (card) return { ok: false, skipped: 'Picture card posted instead' };
    const m = await first<{ completed_at: string | null }>(env.DB, 'SELECT completed_at FROM matches WHERE id = ?', d.match_id);
    if (m?.completed_at && Date.now() - Date.parse(m.completed_at) < 3 * 60_000) {
      await run(env.DB, "UPDATE deliveries SET status = 'pending', next_attempt_at = ? WHERE id = ?", new Date(Date.now() + 60_000).toISOString(), d.id);
      return { ok: false, skipped: '__deferred__' };
    }
  }
  // Mentions restricted to the match participants' linked Discord accounts.
  let mentions: string[] = [];
  if (d.match_id) {
    mentions = (
      await all<{ provider_user_id: string }>(
        env.DB,
        `SELECT ai.provider_user_id FROM matches m JOIN participants pa ON pa.id IN (m.participant_a, m.participant_b) JOIN players p ON p.id = pa.player_id
          JOIN auth_identities ai ON ai.user_id = p.user_id AND ai.provider = 'discord' WHERE m.id = ?`,
        d.match_id,
      )
    ).map((x) => x.provider_user_id);
  }
  const mentionText = d.trigger === 'match_upcoming' && mentions.length ? mentions.map((id) => `<@${id}>`).join(' ') + ' ' : '';
  const res = await fetch(hook + '?wait=true', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      content: (mentionText + content).slice(0, 1900),
      allowed_mentions: { parse: [], users: mentions.slice(0, 100) },
      embeds: vars.matchUrl ? [{ title: vars.matchTitle ?? vars.tournamentName ?? 'Match', url: vars.matchUrl, color: 0xc9a24a, description: [vars.round, vars.matchDate && `${vars.matchDate} ${vars.matchTime ?? ''}`, vars.room].filter(Boolean).join(' · ') }] : [],
    }),
  });
  if (res.status === 429) return { ok: false, retryAfterSec: Number(res.headers.get('retry-after') ?? '30'), error: 'Discord rate limited' };
  if (!res.ok) return { ok: false, error: `Discord HTTP ${res.status}` };
  return { ok: true };
}

/** Default rules created for a new community (all editable in Administration). */
export const DEFAULT_RULES: { name: string; trigger: Trigger; offset: number; channels: Channel[]; recipients?: string }[] = [
  { name: 'Match scheduled', trigger: 'match_scheduled', offset: 0, channels: ['inbox', 'email'] },
  { name: '24 hours before a match', trigger: 'match_upcoming', offset: -1440, channels: ['email'] },
  { name: '1 hour before a match', trigger: 'match_upcoming', offset: -60, channels: ['email', 'discord'] },
  { name: '10 minutes before a match', trigger: 'match_upcoming', offset: -10, channels: ['discord', 'push'] },
  { name: 'Match rescheduled', trigger: 'match_rescheduled', offset: 0, channels: ['email', 'discord', 'inbox'] },
  { name: 'Match cancelled', trigger: 'match_cancelled', offset: 0, channels: ['email', 'inbox'] },
  { name: 'Result posted', trigger: 'match_completed', offset: 0, channels: ['inbox', 'discord'] },
  { name: 'Playoffs generated', trigger: 'playoffs_generated', offset: 0, channels: ['inbox', 'email'], recipients: 'tournament_players' },
  { name: 'Champion crowned', trigger: 'champion_crowned', offset: 0, channels: ['inbox', 'email', 'discord'], recipients: 'tournament_players' },
];

export async function seedDefaultRules(db: D1Database, communityId: string) {
  await db.batch(
    DEFAULT_RULES.map((r, i) =>
      db
        .prepare('INSERT INTO notification_rules (id,community_id,name,trigger,offset_minutes,channels,recipients,sort_order,expires_after_minutes) VALUES (?,?,?,?,?,?,?,?,?)')
        .bind(newId('nr_'), communityId, r.name, r.trigger, r.offset, JSON.stringify(r.channels), r.recipients ?? 'participants', i, r.offset < 0 ? 0 : 180),
    ),
  );
}
