import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { HttpError, ROLE_RANK, all, body, first, newId, nowIso, requireRole, run } from '../lib/util';
import { inviteExpiry } from '../../shared/invites';
import { randomToken, sha256Hex } from '../lib/crypto';
import { audit } from '../lib/audit';
import { healthIssues } from '../services/tournament';

export const admin = new Hono<AppEnv>();

admin.get('/overview', async (c) => {
  const u = requireRole(c, 'moderator');
  const counts = await first(
    c.env.DB,
    `SELECT (SELECT COUNT(*) FROM users WHERE community_id = ?1 AND status = 'active') users,
            (SELECT COUNT(*) FROM players WHERE community_id = ?1 AND anonymised = 0) players,
            (SELECT COUNT(*) FROM tournaments WHERE community_id = ?1 AND deleted_at IS NULL AND is_sandbox = 0) tournaments,
            (SELECT COUNT(*) FROM media WHERE community_id = ?1 AND status = 'ready') media,
            (SELECT COALESCE(SUM(size),0) FROM media WHERE community_id = ?1 AND status = 'ready') bytes,
            (SELECT COUNT(*) FROM deliveries WHERE status = 'pending') pending,
            (SELECT COUNT(*) FROM deliveries WHERE status = 'failed') failed`,
    u.communityId,
  );
  const integrations = {
    discordLogin: c.env.DISCORD_CLIENT_ID && c.env.DISCORD_CLIENT_SECRET ? 'configured' : 'not configured',
    discordWebhooks: (await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) n FROM tournaments WHERE community_id = ? AND discord LIKE '%webhooks%'", u.communityId))?.n ? 'configured on some tournaments' : 'not configured',
    discordBot: c.env.DISCORD_BOT_TOKEN ? 'token present (bot commands not implemented)' : 'not configured',
    webPush: c.env.VAPID_PUBLIC_KEY ? 'keys present (delivery not implemented)' : 'not implemented',
    appUrl: c.env.APP_URL,
    environment: c.env.ENVIRONMENT,
  };
  const lastCron = await first<{ t: string | null }>(c.env.DB, 'SELECT MAX(processed_at) t FROM events');
  return c.json({ counts, issues: await healthIssues(c.env.DB, u.communityId), integrations, lastEventProcessed: lastCron?.t ?? null });
});

admin.get('/users', async (c) => {
  const u = requireRole(c, 'admin');
  const rows = await all(
    c.env.DB,
    `SELECT us.id, us.role, us.password_hash IS NOT NULL has_password, us.status, us.created_at, p.id player_id, p.display_name,
            (SELECT MAX(last_seen_at) FROM sessions s WHERE s.user_id = us.id) last_seen,
            (SELECT GROUP_CONCAT(provider) FROM auth_identities ai WHERE ai.user_id = us.id) providers
       FROM users us LEFT JOIN players p ON p.user_id = us.id WHERE us.community_id = ? AND us.status != 'deleted' ORDER BY us.created_at`,
    u.communityId,
  );
  const unclaimed = await all(c.env.DB, 'SELECT id, display_name, created_at, is_demo FROM players WHERE community_id = ? AND user_id IS NULL AND team_id IS NULL AND anonymised = 0 ORDER BY display_name', u.communityId);
  return c.json({ users: rows, unclaimed });
});

admin.put('/users/:id', async (c) => {
  const u = requireRole(c, 'admin');
  const b = await body(c, z.object({ role: z.enum(['owner', 'admin', 'moderator', 'player', 'spectator']).optional(), status: z.enum(['active', 'suspended']).optional() }));
  const target = await first<{ id: string; role: keyof typeof ROLE_RANK }>(c.env.DB, 'SELECT id, role FROM users WHERE id = ? AND community_id = ?', c.req.param('id'), u.communityId);
  if (!target) throw new HttpError(404, 'not_found', 'User not found');
  // Only owners manage administrators/owners; nobody edits someone of higher rank.
  if (ROLE_RANK[target.role] >= ROLE_RANK.admin && u.role !== 'owner') throw new HttpError(403, 'forbidden', 'Only an owner can change administrators');
  if (b.role && ROLE_RANK[b.role] >= ROLE_RANK.admin && u.role !== 'owner') throw new HttpError(403, 'forbidden', 'Only an owner can appoint administrators');
  if (target.id === u.id && b.role && ROLE_RANK[b.role] < ROLE_RANK[u.role]) {
    const owners = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) n FROM users WHERE role = 'owner' AND status = 'active' AND community_id = ?", u.communityId);
    if (u.role === 'owner' && (owners?.n ?? 0) < 2) throw new HttpError(409, 'last_owner', 'Appoint another owner first');
  }
  await run(c.env.DB, 'UPDATE users SET role = COALESCE(?, role), status = COALESCE(?, status), updated_at = ? WHERE id = ?', b.role ?? null, b.status ?? null, nowIso(), target.id);
  if (b.status === 'suspended') await run(c.env.DB, 'DELETE FROM sessions WHERE user_id = ?', target.id);
  await audit(c.env.DB, u.communityId, u.id, 'user.update', 'user', target.id, { role: target.role }, b);
  return c.json({ ok: true });
});

