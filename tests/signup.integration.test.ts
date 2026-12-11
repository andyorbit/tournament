// Sign-up, invitations and opt-in, end to end, against a stand-in Discord server (started here).
//   npx wrangler dev --var ENVIRONMENT:development --var APP_URL:http://localhost:8787 \
//     --var DISCORD_CLIENT_ID:x --var DISCORD_CLIENT_SECRET:x --var DISCORD_API:http://localhost:8799
//   curl -X POST -H "Origin: http://localhost:8787" http://localhost:8787/api/dev/seed
//   SIGNUP_BASE=http://localhost:8787 npx vitest run tests/signup.integration.test.ts
// Skipped automatically when SIGNUP_BASE is not set.
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildFormat } from '../src/shared/formats';

const BASE = process.env.SIGNUP_BASE!;
const d = BASE ? describe : describe.skip;
const run = Date.now();

// ---- Stand-in Discord: the OAuth "code" is the Discord user's id.
const emails: Record<string, string> = {};
const posts: any[] = [];
let failWebhooks = false;
let server: Server;

class Client {
  jar = new Map<string, string>();
  async req(path: string, opts: { method?: string; body?: unknown } = {}) {
    const headers: Record<string, string> = { origin: BASE };
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(BASE + path, { method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'), headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [k, ...v] = c.split(';')[0].split('=');
      if (v.join('=')) this.jar.set(k, v.join('='));
      else this.jar.delete(k);
    }
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not json */
    }
    return { status: res.status, json, location: decodeURIComponent(res.headers.get('location') ?? '') };
  }
  /** The whole Discord round trip. Returns where the site sends the person afterwards. */
  async discord(id: string, query = 'mode=login') {
    const start = await this.req(`/api/auth/discord/start?${query}`);
    const state = new URL(start.location).searchParams.get('state')!;
    return (await this.req(`/api/auth/discord/callback?code=${id}&state=${state}`)).location;
  }
  /** Uploads a tiny profile picture through the real pipeline. */
  async portrait() {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const up = await this.req('/api/uploads', { body: { filename: 'me.png', size: png.length, mime: 'image/png', entityType: 'player', entityId: (await this.me()).playerId, role: 'avatar' } });
    expect(up.status, JSON.stringify(up.json)).toBe(200);
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    expect((await fetch(BASE + up.json.uploadUrl, { method: 'PUT', headers: { origin: BASE, cookie, 'content-type': 'image/png' }, body: png })).status).toBe(200);
    expect((await this.req(`${up.json.uploadUrl}/complete`, { body: {} })).status).toBe(200);
  }
  async me() {
    return (await this.req('/api/auth/me')).json.user;
  }
}

