// Integration tests against a running local Worker seeded with demo data:
//   npx wrangler dev --var ENVIRONMENT:development --var APP_URL:http://localhost:8787
//   curl -X POST -H "Origin: http://localhost:8787" http://localhost:8787/api/dev/seed
//   API_BASE=http://localhost:8787 npx vitest run tests/api.integration.test.ts
// Skipped automatically when API_BASE is not set.
import { beforeAll, describe, expect, it } from 'vitest';

const BASE = process.env.API_BASE;
const d = BASE ? describe : describe.skip;

class Client {
  cookie = '';
  async req(path: string, opts: { method?: string; body?: unknown; raw?: BodyInit; headers?: Record<string, string>; origin?: string | null } = {}) {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (this.cookie) headers.cookie = this.cookie;
    if (opts.origin !== null) headers.origin = opts.origin ?? BASE!;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(BASE + path, { method: opts.method ?? (opts.body !== undefined || opts.raw ? 'POST' : 'GET'), headers, body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined), redirect: 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not json */
    }
    return { status: res.status, json, text, headers: res.headers };
  }
  async login(email: string) {
    const r = await this.req('/api/auth/login', { body: { email, password: 'crucible-demo-pass' } });
    expect(r.status).toBe(200);
    return this;
  }
}

d('API security & workflows', () => {
  const anon = new Client();
  const admin = new Client();
  const p1 = new Client();
  const p2 = new Client();
  let live: any;
  let p1Pid: string;
  beforeAll(async () => {
    await admin.login('admin@example.test');
    await p1.login('player1@example.test');
    await p2.login('player2@example.test');
    const list = (await admin.req('/api/tournaments')).json.tournaments;
    live = (await admin.req(`/api/tournaments/${list.find((t: any) => t.status === 'active' && !t.isSandbox).slug}`)).json;
    p1Pid = (await p1.req('/api/auth/me')).json.user.playerId;
  });

  it('rejects unauthenticated access in a private community', async () => {
    expect((await anon.req('/api/tournaments')).status).toBe(401);
    expect((await anon.req('/api/players')).status).toBe(401);
    expect((await anon.req('/api/me/dashboard')).status).toBe(401);
  });

  it('blocks cross-site state changes (CSRF)', async () => {
    expect((await p1.req('/api/posts', { body: { body: 'x' }, origin: 'https://evil.example' })).status).toBe(403);
    expect((await p1.req('/api/posts', { body: { body: 'x' }, origin: null })).status).toBe(403);
  });

  it('does not reveal whether an account exists', async () => {
    const a = await anon.req('/api/auth/login', { body: { email: 'player1@example.test', password: 'wrong-password' } });
    const b = await anon.req('/api/auth/login', { body: { email: 'nobody@example.test', password: 'wrong-password' } });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.json.message).toBe(b.json.message);
  });

  it('enforces role boundaries on admin endpoints', async () => {
    expect((await p1.req('/api/admin/users')).status).toBe(403);
    expect((await p1.req('/api/admin/invitations', { body: { role: 'admin' } })).status).toBe(403);
    expect((await p1.req(`/api/tournaments/${live.tournament.id}/reset`, { body: { confirmName: live.tournament.name } })).status).toBe(403);
    expect((await p1.req('/api/site/theme', { method: 'PUT', body: { primary: '#ff0000' } })).status).toBe(403);
  });

  it('prevents a player from reporting or editing someone else’s match', async () => {
    const pids = new Map(live.participants.map((p: any) => [p.id, p.player_id]));
    const other = live.matches.find((m: any) => m.status !== 'completed' && m.participant_a && pids.get(m.participant_a) !== p1Pid && pids.get(m.participant_b) !== p1Pid);
    const r = await p1.req(`/api/matches/${other.id}/result`, { body: { outcome: 'a_win', expectedVersion: other.version, idempotencyKey: crypto.randomUUID() } });
    expect(r.status).toBe(403);
    expect((await p1.req(`/api/matches/${other.id}/meta`, { method: 'PUT', body: { title: 'hijack' } })).status).toBe(403);
    expect((await p1.req('/api/uploads', { body: { filename: 'a.png', size: 10, mime: 'image/png', entityType: 'match', entityId: other.id, role: 'gallery' } })).status).toBe(403);
  });

  it('keeps private emails out of player data', async () => {
    const r = await p2.req(`/api/players/${p1Pid}`);
    expect(r.status).toBe(200);
    expect(r.text).not.toContain('@example.test');
    const t = await p2.req(`/api/tournaments/${live.tournament.slug}`);
    expect(t.text).not.toContain('@example.test');
    expect(t.text).not.toContain('webhooks');
  });

  it('reports a result: standings update, idempotent, stale-write protected', async () => {
    const mine = live.matches.find((m: any) => m.status !== 'completed' && m.status !== 'in_progress' && live.participants.some((p: any) => p.player_id === p1Pid && (p.id === m.participant_a || p.id === m.participant_b)));
    const myPart = live.participants.find((p: any) => p.player_id === p1Pid);
    const before = live.standings.rows.find((r: any) => r.participantId === myPart.id);
    const key = crypto.randomUUID();
    const outcome = mine.participant_a === myPart.id ? 'a_win' : 'b_win';
    const r1 = await p1.req(`/api/matches/${mine.id}/result`, { body: { outcome, expectedVersion: mine.version, idempotencyKey: key } });
    expect(r1.status).toBe(200);
    const r2 = await p1.req(`/api/matches/${mine.id}/result`, { body: { outcome, expectedVersion: mine.version, idempotencyKey: key } });
    expect(r2.json.duplicate).toBe(true);
    const stale = await p1.req(`/api/matches/${mine.id}/result`, { body: { outcome: 'draw', expectedVersion: mine.version, idempotencyKey: crypto.randomUUID() } });
    expect(stale.status).toBe(409);
    expect(stale.json.details.current.outcome).toBe(outcome);
    const after = (await p1.req(`/api/tournaments/${live.tournament.slug}`)).json.standings.rows.find((r: any) => r.participantId === myPart.id);
    expect(after.points).toBe(before.points + 3);
    expect(after.played).toBe(before.played + 1);
  });

  it('rejects invalid invitations and tokens', async () => {
    expect((await anon.req('/api/auth/invite/inspect', { body: { token: 'x'.repeat(32) } })).status).toBe(400);
    expect((await anon.req('/api/auth/magic/consume', { body: { token: 'y'.repeat(43) } })).status).toBe(400);
  });

  it('issues single-use invitations that create accounts', async () => {
    const inv = await admin.req('/api/admin/invitations', { body: { role: 'spectator', days: 1, maxUses: 1 } });
    const token = inv.json.url.split('/invite/')[1];
    const n = new Client();
    const email = `spec-${Date.now()}@example.test`;
    expect((await n.req('/api/auth/invite/redeem', { body: { token, displayName: 'Watcher', email, password: 'a-long-password' } })).status).toBe(200);
    expect((await new Client().req('/api/auth/invite/redeem', { body: { token, displayName: 'Again', email: `x${email}`, password: 'a-long-password' } })).status).toBe(400);
    // spectators cannot upload or post battle notes
    expect((await n.req('/api/posts', { body: { body: 'hi' } })).status).toBe(403);
  });

  it('validates uploads: size, type and real content', async () => {
    const m = live.matches.find((x: any) => live.participants.some((p: any) => p.player_id === p1Pid && (p.id === x.participant_a || p.id === x.participant_b)));
    expect((await p1.req('/api/uploads', { body: { filename: 'x.svg', size: 100, mime: 'image/svg+xml', entityType: 'match', entityId: m.id, role: 'gallery' } })).status).toBe(400);
    expect((await p1.req('/api/uploads', { body: { filename: 'big.png', size: 500e6, mime: 'image/png', entityType: 'match', entityId: m.id, role: 'gallery' } })).status).toBe(413);
    const fake = new TextEncoder().encode('<html><script>alert(1)</script></html>');
    const r = await p1.req('/api/uploads', { body: { filename: 'pic.png', size: fake.length, mime: 'image/png', entityType: 'match', entityId: m.id, role: 'gallery' } });
    expect(r.status).toBe(200);
    const put = await p1.req(r.json.uploadUrl, { method: 'PUT', raw: fake, headers: { 'content-type': 'image/png' } });
    expect(put.status).toBe(400);
    expect(put.json.error).toBe('content_mismatch');
    // another user cannot touch someone else's pending upload
    const r2 = await p1.req('/api/uploads', { body: { filename: 'a.png', size: 8, mime: 'image/png', entityType: 'match', entityId: m.id, role: 'gallery' } });
    expect((await p2.req(r2.json.uploadUrl, { method: 'PUT', raw: new Uint8Array(8), headers: { 'content-type': 'image/png' } })).status).toBe(404);
  });

  it('keeps private media private', async () => {
    const lib = await admin.req('/api/media?category=image');
    const id = lib.json.media.find((x: any) => x.refs > 0)?.id ?? lib.json.media[0].id;
    expect((await anon.req(`/media/${id}/thumb`)).status).toBe(401);
    const ok = await p1.req(`/media/${id}/thumb`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    expect(ok.headers.get('cache-control')).toContain('private');
  });

  it('schedules reminders, then cancels them when the match is completed', async () => {
    const m = live.matches.find((x: any) => ['pending', 'scheduled'].includes(x.status) && x.participant_a);
    const at = new Date(Date.now() + 3 * 86400_000).toISOString();
    expect((await admin.req(`/api/matches/${m.id}/schedule`, { body: { at, confirmed: true, override: true } })).status).toBe(200);
    const pending = (await admin.req('/api/admin/deliveries?status=pending')).json.deliveries.filter((x: any) => x.match_id === m.id && x.trigger === 'match_upcoming');
    expect(pending.length).toBeGreaterThan(0);
    const fresh = (await admin.req(`/api/matches/${m.id}`)).json.match;
    await admin.req(`/api/matches/${m.id}/result`, { body: { outcome: 'draw', expectedVersion: fresh.version, idempotencyKey: crypto.randomUUID() } });
    const still = (await admin.req('/api/admin/deliveries?status=pending')).json.deliveries.filter((x: any) => x.match_id === m.id && x.trigger === 'match_upcoming');
    expect(still.length).toBe(0);
  });

  it('prevents double-booking a player', async () => {
    const t = (await admin.req(`/api/tournaments/${live.tournament.slug}`)).json;
    const open = t.matches.filter((x: any) => ['pending', 'scheduled'].includes(x.status) && x.participant_a);
    const a = open[0];
    const b = open.find((x: any) => x.id !== a.id && [x.participant_a, x.participant_b].some((p: string) => p === a.participant_a || p === a.participant_b));
    if (!b) return;
    const at = new Date(Date.now() + 9 * 86400_000).toISOString();
    expect((await admin.req(`/api/matches/${a.id}/schedule`, { body: { at, confirmed: true, override: true } })).status).toBe(200);
    const clash = await admin.req(`/api/matches/${b.id}/schedule`, { body: { at, confirmed: true } });
    expect(clash.status).toBe(409);
    expect(clash.json.details.canOverride).toBe(true);
  });

  it('isolates sandbox simulations from notifications', async () => {
    const dup = await admin.req(`/api/tournaments/${live.tournament.id}/duplicate`, { body: { name: 'Sim test', copy: { participants: true, rules: true }, sandbox: true } });
    const sid = dup.json.tournament.id;
    await admin.req(`/api/tournaments/${sid}/generate-league`, { body: {} });
    const sd = (await admin.req(`/api/tournaments/${sid}`)).json;
    await admin.req(`/api/matches/${sd.matches[0].id}/schedule`, { body: { at: new Date(Date.now() + 86400_000).toISOString(), confirmed: true, override: true } });
    const del = (await admin.req('/api/admin/deliveries')).json.deliveries.filter((x: any) => x.match_id === sd.matches[0].id);
    expect(del.length).toBe(0);
    expect((await admin.req(`/api/tournaments/${sid}`, { method: 'DELETE' })).status).toBe(200);
  });

  it('exports tournaments with a schema version and without secrets', async () => {
    const r = await admin.req(`/api/tournaments/${live.tournament.id}/export/json`);
    expect(r.json.schemaVersion).toBe(1);
    expect(r.text).not.toContain('password');
    expect(r.text).not.toMatch(/webhooks\/\d+/);
    expect((await p1.req(`/api/tournaments/${live.tournament.id}/export/json`)).status).toBe(403);
  });

  it('serves the calendar feed only with a valid private token', async () => {
    expect((await anon.req('/cal/' + 'z'.repeat(32) + '.ics')).status).toBe(404);
    const url = (await p1.req('/api/me/calendar-token', { body: {} })).json.url as string;
    const ics = await anon.req(new URL(url).pathname);
    expect(ics.status).toBe(200);
    expect(ics.text).toContain('BEGIN:VCALENDAR');
  });

  it('sets security headers', async () => {
    const r = await p1.req('/api/health');
    expect(r.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(r.headers.get('x-frame-options')).toBe('DENY');
  });
});
