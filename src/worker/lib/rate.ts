import type { Context } from 'hono';
import type { AppEnv } from '../env';
import { HttpError } from './util';

/**
 * Fixed-window rate limiter stored in D1. Small community scale; cheap and good enough
 * against brute force and accidental floods. Cloudflare WAF rate limiting can be layered on top.
 */
export async function rateLimit(c: Context<AppEnv>, action: string, limit: number, windowSec: number, key?: string): Promise<void> {
  const who = key ?? c.req.header('cf-connecting-ip') ?? 'local';
  const bucket = `${action}:${who}`;
  const now = Math.floor(Date.now() / 1000);
  const win = now - (now % windowSec);
  const row = await c.env.DB.prepare(
    `INSERT INTO rate_limits (bucket,count,window_start) VALUES (?,1,?)
     ON CONFLICT(bucket) DO UPDATE SET
       count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END,
       window_start = excluded.window_start
     RETURNING count`,
  )
    .bind(bucket, win)
    .first<{ count: number }>();
  if (row && row.count > limit) throw new HttpError(429, 'rate_limited', 'Too many requests — please wait a moment and try again.');
}
