import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { HttpError, logError, body, first, newId, nowIso, parseJson, requireUser, run, all } from '../lib/util';
import { hashPassword, randomToken, sha256Hex, timingSafeEqual, verifyPassword } from '../lib/crypto';
import { createSession, destroySession } from '../lib/session';
import { rateLimit } from '../lib/rate';
import { audit } from '../lib/audit';
import { ensureCommunity, ensureDefaultGame } from '../services/bootstrap';
import { discordUrl } from '../lib/discord';
import { autoImportDiscordAvatar } from '../services/discordAvatar';
import { addParticipant, type TournamentRow } from '../services/tournament';
import { hasPortrait } from '../services/portrait';
import { inviteUsedUp } from '../../shared/invites';

export const auth = new Hono<AppEnv>();

const emailSchema = z.string().trim().toLowerCase().email().max(200);
const passwordSchema = z.string().min(10, 'Use at least 10 characters').max(200);
const nameSchema = z.string().trim().min(1).max(40);

const discordConfigured = (env: AppEnv['Bindings']) => !!(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET);

/** Members from before Discord-only sign-up, who can still only sign in with a password. */
const hasLegacyMembers = async (db: D1Database) =>
  !!(await first(db, "SELECT 1 FROM users u WHERE u.status = 'active' AND u.password_hash IS NOT NULL AND NOT EXISTS (SELECT 1 FROM auth_identities ai WHERE ai.user_id = u.id AND ai.provider = 'discord') LIMIT 1"));