d('Discord sign-up, invitations and opt-in', () => {
  const admin = new Client();
  let game: string;
  const invite = async (b: object) => {
    const r = await admin.req('/api/admin/invitations', { body: { role: 'player', ...b } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    return { id: r.json.id as string, token: r.json.url.split('/invite/')[1] as string };
  };
  const tournament = async (name: string, o: { teamSize?: number; max?: number; status?: string; webhook?: boolean } = {}) => {
    const config: any = buildFormat('league', { n: 4, encounters: 1, bestOf: 1, finalBestOf: 1, teamSize: o.teamSize ?? 1, flat: true } as never);
    config.maxParticipants = o.max ?? 8;
    const r = await admin.req('/api/tournaments', { body: { gameId: game, name: `${name} ${run}`, config, participants: [], status: o.status ?? 'registration_open' } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const t = r.json.tournament as { id: string; slug: string };
    if (o.webhook) expect((await admin.req(`/api/tournaments/${t.id}`, { method: 'PUT', body: { discord: { announceWebhook: 'https://discord.com/api/webhooks/123/abc' } } })).status).toBe(200);
    return t;
  };
  const detail = async (id: string, c: Client = admin) => (await c.req(`/api/tournaments/${id}`)).json;
  const entry = async (id: string, pid: string) => (await detail(id)).participants.find((p: any) => p.player_id === pid && p.status === 'active');
  const signUp = async (id: string, extra = '', picture = true) => {
    const c = new Client();
    const { token } = await invite({ days: 1, maxUses: 1 });
    expect(await c.discord(id, `mode=login&invite=${token}${extra}`)).toContain('/profile?welcome=1');
    if (picture) await c.portrait();
    return c;
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (x) => (body += x));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.url!.startsWith('/api/oauth2/token')) return res.end(JSON.stringify({ access_token: new URLSearchParams(body).get('code') }));
        if (req.url!.startsWith('/api/users/@me')) {
          const id = req.headers.authorization!.slice(7);
          return res.end(JSON.stringify({ id, username: `user${id}`, email: emails[id], verified: !!emails[id] }));
        }
        if (failWebhooks) res.statusCode = 404;
        else posts.push(JSON.parse(body));
        res.end('{}');
      });
    }).listen(8799);
    expect((await admin.req('/api/auth/login', { body: { email: 'admin@example.test', password: 'crucible-demo-pass' } })).status).toBe(200);
    game = (await admin.req('/api/games')).json.games[0].id;
  });
  afterAll(() => void server.close());

  it('0 uses and 0 days means unlimited and never expiring', async () => {
    const inv = await invite({ days: 0, maxUses: 0 });
    const row = (await admin.req('/api/admin/invitations')).json.invitations.find((i: any) => i.id === inv.id);
    expect(row.max_uses).toBe(0);
    expect(row.expires_at.startsWith('9999')).toBe(true);
    for (const n of [1, 2, 3]) expect(await new Client().discord(`${run}0${n}`, `mode=login&invite=${inv.token}`)).toContain('/profile?welcome=1');
    await admin.req(`/api/admin/invitations/${inv.id}`, { method: 'DELETE' });
    expect(await new Client().discord(`${run}04`, `mode=login&invite=${inv.token}`)).toContain('withdrawn');
  });

  it('limited links still run out, and say so', async () => {
    const inv = await invite({ days: 1, maxUses: 1 });
    await new Client().discord(`${run}05`, `mode=login&invite=${inv.token}`);
    expect(await new Client().discord(`${run}06`, `mode=login&invite=${inv.token}`)).toContain('/login?error=This invitation has already been used');
  });

  it('never allows unlimited staff links', async () => {
    expect((await admin.req('/api/admin/invitations', { body: { role: 'moderator', days: 0, maxUses: 0 } })).status).toBe(400);
  });

  it('a link without a tournament signs people up, with the games they chose', async () => {
    const c = await signUp(`${run}10`, `&games=${game},made-up-game`);
    const me = await c.me();
    expect(me.displayName).toBe(`user${run}10`);
    expect((await c.req(`/api/players/${me.playerId}`)).json.player.favourite_games).toEqual([game]);
    const inv = await invite({ days: 1, maxUses: 5 });
    expect((await c.req('/api/auth/invite/accept', { body: { token: inv.token } })).json.problem).toBeNull();
  });

  it('email sign-up routes are gone', async () => {
    for (const p of ['/api/auth/invite/redeem', '/api/auth/magic', '/api/auth/verify-email/request']) expect((await new Client().req(p, { body: {} })).status).toBe(404);
  });

  it('a tournament link enters the person, and explains when it cannot', async () => {
    const t = await tournament('Link', { max: 8 });
    const inv = await invite({ days: 1, maxUses: 5, tournamentId: t.id });
    const a = new Client();
    // The stand-in Discord has no avatars, so a newcomer gets an account but is told to add a picture.
    expect(await a.discord(`${run}20`, `mode=login&invite=${inv.token}`)).toContain('need a profile picture');
    expect(await entry(t.id, (await a.me()).playerId)).toBeFalsy();
    await a.portrait();
    expect((await a.req('/api/auth/invite/accept', { body: { token: inv.token } })).json.joined).toContain('Link');
    expect(await entry(t.id, (await a.me()).playerId)).toBeTruthy();
    await admin.req(`/api/tournaments/${t.id}`, { method: 'PUT', body: { status: 'cancelled' } });
    const b = new Client();
    const loc = await b.discord(`${run}21`, `mode=login&invite=${inv.token}`);
    expect(loc).toContain('welcome=1');
    expect(loc).toContain("You're not in Link");
    expect(loc).toContain('cancelled');
    // An existing member is refused out loud too, without using up the link.
    const c = await signUp(`${run}22`);
    expect((await c.req('/api/auth/invite/accept', { body: { token: inv.token } })).json.problem).toContain('cancelled');
    expect((await admin.req('/api/admin/invitations')).json.invitations.find((i: any) => i.id === inv.id).uses).toBe(3);
  });

  it('a signed-out member who opens a tournament link is entered, not just signed in', async () => {
    const t = await tournament('Return');
    const c = await signUp(`${run}23`);
    const inv = await invite({ days: 1, maxUses: 1, tournamentId: t.id });
    const fresh = new Client();
    expect(await fresh.discord(`${run}23`, `mode=login&invite=${inv.token}`)).toBe(`/t/${t.slug}`);
    expect(await entry(t.id, (await c.me()).playerId)).toBeTruthy();
  });

  it('a password member is told to link instead of getting a second account', async () => {
    emails[`${run}30`] = 'player1@example.test';
    const inv = await invite({ days: 1, maxUses: 1 });
    expect(await new Client().discord(`${run}30`, `mode=login&invite=${inv.token}`)).toContain('already have an account');
    const c = new Client();
    await c.req('/api/auth/login', { body: { email: 'player1@example.test', password: 'crucible-demo-pass' } });
    const loc = await c.discord(`${run}30`, 'mode=link');
    if (!loc.includes('linked=discord')) expect(loc).toBe('');
    const again = new Client();
    expect(await again.discord(`${run}30`, 'mode=login&next=/players')).toBe('/players');
    expect((await again.me()).id).toBe((await c.me()).id);
    // A linking problem is shown to someone who is signed in.
    const other = await signUp(`${run}31`);
    expect(await other.discord(`${run}30`, 'mode=link')).toContain('/profile?problem=That Discord account is linked to another member');
  });

  it('strangers and open redirects are refused', async () => {
    expect(await new Client().discord(`${run}39`)).toContain('not a member yet');
    const c = await signUp(`${run}38`);
    await c.req('/api/auth/logout', { body: {} });
    expect(await c.discord(`${run}38`, 'mode=login&next=//evil.example')).toBe('/dashboard');
  });

  it('invites registered players on Discord and by inbox; they accept or decline', async () => {
    const t = await tournament('Muster', { webhook: true });
    const a = await signUp(`${run}40`);
    const b = await signUp(`${run}41`);
    const p2 = new Client();
    await p2.req('/api/auth/login', { body: { email: 'player2@example.test', password: 'crucible-demo-pass' } });
    const ids = [(await a.me()).playerId, (await b.me()).playerId, (await p2.me()).playerId];
    posts.length = 0;
    const r = await admin.req(`/api/tournaments/${t.id}/invitations`, { body: { playerIds: ids, discord: true, message: 'Come @everyone' } });
    expect(r.json).toMatchObject({ invited: 3, pinged: 2, discord: { posted: true } });
    expect(r.json.notPinged).toHaveLength(1);
    expect(posts).toHaveLength(1);
    expect(posts[0].allowed_mentions).toEqual({ parse: [], users: expect.arrayContaining([`${run}40`, `${run}41`]) });
    expect(posts[0].embeds[0].description).toContain(`/t/${t.slug}`);
    expect((await p2.req('/api/inbox')).json.items[0].title).toContain("You're invited: Muster");
    expect((await a.req('/api/me/dashboard')).json.invites.map((i: any) => i.id)).toContain(t.id);
    expect((await detail(t.id, a)).myInvite).toBe('invited');
    // Nobody is entered until they say so.
    expect((await detail(t.id)).participants).toHaveLength(0);
    expect((await a.req(`/api/tournaments/${t.id}/join`, { body: {} })).status).toBe(200);
    expect((await b.req(`/api/tournaments/${t.id}/decline`, { body: {} })).status).toBe(200);
    const o = (await admin.req(`/api/tournaments/invite-options?tournament=${t.id}`)).json.players;
    expect(ids.map((id) => o.find((p: any) => p.id === id).status)).toEqual(['entered', 'declined', 'invited']);
    expect((await a.req('/api/me/dashboard')).json.invites).toHaveLength(0);
    // Players can't send invitations themselves.
    expect((await a.req(`/api/tournaments/${t.id}/invitations`, { body: { playerIds: ids } })).status).toBe(403);
  });

  it('reports a Discord failure and still delivers the inbox invitation', async () => {
    const t = await tournament('Deaf', { webhook: true });
    const a = await signUp(`${run}50`);
    failWebhooks = true;
    const r = await admin.req(`/api/tournaments/${t.id}/invitations`, { body: { playerIds: [(await a.me()).playerId], discord: true } });
    failWebhooks = false;
    expect(r.json.discord).toMatchObject({ posted: false, error: expect.stringContaining('404') });
    expect((await detail(t.id, a)).myInvite).toBe('invited');
    const draft = await tournament('Draft', { status: 'draft' });
    expect((await admin.req(`/api/tournaments/${draft.id}/invitations`, { body: { playerIds: [(await a.me()).playerId] } })).status).toBe(409);
  });

  it('a profile picture is mandatory to sign up, alone or as a pair', async () => {
    const solo = await tournament('Faces');
    const pairs = await tournament('Face Pairs', { teamSize: 2 });
    const bare = await signUp(`${run}70`, '', false);
    const ok = await signUp(`${run}71`);
    const [bareId, okId] = [(await bare.me()).playerId, (await ok.me()).playerId];
    expect((await bare.me()).hasPortrait).toBe(false);
    for (const t of [solo, pairs]) expect((await bare.req(`/api/tournaments/${t.id}/join`, { body: {} })).json.error).toBe('portrait_required');
    const partner = await ok.req(`/api/tournaments/${pairs.id}/teams`, { body: { partnerId: bareId } });
    expect(partner.json.error).toBe('partner_portrait_required');
    expect(partner.json.message).toContain(`user${run}70`);
    expect((await detail(pairs.id)).participants).toHaveLength(0);
    // Without a tournament, the picture can come and go; once entered, it has to stay.
    await bare.portrait();
    expect((await bare.me()).hasPortrait).toBe(true);
    expect((await bare.req('/api/players/me', { method: 'PUT', body: { avatarMediaId: null } })).status).toBe(200);
    await bare.portrait();
    expect((await bare.req(`/api/tournaments/${pairs.id}/teams`, { body: { partnerId: okId } })).status).toBe(200);
    for (const c of [bare, ok]) expect((await c.req('/api/players/me', { method: 'PUT', body: { avatarMediaId: null } })).json.error).toBe('portrait_required');
    expect((await bare.req('/api/players/me', { method: 'PUT', body: { bio: 'hello' } })).status).toBe(200);
    expect((await bare.req(`/api/tournaments/${solo.id}/join`, { body: {} })).status).toBe(200);
    // Organisers can still enter someone without a picture.
    const guest = await signUp(`${run}72`, '', false);
    expect((await admin.req(`/api/tournaments/${solo.id}/participants`, { body: { playerId: (await guest.me()).playerId } })).status).toBe(200);
  });

  it('2v2: lone joiners wait, splits and refusals never lose anyone, full is full', async () => {
    const t = await tournament('Pairs', { teamSize: 2, max: 2 });
    const cs = [];
    for (const n of [0, 1, 2, 3, 4]) cs.push(await signUp(`${run}6${n}`));
    const ids = await Promise.all(cs.map(async (c) => (await c.me()).playerId as string));
    for (const c of cs.slice(0, 4)) expect((await c.req(`/api/tournaments/${t.id}/join`, { body: {} })).status).toBe(200);
    expect((await cs[4].req(`/api/tournaments/${t.id}/join`, { body: {} })).json.error).toBe('full');
    // A waiting player picks someone who doesn't fit: refused, and they are still entered.
    expect((await cs[0].req(`/api/tournaments/${t.id}/teams`, { body: { partnerId: ids[4] } })).json.error).toBe('full');
    expect(await entry(t.id, ids[0])).toBeTruthy();
    expect((await cs[0].req(`/api/tournaments/${t.id}/teams`, { body: { partnerId: ids[1] } })).status).toBe(200);
    const team = (await detail(t.id)).participants.find((p: any) => p.members?.length);
    expect((await admin.req(`/api/tournaments/${t.id}/teams/${team.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(await entry(t.id, ids[0])).toBeTruthy();
    expect(await entry(t.id, ids[1])).toBeTruthy();
    // Leaving a team keeps the partner in.
    await cs[0].req(`/api/tournaments/${t.id}/teams`, { body: { partnerId: ids[1] } });
    const team2 = (await detail(t.id)).participants.find((p: any) => p.members?.length);
    expect((await cs[0].req(`/api/tournaments/${t.id}/teams/${team2.id}?leave=1`, { method: 'DELETE' })).status).toBe(200);
    expect(await entry(t.id, ids[0])).toBeFalsy();
    expect(await entry(t.id, ids[1])).toBeTruthy();
    // Odd draw: the left-over player stays entered.
    expect((await admin.req(`/api/tournaments/${t.id}/draw`, { body: {} })).status).toBe(200);
    const after = (await detail(t.id)).participants.filter((p: any) => p.status === 'active');
    expect(after.flatMap((p: any) => p.members?.map((m: any) => m.player_id) ?? [p.player_id]).sort()).toEqual(ids.slice(1, 4).sort());
  });
});
