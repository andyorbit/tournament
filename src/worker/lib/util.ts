import type { Context } from 'hono';
import type { z } from 'zod';
import type { AppEnv, Role, SessionUser } from '../env';

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const nowIso = () => new Date().toISOString();

export function newId(prefix = ''): string {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return prefix + [...b].map((x) => x.toString(36).padStart(2, '0')).join('').slice(0, 20);
}

export function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/[\s_]+/g, '-')
      .replace(/-+/g, '-')
      .slice(0, 60) || 'item'
  );
}

export async function body<T extends z.ZodType>(c: Context<AppEnv>, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new HttpError(400, 'bad_json', 'Request body must be JSON');
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw new HttpError(400, 'validation', 'Some fields are invalid', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  return r.data;
}

export const ROLE_RANK: Record<Role, number> = { spectator: 0, player: 1, moderator: 2, admin: 3, owner: 4 };

export function requireUser(c: Context<AppEnv>): SessionUser {
  const u = c.get('user');
  if (!u) throw new HttpError(401, 'unauthenticated', 'Please sign in');
  return u;
}

export function requireRole(c: Context<AppEnv>, role: Role): SessionUser {
  const u = requireUser(c);
  if (ROLE_RANK[u.role] < ROLE_RANK[role]) throw new HttpError(403, 'forbidden', 'You do not have permission to do that');
  return u;
}

export const hasRole = (u: SessionUser | null, role: Role) => !!u && ROLE_RANK[u.role] >= ROLE_RANK[role];

export function parseJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

export async function first<T>(db: D1Database, sql: string, ...args: unknown[]): Promise<T | null> {
  return (await db.prepare(sql).bind(...args).first<T>()) ?? null;
}

export async function all<T>(db: D1Database, sql: string, ...args: unknown[]): Promise<T[]> {
  return (await db.prepare(sql).bind(...args).all<T>()).results;
}

export async function run(db: D1Database, sql: string, ...args: unknown[]) {
  return db.prepare(sql).bind(...args).run();
}

/** Logs without secrets: strips anything that looks like a token or email. */
export function logError(where: string, err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ level: 'error', where, msg: msg.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '<email>').replace(/[A-Za-z0-9_-]{32,}/g, '<redacted>') }));
}