auth.get('/me', async (c) => {
  const u = c.get('user');
  const users = await first<{ n: number }>(c.env.DB, 'SELECT COUNT(*) n FROM users');
  const community = await first<{ access_mode: string; name: string }>(c.env.DB, 'SELECT access_mode, name FROM communities ORDER BY created_at LIMIT 1');
  let identities: { provider: string; provider_username: string | null }[] = [];
  let hasPassword = false;
  // Sign-in is by Discord. The password form only stays while some member hasn't linked Discord yet.
  const legacy = await hasLegacyMembers(c.env.DB);
  if (u) {
    identities = await all(c.env.DB, 'SELECT provider, provider_username FROM auth_identities WHERE user_id = ?', u.id);
    hasPassword = !!(await first<{ p: string | null }>(c.env.DB, 'SELECT password_hash p FROM users WHERE id = ?', u.id))?.p;
  }
  return c.json({
    user: u ? { id: u.id, role: u.role, email: u.email, emailVerified: u.emailVerified, timezone: u.timezone, playerId: u.playerId, displayName: u.displayName, identities, hasPassword, hasPortrait: await hasPortrait(c.env.DB, u.playerId) } : null,
    needsSetup: !users?.n,
    accessMode: community?.access_mode ?? 'private',
    providers: { password: legacy || !discordConfigured(c.env), discord: discordConfigured(c.env) },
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

const SUSPENDED = 'This account is suspended. Ask an organiser to reinstate it.';

auth.post('/login', async (c) => {
  const b = await body(c, z.object({ email: emailSchema, password: z.string().max(200) }));
  await rateLimit(c, 'login-ip', 20, 900);
  await rateLimit(c, 'login-acct', 8, 900, b.email);
  const u = await first<{ id: string; password_hash: string | null; status: string }>(c.env.DB, 'SELECT id, password_hash, status FROM users WHERE email = ?', b.email);
  const ok = await verifyPassword(b.password, u?.password_hash ?? null);
  if (!u || !ok) throw new HttpError(401, 'bad_credentials', 'Email or password is incorrect');
  if (u.status !== 'active') throw new HttpError(403, 'suspended', SUSPENDED);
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

// ---- Single-use tokens (Discord sign-in state) ----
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

const CLAIMED = 'The player record on this invitation has already been claimed. Ask the organiser for a new link.';

async function loadInvite(db: D1Database, token: string): Promise<InviteRow> {
  const inv = await first<InviteRow>(db, 'SELECT * FROM invitations WHERE token_hash = ?', await sha256Hex(token));
  const refuse = (why: string) => new HttpError(400, 'invalid_invite', `${why} Ask the organiser for a new link.`);
  if (!inv) throw refuse('This invitation link is not valid. Check that you copied all of it.');
  if (inv.revoked_at) throw refuse('This invitation has been withdrawn.');
  if (inv.expires_at < nowIso()) throw refuse('This invitation has expired.');
  if (inviteUsedUp(inv.uses, inv.max_uses)) throw refuse('This invitation has already been used the maximum number of times.');
  if (inv.email) throw refuse('This older invitation was tied to an email address, which is no longer used.');
  return inv;
}

auth.post('/invite/inspect', async (c) => {
  await rateLimit(c, 'invite-inspect', 30, 900);
  const b = await body(c, z.object({ token: z.string().min(20).max(100) }));
  const inv = await loadInvite(c.env.DB, b.token);
  const t = inv.tournament_id ? await first<{ name: string }>(c.env.DB, 'SELECT name FROM tournaments WHERE id = ?', inv.tournament_id) : null;
  const p = inv.player_id ? await first<{ display_name: string; user_id: string | null }>(c.env.DB, 'SELECT display_name, user_id FROM players WHERE id = ?', inv.player_id) : null;
  if (inv.player_id && (!p || p.user_id)) throw new HttpError(400, 'invalid_invite', CLAIMED);
  const games = await all<{ id: string; name: string }>(c.env.DB, "SELECT id, name FROM games WHERE community_id = ? AND status = 'active' ORDER BY name", inv.community_id);
  return c.json({ tournament: t?.name ?? null, playerName: p?.display_name ?? null, role: inv.role, discord: discordConfigured(c.env), games });
});

/** Saves the games a new member chose at sign-up (unknown ids are dropped). */
async function saveGames(db: D1Database, communityId: string, userId: string, games: string[] | null | undefined) {
  if (!games) return;
  const known = await all<{ id: string }>(db, "SELECT id FROM games WHERE community_id = ? AND status = 'active'", communityId);
  await run(db, 'UPDATE players SET favourite_games = ? WHERE user_id = ?', JSON.stringify(known.map((g) => g.id).filter((id) => games.includes(id))), userId);
}

interface InviteEntry {
  /** Where to send them (null when there is nothing they can see yet). */
  slug: string | null;
  joined: string | null;
  problem: string | null;
}

/**
 * Uses up one place on an invitation and, if it names a tournament, enters the player.
 * The account stands even if the tournament refuses them, so the reason is returned for
 * the caller to show: a refusal must never be silent.
 */
async function redeemInvite(db: D1Database, inv: InviteRow, userId: string): Promise<InviteEntry> {
  const upd = await db.prepare('UPDATE invitations SET uses = uses + 1 WHERE id = ? AND (max_uses = 0 OR uses < max_uses) AND revoked_at IS NULL').bind(inv.id).run();
  if (!upd.meta.changes) throw new HttpError(400, 'invalid_invite', 'This invitation has just been used up. Ask the organiser for a new link.');
  if (!inv.tournament_id) return { slug: null, joined: null, problem: null };
  const p = await first<{ id: string; role: string }>(db, 'SELECT p.id, u.role FROM players p JOIN users u ON u.id = p.user_id WHERE u.id = ?', userId);
  const t = await first<TournamentRow>(db, 'SELECT * FROM tournaments WHERE id = ? AND deleted_at IS NULL', inv.tournament_id);
  if (!t) return { slug: null, joined: null, problem: 'The tournament this link was for no longer exists.' };
  const slug = t.status === 'draft' ? null : t.slug; // drafts aren't visible to players yet
  if (!p) return { slug, joined: null, problem: `You're not in ${t.name}: your account has no player profile. Ask the organiser to add you.` };
  if (p.role === 'spectator') return { slug, joined: null, problem: `You're not in ${t.name}: spectators can't compete. Ask the organiser to make you a player.` };
  // An organiser's invitation counts as approval to join late, up to the cut-off.
  try {
    await addParticipant(db, inv.created_by, t, p.id, null, { requirePortrait: true });
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
    return { slug, joined: null, problem: `You're not in ${t.name} yet: ${e.message}` };
  }
  return { slug, joined: t.name, problem: null };
}

/** A member (rather than a newcomer) uses an invitation. */
async function memberUsesInvite(db: D1Database, inv: InviteRow, userId: string): Promise<InviteEntry> {
  if (inv.player_id) throw new HttpError(409, 'already_member', 'You already have an account. This link is for a new member, so it has not been used.');
  if (!inv.tournament_id) return { slug: null, joined: null, problem: null };
  const entry = await redeemInvite(db, inv, userId);
  // Nothing was gained, so don't use up a place on the link.
  if (entry.problem) await run(db, 'UPDATE invitations SET uses = MAX(0, uses - 1) WHERE id = ?', inv.id);
  await audit(db, inv.community_id, userId, 'invite.accept', 'invitation', inv.id, undefined, entry);
  return entry;
}

/** An existing member uses an invitation (e.g. a tournament invite) without creating another account. */
auth.post('/invite/accept', async (c) => {
  const u = requireUser(c);
  const b = await body(c, z.object({ token: z.string().min(20).max(100) }));
  const inv = await loadInvite(c.env.DB, b.token);
  if (inv.community_id !== u.communityId) throw new HttpError(400, 'invalid_invite', 'Invitation is for another community');
  return c.json({ ok: true, ...(await memberUsesInvite(c.env.DB, inv, u.id)) });
});

// ---- Discord OAuth2 ----
const STATE_COOKIE = 'oauth_state';

auth.get('/discord/start', async (c) => {
  // This is a page navigation, so problems must land on a page rather than as raw JSON.
  if (!discordConfigured(c.env)) return c.redirect(`/login?error=${encodeURIComponent('Discord sign-in is not set up on this site yet')}`);
  try {
    await rateLimit(c, 'discord-start', 60, 900);
  } catch {
    return c.redirect(`/login?error=${encodeURIComponent('Too many sign-in attempts. Wait a few minutes and try again.')}`);
  }
  const mode = c.req.query('mode') === 'link' ? 'link' : 'login';
  const invite = c.req.query('invite') ?? null;
  const gamesQ = c.req.query('games');
  const games = gamesQ === undefined ? null : gamesQ.split(',').filter(Boolean).slice(0, 50);
  // Only ever return to a page on this site.
  const nextQ = c.req.query('next') ?? '';
  const next = /^\/(?![/\\])/.test(nextQ) ? nextQ.slice(0, 300) : null;
  const u = c.get('user');
  if (mode === 'link' && !u) return c.redirect(`/login?next=/profile&error=${encodeURIComponent('Sign in before linking Discord')}`);
  const nonce = randomToken(16);
  const state = await issueToken(c.env.DB, 'oauth', { userId: u?.id ?? null, extra: { mode, invite, nonce, games, next } }, 10);
  setCookie(c, STATE_COOKIE, nonce, { httpOnly: true, secure: c.env.ENVIRONMENT !== 'development', sameSite: 'Lax', path: '/api/auth/discord', maxAge: 600 });
  const url = new URL(discordUrl(c.env, 'https://discord.com/oauth2/authorize'));
  url.searchParams.set('client_id', c.env.DISCORD_CLIENT_ID!);
  url.searchParams.set('response_type', 'code');
  // Email is only read (never stored) to stop a password member from making a second account by accident.
  url.searchParams.set('scope', (await hasLegacyMembers(c.env.DB)) ? 'identify email' : 'identify');
  url.searchParams.set('redirect_uri', `${c.env.APP_URL}/api/auth/discord/callback`);
  url.searchParams.set('state', state);
  url.searchParams.set('prompt', 'none');
  return c.redirect(url.toString());
});

auth.get('/discord/callback', async (c) => {
  // Someone already signed in never sees the login page, so show them the problem on their profile.
  const fail = (msg: string) => c.redirect(`${c.get('user') ? '/profile?problem=' : '/login?error='}${encodeURIComponent(msg)}`);
  try {
    const code = c.req.query('code');
    const state = c.req.query('state');
    if (!code || !state) return fail('Discord sign-in was cancelled');
    const t = await consumeToken(c.env.DB, state, 'oauth');
    const data = parseJson<{ mode: string; invite: string | null; nonce: string; games?: string[] | null; next?: string | null }>(t.data, { mode: 'login', invite: null, nonce: '' });
    const cookieNonce = getCookie(c, STATE_COOKIE);
    deleteCookie(c, STATE_COOKIE, { path: '/api/auth/discord' });
    if (!cookieNonce || !timingSafeEqual(cookieNonce, data.nonce)) return fail('Sign-in session mismatch — please try again');
    const tokRes = await fetch(discordUrl(c.env, 'https://discord.com/api/oauth2/token'), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: c.env.DISCORD_CLIENT_ID!, client_secret: c.env.DISCORD_CLIENT_SECRET!, grant_type: 'authorization_code', code, redirect_uri: `${c.env.APP_URL}/api/auth/discord/callback` }),
    });
    if (!tokRes.ok) return fail('Discord did not accept the sign-in');
    const tok = (await tokRes.json()) as { access_token: string };
    const meRes = await fetch(discordUrl(c.env, 'https://discord.com/api/users/@me'), { headers: { authorization: `Bearer ${tok.access_token}` } });
    if (!meRes.ok) return fail('Could not read your Discord profile');
    const me = (await meRes.json()) as { id: string; username: string; global_name?: string; email?: string; verified?: boolean; avatar?: string };
    const avatar = me.avatar ? `https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.png?size=256` : null;
    const existing = await first<{ user_id: string; status: string }>(c.env.DB, "SELECT ai.user_id, u.status FROM auth_identities ai JOIN users u ON u.id = ai.user_id WHERE ai.provider = 'discord' AND ai.provider_user_id = ?", me.id);
    const email = me.email && me.verified ? me.email.toLowerCase() : null;
    const current = c.get('user');
    if (data.mode === 'link') {
      // Proof of control of both identities: active session (bound to the state) + Discord OAuth.
      if (!current || current.id !== t.user_id) return fail('Please sign in again before linking');
      if (existing && existing.user_id !== current.id) return fail('That Discord account is linked to another member');
      if (!existing)
        await run(c.env.DB, 'INSERT INTO auth_identities (id,user_id,provider,provider_user_id,provider_username,provider_email,provider_email_verified,avatar_url) VALUES (?,?,?,?,?,?,?,?)', newId('ai_'), current.id, 'discord', me.id, me.global_name ?? me.username, null, 0, avatar);
      await autoImportDiscordAvatar(c.env, current.id);
      return c.redirect('/profile?linked=discord');
    }
    if (existing) {
      if (existing.status !== 'active') return fail(SUSPENDED);
      // Keep the stored Discord avatar link current, and fill a missing site avatar from it.
      await run(c.env.DB, "UPDATE auth_identities SET avatar_url = ?, provider_username = ? WHERE provider = 'discord' AND provider_user_id = ?", avatar, me.global_name ?? me.username, me.id);
      await autoImportDiscordAvatar(c.env, existing.user_id);
      await createSession(c, existing.user_id);
      if (data.invite) {
        // A member opened an invitation while signed out: use it, rather than dropping it.
        const entry = await loadInvite(c.env.DB, data.invite)
          .then((inv) => memberUsesInvite(c.env.DB, inv, existing.user_id))
          .catch((e) => {
            if (!(e instanceof HttpError)) throw e;
            return { slug: null, joined: null, problem: e.message };
          });
        if (entry.problem) return c.redirect(`/dashboard?problem=${encodeURIComponent(entry.problem)}`);
        if (entry.slug) return c.redirect(`/t/${entry.slug}`);
        if (entry.joined) return c.redirect(`/dashboard?joined=${encodeURIComponent(entry.joined)}`);
      }
      return c.redirect(data.next ?? '/dashboard');
    }
    if (data.invite) {
      const inv = await loadInvite(c.env.DB, data.invite);
      // A member who signs in with a password would otherwise end up with two accounts.
      if (email && (await first(c.env.DB, "SELECT 1 FROM users WHERE email = ? AND status != 'deleted'", email)))
        return fail('You already have an account here. Sign in below with your password, then press Link Discord. After that, Discord signs you in.');
      if (inv.player_id && !(await first(c.env.DB, 'SELECT 1 FROM players WHERE id = ? AND user_id IS NULL', inv.player_id))) return fail(CLAIMED);
      const userId = newId('u_');
      const stmts = [
        c.env.DB.prepare('INSERT INTO users (id, community_id, role) VALUES (?,?,?)').bind(userId, inv.community_id, inv.role === 'owner' ? 'admin' : inv.role),
        c.env.DB.prepare('INSERT INTO auth_identities (id,user_id,provider,provider_user_id,provider_username,provider_email,provider_email_verified,avatar_url) VALUES (?,?,?,?,?,?,?,?)').bind(newId('ai_'), userId, 'discord', me.id, me.global_name ?? me.username, null, 0, avatar),
        c.env.DB.prepare('INSERT INTO notification_preferences (user_id) VALUES (?)').bind(userId),
      ];
      if (inv.player_id) stmts.push(c.env.DB.prepare('UPDATE players SET user_id = ? WHERE id = ? AND user_id IS NULL').bind(userId, inv.player_id));
      else stmts.push(c.env.DB.prepare('INSERT INTO players (id, community_id, user_id, display_name) VALUES (?,?,?,?)').bind(newId('p_'), inv.community_id, userId, (me.global_name ?? me.username).slice(0, 40)));
      await c.env.DB.batch(stmts);
      await saveGames(c.env.DB, inv.community_id, userId, data.games);
      // Before the invitation: entering a tournament needs a picture, and this is usually it.
      await autoImportDiscordAvatar(c.env, userId);
      const entry = await redeemInvite(c.env.DB, inv, userId);
      await audit(c.env.DB, inv.community_id, userId, 'invite.redeem', 'invitation', inv.id, undefined, entry);
      await createSession(c, userId);
      return c.redirect(`/profile?welcome=1${entry.problem ? `&problem=${encodeURIComponent(entry.problem)}` : ''}${entry.joined ? `&joined=${encodeURIComponent(entry.joined)}` : ''}`);
    }
    return fail('That Discord account is not a member yet. New here? Open the invitation link the organiser sent you. Already a member with a password? Sign in with it below, then press Link Discord.');
  } catch (e) {
    if (!(e instanceof HttpError)) logError('discord callback', e);
    return fail(e instanceof HttpError ? e.message : 'Discord sign-in failed on our side. Please try again.');
  }
});

auth.delete('/discord', async (c) => {
  const u = requireUser(c);
  const pw = await first<{ password_hash: string | null }>(c.env.DB, 'SELECT password_hash FROM users WHERE id = ?', u.id);
  if (!pw?.password_hash) throw new HttpError(400, 'last_login', 'Set a password before unlinking Discord, or you will be locked out');
  await run(c.env.DB, "DELETE FROM auth_identities WHERE user_id = ? AND provider = 'discord'", u.id);
  return c.json({ ok: true });
});
