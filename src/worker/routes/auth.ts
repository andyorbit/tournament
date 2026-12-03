import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { HttpError, body, first, newId, nowIso, parseJson, requireUser, run, all } from '../lib/util';
import { hashPassword, randomToken, sha256Hex, timingSafeEqual, verifyPassword } from '../lib/crypto';
import { createSession, destroySession } from '../lib/session';
import { rateLimit } from '../lib/rate';
import { audit } from '../lib/audit';
import { ensureCommunity, ensureDefaultGame } from '../services/bootstrap';
import { sendRawEmail } from '../services/notify';
import { autoImportDiscordAvatar } from '../services/discordAvatar';
import { addParticipant, type TournamentRow } from '../services/tournament';

export const auth = new Hono<AppEnv>();

const emailSchema = z.string().trim().toLowerCase().email().max(200);
const passwordSchema = z.string().min(10, 'Use at least 10 characters').max(200);
const nameSchema = z.string().trim().min(1).max(40);

const emailConfigured = (env: AppEnv['Bindings']) => !!(env.EMAIL && env.EMAIL_FROM) || env.ENVIRONMENT === 'development';
const discordConfigured = (env: AppEnv['Bindings']) => !!(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET);

auth.get('/me', async (c) => {
  const u = c.get('user');
  const users = await first<{ n: number }>(c.env.DB, 'SELECT COUNT(*) n FROM users');
  const community = await first<{ access_mode: string; name: string }>(c.env.DB, 'SELECT access_mode, name FROM communities ORDER BY created_at LIMIT 1');
  let identities: { provider: string; provider_username: string | null }[] = [];
  let hasPassword = false;
  if (u) {
    identities = await all(c.env.DB, 'SELECT provider, provider_username FROM auth_identities WHERE user_id = ?', u.id);
    hasPassword = !!(await first<{ p: string | null }>(c.env.DB, 'SELECT password_hash p FROM users WHERE id = ?', u.id))?.p;
  }
  return c.json({
    user: u ? { id: u.id, role: u.role, email: u.email, emailVerified: u.emailVerified, timezone: u.timezone, playerId: u.playerId, displayName: u.displayName, identities, hasPassword } : null,
    needsSetup: !users?.n,
    accessMode: community?.access_mode ?? 'private',
    providers: { password: true, discord: discordConfigured(c.env), email: emailConfigured(c.env) },
    environment: c.env.ENVIRONMENT,
  });
});

/** First-run owner bootstrap. Requires the BOOTSTRAP_TOKEN secret and only works while no users exist. */
auth.post('/setup', async (c) => {
  await rateLimit(c, 'setup', 10, 3600);
  const b = await body(c, z.object({ token: z.string().min(8).max(200), displayName: nameSchema, email: emailSchema, password: passwordSchema }));
  if (!c.env.BOOTSTRAP_TOKEN) throw new HttpError(400, 'not_configured', 'Set the BOOTSTRAP_TOKEN secret first (see README).');
  if (!timingSafeEqual(b.token, c.env.BOOTSTRAP_TOKEN)) throw new HttpError(403, 'bad_token', 'Setup token is incorrect');
  const existing = await first<{ n: number }>(c.env.DB, 'SELECT COUNT(*) n FROM users');
  if (existing?.n) throw new HttpError(409, 'already_setup', 'This site has already been set up');
  const communityId = await ensureCommunity(c.env.DB);
  const userId = newId('u_');
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO users (id, community_id, role, email, password_hash) VALUES (?, ?, 'owner', ?, ?)").bind(userId, communityId, b.email, await hashPassword(b.password)),
    c.env.DB.prepare('INSERT INTO players (id, community_id, user_id, display_name) VALUES (?,?,?,?)').bind(newId('p_'), communityId, userId, b.displayName),
    c.env.DB.prepare('INSERT INTO notification_preferences (user_id) VALUES (?)').bind(userId),
  ]);
  await ensureDefaultGame(c.env.DB, communityId);
  await audit(c.env.DB, communityId, userId, 'site.setup', 'user', userId);
  await createSession(c, userId);
  return c.json({ ok: true });
});

auth.post('/login', async (c) => {
  const b = await body(c, z.object({ email: emailSchema, password: z.string().max(200) }));
  await rateLimit(c, 'login-ip', 20, 900);
  await rateLimit(c, 'login-acct', 8, 900, b.email);
  const u = await first<{ id: string; password_hash: string | null; status: string }>(c.env.DB, 'SELECT id, password_hash, status FROM users WHERE email = ?', b.email);
  const ok = await verifyPassword(b.password, u?.password_hash ?? null);
  if (!u || !ok || u.status !== 'active') throw new HttpError(401, 'bad_credentials', 'Email or password is incorrect');
  await createSession(c, u.id);
  return c.json({ ok: true });
});

