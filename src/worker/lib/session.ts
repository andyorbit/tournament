import type { Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { AppEnv, Role, SessionUser } from '../env';
import { randomToken, sha256Hex } from './crypto';
import { first, run } from './util';

const COOKIE = '__Host-session';
const DEV_COOKIE = 'session';
const TTL_DAYS = 30;
const ROTATE_AFTER_MS = 24 * 3600 * 1000;

const cookieName = (c: Context<AppEnv>) => (c.env.ENVIRONMENT === 'development' ? DEV_COOKIE : COOKIE);

export async function createSession(c: Context<AppEnv>, userId: string): Promise<void> {
  const token = randomToken(32);
  const id = await sha256Hex(token);
  const now = new Date();
  const exp = new Date(now.getTime() + TTL_DAYS * 86400_000);
  await run(c.env.DB, 'INSERT INTO sessions (id,user_id,created_at,last_seen_at,expires_at,user_agent) VALUES (?,?,?,?,?,?)', id, userId, now.toISOString(), now.toISOString(), exp.toISOString(), (c.req.header('user-agent') ?? '').slice(0, 200));
  setCookie(c, cookieName(c), token, {
    httpOnly: true,
    secure: c.env.ENVIRONMENT !== 'development',
    sameSite: 'Lax',
    path: '/',
    maxAge: TTL_DAYS * 86400,
  });
}

interface Row {
  sid: string;
  created_at: string;
  expires_at: string;
  id: string;
  community_id: string;
  role: Role;
  email: string | null;
  email_verified_at: string | null;
  timezone: string;
  status: string;
  player_id: string | null;
  display_name: string | null;
}

export async function loadSession(c: Context<AppEnv>): Promise<SessionUser | null> {
  const token = getCookie(c, cookieName(c));
  if (!token || token.length > 100) return null;
  const sid = await sha256Hex(token);
  const r = await first<Row>(
    c.env.DB,
    `SELECT s.id sid, s.created_at, s.expires_at, u.id, u.community_id, u.role, u.email, u.email_verified_at, u.timezone, u.status,
            p.id player_id, p.display_name
       FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN players p ON p.user_id = u.id
      WHERE s.id = ?`,
    sid,
  );
  if (!r || r.status !== 'active' || r.expires_at < new Date().toISOString()) {
    if (r) await run(c.env.DB, 'DELETE FROM sessions WHERE id = ?', sid);
    return null;
  }
  // Rotate long-lived session tokens daily.
  if (Date.now() - Date.parse(r.created_at) > ROTATE_AFTER_MS && c.req.method !== 'GET') {
    await run(c.env.DB, 'DELETE FROM sessions WHERE id = ?', sid);
    await createSession(c, r.id);
  } else {
    await run(c.env.DB, 'UPDATE sessions SET last_seen_at = ? WHERE id = ?', new Date().toISOString(), sid);
  }
  return {
    id: r.id,
    communityId: r.community_id,
    role: r.role,
    email: r.email,
    emailVerified: !!r.email_verified_at,
    timezone: r.timezone,
    playerId: r.player_id,
    displayName: r.display_name ?? 'Player',
    sessionId: sid,
  };
}

export async function destroySession(c: Context<AppEnv>): Promise<void> {
  const token = getCookie(c, cookieName(c));
  if (token) await run(c.env.DB, 'DELETE FROM sessions WHERE id = ?', await sha256Hex(token));
  deleteCookie(c, cookieName(c), { path: '/', secure: c.env.ENVIRONMENT !== 'development' });
}
