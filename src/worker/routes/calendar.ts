import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { all, first } from '../lib/util';
import { sha256Hex } from '../lib/crypto';

export const calendar = new Hono<AppEnv>();

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const dt = (iso: string) => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** RFC 5545 event. Stable UID + SEQUENCE so changed fixtures update in place in calendar apps. */
export function icsEvent(e: { uid: string; sequence: number; start: string; minutes: number; title: string; url: string; location: string; cancelled?: boolean }) {
  const end = new Date(Date.parse(e.start) + e.minutes * 60000).toISOString();
  return [
    'BEGIN:VEVENT',
    `UID:${e.uid}@tournament`,
    `SEQUENCE:${e.sequence}`,
    `DTSTAMP:${dt(new Date().toISOString())}`,
    `DTSTART:${dt(e.start)}`,
    `DTEND:${dt(end)}`,
    `SUMMARY:${esc(e.title)}`,
    `LOCATION:${esc(e.location)}`,
    `URL:${e.url}`,
    `DESCRIPTION:${esc(e.url)}`,
    `STATUS:${e.cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
    'END:VEVENT',
  ].join('\r\n');
}

export const icsWrap = (events: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Crucible//Tournament//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:My matches', ...events, 'END:VCALENDAR'].join('\r\n');

/** Private subscribable feed. The token is stored hashed and can be regenerated from the profile. */
calendar.get('/:file', async (c) => {
  const token = c.req.param('file').replace(/\.ics$/, '');
  if (token.length < 20 || token.length > 64) return c.text('Not found', 404);
  const u = await first<{ id: string }>(c.env.DB, "SELECT id FROM users WHERE calendar_token_hash = ? AND status = 'active'", await sha256Hex(token));
  if (!u) return c.text('Not found', 404);
  const rows = await all<{ id: string; scheduled_at: string; calendar_sequence: number; status: string; room: string | null; tname: string; na: string; nb: string }>(
    c.env.DB,
    `SELECT m.id, m.scheduled_at, m.calendar_sequence, m.status, m.room, t.name tname, p1.display_name na, p2.display_name nb
       FROM matches m JOIN tournaments t ON t.id = m.tournament_id AND t.deleted_at IS NULL AND t.is_sandbox = 0
       JOIN participants x ON x.id = m.participant_a JOIN participants y ON y.id = m.participant_b JOIN players p1 ON p1.id = x.player_id JOIN players p2 ON p2.id = y.player_id
      WHERE m.scheduled_at IS NOT NULL AND EXISTS (SELECT 1 FROM players p WHERE p.user_id = ? AND (p.id IN (p1.id, p2.id) OR p.id IN (SELECT tm.player_id FROM team_members tm WHERE tm.team_id IN (p1.team_id, p2.team_id)))) AND m.scheduled_at > ?`,
    u.id,
    new Date(Date.now() - 30 * 86400_000).toISOString(),
  );
  const events = rows.map((r) => icsEvent({ uid: r.id, sequence: r.calendar_sequence, start: r.scheduled_at, minutes: 45, title: `${r.na} vs ${r.nb} — ${r.tname}`, url: `${c.env.APP_URL}/matches/${r.id}`, location: r.room ?? '', cancelled: r.status === 'cancelled' }));
  return new Response(icsWrap(events), { headers: { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'private, max-age=300' } });
});