auth.post('/logout', async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

auth.post('/logout-all', async (c) => {
  const u = requireUser(c);
  await run(c.env.DB, 'DELETE FROM sessions WHERE user_id = ?', u.id);
  await destroySession(c);
  return c.json({ ok: true });
});

auth.post('/password', async (c) => {
  const u = requireUser(c);
  await rateLimit(c, 'pw-change', 10, 3600, u.id);
  const b = await body(c, z.object({ current: z.string().max(200).optional(), next: passwordSchema }));
  const row = await first<{ password_hash: string | null }>(c.env.DB, 'SELECT password_hash FROM users WHERE id = ?', u.id);
  if (row?.password_hash && !(await verifyPassword(b.current ?? '', row.password_hash))) throw new HttpError(401, 'bad_credentials', 'Current password is incorrect');
  await run(c.env.DB, 'UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', await hashPassword(b.next), nowIso(), u.id);
  await run(c.env.DB, 'DELETE FROM sessions WHERE user_id = ? AND id != ?', u.id, u.sessionId);
  return c.json({ ok: true });
});

// ---- Magic links / email verification. Links open a page; the page POSTs to consume (no state change on GET). ----
async function issueToken(db: D1Database, purpose: string, data: { userId?: string | null; email?: string | null; extra?: unknown }, ttlMin: number) {
  const token = randomToken(32);
  await run(db, 'INSERT INTO auth_tokens (id,purpose,user_id,email,data,expires_at) VALUES (?,?,?,?,?,?)', await sha256Hex(token), purpose, data.userId ?? null, data.email ?? null, JSON.stringify(data.extra ?? {}), new Date(Date.now() + ttlMin * 60000).toISOString());
  return token;
}

async function consumeToken(db: D1Database, token: string, purpose: string) {
  const id = await sha256Hex(token);
  const r = await first<{ id: string; user_id: string | null; email: string | null; data: string; expires_at: string; used_at: string | null }>(db, 'SELECT * FROM auth_tokens WHERE id = ? AND purpose = ?', id, purpose);
  if (!r || r.used_at || r.expires_at < nowIso()) throw new HttpError(400, 'invalid_token', 'This link is invalid or has expired');
  const upd = await db.prepare('UPDATE auth_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL').bind(nowIso(), id).run();
  if (!upd.meta.changes) throw new HttpError(400, 'invalid_token', 'This link has already been used');
  return r;
}

auth.post('/magic', async (c) => {
  const b = await body(c, z.object({ email: emailSchema }));
  await rateLimit(c, 'magic-ip', 10, 3600);
  await rateLimit(c, 'magic-acct', 3, 900, b.email);
  if (!emailConfigured(c.env)) throw new HttpError(400, 'not_configured', 'Email sign-in is not configured on this site');
  const u = await first<{ id: string; email_verified_at: string | null }>(c.env.DB, "SELECT id, email_verified_at FROM users WHERE email = ? AND status = 'active'", b.email);
  // Only verified addresses can be used for passwordless sign-in. Same response either way (no enumeration).
  if (u?.email_verified_at) {
    const token = await issueToken(c.env.DB, 'magic', { userId: u.id, email: b.email }, 15);
    const link = `${c.env.APP_URL}/login/magic?token=${token}`;
    await sendRawEmail(c.env, b.email, 'Your sign-in link', `Sign in: ${link}\nThis link expires in 15 minutes.`, `Sign in: <a href="${link}">${link}</a>`);
  }
  return c.json({ ok: true, message: 'If that address belongs to a verified account, a sign-in link is on its way.' });
});

auth.post('/magic/consume', async (c) => {
  await rateLimit(c, 'magic-consume', 20, 900);
  const b = await body(c, z.object({ token: z.string().min(20).max(100) }));
  const t = await consumeToken(c.env.DB, b.token, 'magic');
  await createSession(c, t.user_id!);
  return c.json({ ok: true });
});

auth.post('/verify-email/request', async (c) => {
  const u = requireUser(c);
  await rateLimit(c, 'verify', 5, 3600, u.id);
  if (!u.email) throw new HttpError(400, 'no_email', 'Add an email address first');
  if (!emailConfigured(c.env)) throw new HttpError(400, 'not_configured', 'Email is not configured yet — ask the site owner.');
  const token = await issueToken(c.env.DB, 'verify', { userId: u.id, email: u.email }, 60 * 24);
  const link = `${c.env.APP_URL}/verify-email?token=${token}`;
  const r = await sendRawEmail(c.env, u.email, 'Verify your email', `Confirm your address: ${link}`, `Confirm your address: <a href="${link}">${link}</a>`);
  if (!r.ok) throw new HttpError(502, 'email_failed', r.skipped ?? r.error ?? 'Could not send email');
  return c.json({ ok: true });
});

auth.post('/verify-email/confirm', async (c) => {
  const b = await body(c, z.object({ token: z.string().min(20).max(100) }));
  const t = await consumeToken(c.env.DB, b.token, 'verify');
  await run(c.env.DB, 'UPDATE users SET email_verified_at = ? WHERE id = ? AND email = ?', nowIso(), t.user_id, t.email);
  return c.json({ ok: true });
});

auth.put('/email', async (c) => {
  const u = requireUser(c);
  const b = await body(c, z.object({ email: emailSchema }));
  const clash = await first(c.env.DB, 'SELECT 1 FROM users WHERE email = ? AND id != ?', b.email, u.id);
  if (clash) throw new HttpError(409, 'taken', 'That email cannot be used');
  await run(c.env.DB, 'UPDATE users SET email = ?, email_verified_at = NULL WHERE id = ?', b.email, u.id);
  return c.json({ ok: true });
});

// ---- Invitations ----
interface InviteRow {
  id: string;
  community_id: string;
  email: string | null;
  role: string;
  tournament_id: string | null;
  player_id: string | null;
  expires_at: string;
  max_uses: number;
  uses: number;
  revoked_at: string | null;
  created_by: string | null;
}

async function loadInvite(db: D1Database, token: string): Promise<InviteRow> {
  const inv = await first<InviteRow>(db, 'SELECT * FROM invitations WHERE token_hash = ?', await sha256Hex(token));
  if (!inv || inv.revoked_at || inv.expires_at < nowIso() || inv.uses >= inv.max_uses) throw new HttpError(400, 'invalid_invite', 'This invitation is invalid, used or expired');
  return inv;
}

auth.post('/invite/inspect', async (c) => {
  await rateLimit(c, 'invite-inspect', 30, 900);
  const b = await body(c, z.object({ token: z.string().min(20).max(100) }));
  const inv = await loadInvite(c.env.DB, b.token);
  const t = inv.tournament_id ? await first<{ name: string }>(c.env.DB, 'SELECT name FROM tournaments WHERE id = ?', inv.tournament_id) : null;
  const p = inv.player_id ? await first<{ display_name: string }>(c.env.DB, 'SELECT display_name FROM players WHERE id = ?', inv.player_id) : null;
  return c.json({ emailRestricted: !!inv.email, tournament: t?.name ?? null, playerName: p?.display_name ?? null, role: inv.role, discord: discordConfigured(c.env) });
});

async function redeemInvite(db: D1Database, inv: InviteRow, userId: string) {
  const upd = await db.prepare('UPDATE invitations SET uses = uses + 1 WHERE id = ? AND uses < max_uses AND revoked_at IS NULL').bind(inv.id).run();
  if (!upd.meta.changes) throw new HttpError(400, 'invalid_invite', 'This invitation has just been used');
  if (inv.tournament_id) {
    const p = await first<{ id: string }>(db, 'SELECT id FROM players WHERE user_id = ?', userId);
    const t = await first<TournamentRow>(db, 'SELECT * FROM tournaments WHERE id = ?', inv.tournament_id);
    if (p && t) {
      // An organiser's invitation counts as approval to join late, up to the cut-off. Past it, the
      // account is still created and an organiser can add the player by hand.
      await addParticipant(db, inv.created_by, t, p.id, null).catch((e) => {
        if (!(e instanceof HttpError)) throw e;
      });
    }
  }
}

auth.post('/invite/redeem', async (c) => {
  await rateLimit(c, 'invite-redeem', 10, 900);
  const b = await body(c, z.object({ token: z.string().min(20).max(100), displayName: nameSchema, email: emailSchema, password: passwordSchema }));
  const inv = await loadInvite(c.env.DB, b.token);
  if (inv.email && inv.email !== b.email) throw new HttpError(400, 'email_mismatch', 'This invitation is for a different email address');
  if (await first(c.env.DB, 'SELECT 1 FROM users WHERE email = ?', b.email)) throw new HttpError(409, 'exists', 'An account with that email already exists — sign in, then open the invitation link again to join.');
  const userId = newId('u_');
  const stmts = [
    c.env.DB.prepare('INSERT INTO users (id, community_id, role, email, password_hash) VALUES (?,?,?,?,?)').bind(userId, inv.community_id, inv.role === 'owner' ? 'admin' : inv.role, b.email, await hashPassword(b.password)),
    c.env.DB.prepare('INSERT INTO notification_preferences (user_id) VALUES (?)').bind(userId),
  ];
  if (inv.player_id) stmts.push(c.env.DB.prepare('UPDATE players SET user_id = ?, display_name = COALESCE(NULLIF(?, \'\'), display_name) WHERE id = ? AND user_id IS NULL').bind(userId, b.displayName, inv.player_id));
  else stmts.push(c.env.DB.prepare('INSERT INTO players (id, community_id, user_id, display_name) VALUES (?,?,?,?)').bind(newId('p_'), inv.community_id, userId, b.displayName));
  await c.env.DB.batch(stmts);
  await redeemInvite(c.env.DB, inv, userId);
  await audit(c.env.DB, inv.community_id, userId, 'invite.redeem', 'invitation', inv.id);
  await createSession(c, userId);
  return c.json({ ok: true });
});

/** An existing member uses an invitation (e.g. a tournament invite) without creating another account. */
auth.post('/invite/accept', async (c) => {
  const u = requireUser(c);
  const b = await body(c, z.object({ token: z.string().min(20).max(100) }));
  const inv = await loadInvite(c.env.DB, b.token);
  if (inv.community_id !== u.communityId) throw new HttpError(400, 'invalid_invite', 'Invitation is for another community');
  await redeemInvite(c.env.DB, inv, u.id);
  return c.json({ ok: true });
});

// ---- Discord OAuth2 ----
const STATE_COOKIE = 'oauth_state';

auth.get('/discord/start', async (c) => {
  if (!discordConfigured(c.env)) throw new HttpError(400, 'not_configured', 'Discord sign-in is not configured');
  await rateLimit(c, 'discord-start', 30, 900);
  const mode = c.req.query('mode') === 'link' ? 'link' : 'login';
  const invite = c.req.query('invite') ?? null;
  const u = c.get('user');
  if (mode === 'link' && !u) throw new HttpError(401, 'unauthenticated', 'Sign in before linking Discord');
  const nonce = randomToken(16);
  const state = await issueToken(c.env.DB, 'oauth', { userId: u?.id ?? null, extra: { mode, invite, nonce } }, 10);
  setCookie(c, STATE_COOKIE, nonce, { httpOnly: true, secure: c.env.ENVIRONMENT !== 'development', sameSite: 'Lax', path: '/api/auth/discord', maxAge: 600 });
  const url = new URL('https://discord.com/oauth2/authorize');
  url.searchParams.set('client_id', c.env.DISCORD_CLIENT_ID!);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'identify email');
  url.searchParams.set('redirect_uri', `${c.env.APP_URL}/api/auth/discord/callback`);
  url.searchParams.set('state', state);
  url.searchParams.set('prompt', 'none');
  return c.redirect(url.toString());
});