admin.get('/invitations', async (c) => {
  const u = requireRole(c, 'admin');
  const rows = await all(
    c.env.DB,
    `SELECT i.id, i.role, i.tournament_id, t.name tournament, i.player_id, p.display_name player, i.expires_at, i.max_uses, i.uses, i.revoked_at, i.created_at
       FROM invitations i LEFT JOIN tournaments t ON t.id = i.tournament_id LEFT JOIN players p ON p.id = i.player_id WHERE i.community_id = ? ORDER BY i.created_at DESC LIMIT 100`,
    u.communityId,
  );
  return c.json({ invitations: rows });
});

admin.post('/invitations', async (c) => {
  const u = requireRole(c, 'admin');
  const b = await body(c, z.object({ role: z.enum(['admin', 'moderator', 'player', 'spectator']).default('player'), tournamentId: z.string().max(40).nullish(), playerId: z.string().max(40).nullish(), days: z.number().int().min(0).max(365).default(14), maxUses: z.number().int().min(0).max(500).default(1) })); // 0 = no limit
  if (b.role === 'admin' && u.role !== 'owner') throw new HttpError(403, 'forbidden', 'Only an owner can invite administrators');
  if (['admin', 'moderator'].includes(b.role) && (b.days === 0 || b.maxUses === 0)) throw new HttpError(400, 'validation', 'Links that grant moderator or administrator access need an expiry and a number of uses.');
  if (b.role === 'spectator' && b.tournamentId) throw new HttpError(400, 'validation', "Spectators can't join a tournament. Choose the Player role, or leave the tournament empty.");
  if (b.playerId && b.maxUses !== 1) throw new HttpError(400, 'validation', 'A link that claims a player record can only be used once. Set Uses to 1.');
  if (b.playerId) {
    const p = await first<{ user_id: string | null }>(c.env.DB, 'SELECT user_id FROM players WHERE id = ? AND community_id = ? AND team_id IS NULL', b.playerId, u.communityId);
    if (!p || p.user_id) throw new HttpError(400, 'validation', 'That player record is already claimed');
  }
  const token = randomToken(24);
  const id = newId('inv_');
  await run(c.env.DB, 'INSERT INTO invitations (id, token_hash, community_id, role, tournament_id, player_id, created_by, expires_at, max_uses) VALUES (?,?,?,?,?,?,?,?,?)', id, await sha256Hex(token), u.communityId, b.role, b.tournamentId ?? null, b.playerId ?? null, u.id, inviteExpiry(b.days), b.maxUses);
  await audit(c.env.DB, u.communityId, u.id, 'invite.create', 'invitation', id, undefined, b);
  // The raw token is shown once; only its hash is stored.
  return c.json({ id, url: `${c.env.APP_URL}/invite/${token}` });
});

admin.delete('/invitations/:id', async (c) => {
  const u = requireRole(c, 'admin');
  await run(c.env.DB, 'UPDATE invitations SET revoked_at = ? WHERE id = ? AND community_id = ?', nowIso(), c.req.param('id'), u.communityId);
  await audit(c.env.DB, u.communityId, u.id, 'invite.revoke', 'invitation', c.req.param('id'));
  return c.json({ ok: true });
});

admin.get('/audit', async (c) => {
  const u = requireRole(c, 'admin');
  const before = c.req.query('before') ?? '9999';
  const rows = await all(c.env.DB, 'SELECT a.*, p.display_name actor FROM audit_log a LEFT JOIN players p ON p.user_id = a.actor_id WHERE a.community_id = ? AND a.created_at < ? ORDER BY a.created_at DESC LIMIT 100', u.communityId, before);
  return c.json({ entries: rows });
});

admin.post('/demo/remove', async (c) => {
  const u = requireRole(c, 'owner');
  const ts = await all<{ id: string }>(c.env.DB, 'SELECT id FROM tournaments WHERE is_demo = 1 AND community_id = ?', u.communityId);
  for (const t of ts) {
    await run(c.env.DB, 'DELETE FROM deliveries WHERE tournament_id = ?', t.id);
    await run(c.env.DB, 'DELETE FROM activity WHERE tournament_id = ?', t.id);
    await run(c.env.DB, 'DELETE FROM tournaments WHERE id = ?', t.id);
  }
  const ps = await all<{ id: string; user_id: string | null }>(c.env.DB, 'SELECT id, user_id FROM players WHERE is_demo = 1 AND community_id = ?', u.communityId);
  for (const p of ps) {
    await run(c.env.DB, 'DELETE FROM participants WHERE player_id = ?', p.id);
    await run(c.env.DB, 'DELETE FROM players WHERE id = ?', p.id);
    if (p.user_id) await run(c.env.DB, "UPDATE users SET status = 'deleted', email = NULL, password_hash = NULL WHERE id = ?", p.user_id);
  }
  await audit(c.env.DB, u.communityId, u.id, 'demo.remove', 'site', null, undefined, { tournaments: ts.length, players: ps.length });
  return c.json({ tournaments: ts.length, players: ps.length });
});