auth.get('/discord/callback', async (c) => {
  const fail = (msg: string) => c.redirect(`/login?error=${encodeURIComponent(msg)}`);
  try {
    const code = c.req.query('code');
    const state = c.req.query('state');
    if (!code || !state) return fail('Discord sign-in was cancelled');
    const t = await consumeToken(c.env.DB, state, 'oauth');
    const data = parseJson<{ mode: string; invite: string | null; nonce: string }>(t.data, { mode: 'login', invite: null, nonce: '' });
    const cookieNonce = getCookie(c, STATE_COOKIE);
    deleteCookie(c, STATE_COOKIE, { path: '/api/auth/discord' });
    if (!cookieNonce || !timingSafeEqual(cookieNonce, data.nonce)) return fail('Sign-in session mismatch — please try again');
    const tokRes = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: c.env.DISCORD_CLIENT_ID!, client_secret: c.env.DISCORD_CLIENT_SECRET!, grant_type: 'authorization_code', code, redirect_uri: `${c.env.APP_URL}/api/auth/discord/callback` }),
    });
    if (!tokRes.ok) return fail('Discord did not accept the sign-in');
    const tok = (await tokRes.json()) as { access_token: string };
    const meRes = await fetch('https://discord.com/api/users/@me', { headers: { authorization: `Bearer ${tok.access_token}` } });
    if (!meRes.ok) return fail('Could not read your Discord profile');
    const me = (await meRes.json()) as { id: string; username: string; global_name?: string; email?: string; verified?: boolean; avatar?: string };
    const avatar = me.avatar ? `https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.png?size=256` : null;
    const existing = await first<{ user_id: string }>(c.env.DB, "SELECT user_id FROM auth_identities WHERE provider = 'discord' AND provider_user_id = ?", me.id);
    const current = c.get('user');
    if (data.mode === 'link') {
      // Proof of control of both identities: active session (bound to the state) + Discord OAuth.
      if (!current || current.id !== t.user_id) return fail('Please sign in again before linking');
      if (existing && existing.user_id !== current.id) return fail('That Discord account is linked to another member');
      if (!existing)
        await run(c.env.DB, 'INSERT INTO auth_identities (id,user_id,provider,provider_user_id,provider_username,provider_email,provider_email_verified,avatar_url) VALUES (?,?,?,?,?,?,?,?)', newId('ai_'), current.id, 'discord', me.id, me.global_name ?? me.username, me.email ?? null, me.verified ? 1 : 0, avatar);
      // A Discord-verified email can populate a missing email (never overwrites, never merges accounts).
      if (me.email && me.verified) {
        const clash = await first(c.env.DB, 'SELECT 1 FROM users WHERE email = ? AND id != ?', me.email.toLowerCase(), current.id);
        if (!clash) await run(c.env.DB, 'UPDATE users SET email = COALESCE(email, ?), email_verified_at = CASE WHEN email IS NULL OR email = ? THEN ? ELSE email_verified_at END WHERE id = ?', me.email.toLowerCase(), me.email.toLowerCase(), nowIso(), current.id);
      }
      await autoImportDiscordAvatar(c.env, current.id);
      return c.redirect('/profile?linked=discord');
    }
    if (existing) {
      // Keep the stored Discord avatar link current, and fill a missing site avatar from it.
      await run(c.env.DB, "UPDATE auth_identities SET avatar_url = ?, provider_username = ? WHERE provider = 'discord' AND provider_user_id = ?", avatar, me.global_name ?? me.username, me.id);
      await autoImportDiscordAvatar(c.env, existing.user_id);
      await createSession(c, existing.user_id);
      return c.redirect('/dashboard');
    }
    if (data.invite) {
      const inv = await loadInvite(c.env.DB, data.invite);
      const email = me.email && me.verified ? me.email.toLowerCase() : null;
      if (inv.email && inv.email !== email) return fail('This invitation is for a different email address');
      const emailFree = email ? !(await first(c.env.DB, 'SELECT 1 FROM users WHERE email = ?', email)) : false;
      const userId = newId('u_');
      const stmts = [
        c.env.DB.prepare('INSERT INTO users (id, community_id, role, email, email_verified_at) VALUES (?,?,?,?,?)').bind(userId, inv.community_id, inv.role === 'owner' ? 'admin' : inv.role, emailFree ? email : null, emailFree ? nowIso() : null),
        c.env.DB.prepare('INSERT INTO auth_identities (id,user_id,provider,provider_user_id,provider_username,provider_email,provider_email_verified,avatar_url) VALUES (?,?,?,?,?,?,?,?)').bind(newId('ai_'), userId, 'discord', me.id, me.global_name ?? me.username, me.email ?? null, me.verified ? 1 : 0, avatar),
        c.env.DB.prepare('INSERT INTO notification_preferences (user_id) VALUES (?)').bind(userId),
      ];
      if (inv.player_id) stmts.push(c.env.DB.prepare('UPDATE players SET user_id = ? WHERE id = ? AND user_id IS NULL').bind(userId, inv.player_id));
      else stmts.push(c.env.DB.prepare('INSERT INTO players (id, community_id, user_id, display_name) VALUES (?,?,?,?)').bind(newId('p_'), inv.community_id, userId, (me.global_name ?? me.username).slice(0, 40)));
      await c.env.DB.batch(stmts);
      await redeemInvite(c.env.DB, inv, userId);
      await autoImportDiscordAvatar(c.env, userId);
      await createSession(c, userId);
      return c.redirect('/profile?welcome=1');
    }
    return fail('No account is linked to that Discord user. Ask for an invitation, or sign in and link Discord from your profile.');
  } catch (e) {
    return fail(e instanceof HttpError ? e.message : 'Discord sign-in failed');
  }
});

auth.delete('/discord', async (c) => {
  const u = requireUser(c);
  const pw = await first<{ password_hash: string | null }>(c.env.DB, 'SELECT password_hash FROM users WHERE id = ?', u.id);
  if (!pw?.password_hash) throw new HttpError(400, 'last_login', 'Set a password before unlinking Discord, or you will be locked out');
  await run(c.env.DB, "DELETE FROM auth_identities WHERE user_id = ? AND provider = 'discord'", u.id);
  return c.json({ ok: true });
});
