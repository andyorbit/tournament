import { Hono } from 'hono';
import type { AppEnv, SessionUser } from '../env';
import { HttpError, all, first, newId, run } from '../lib/util';
import { hashPassword } from '../lib/crypto';
import { ensureCommunity, ensureDefaultGame } from '../services/bootstrap';
import { createTournament, generateLeague, generatePlayoffs, reportResult, scheduleMatch, type MatchRow } from '../services/tournament';
import { defaultTournamentConfig } from '../../shared/defaults';
import type { Outcome } from '../../shared/engine/types';
import { activity } from '../lib/audit';

/** Development-only demonstration data. Refuses to run outside ENVIRONMENT=development. */
export const dev = new Hono<AppEnv>();

const DEMO = [
  { name: 'Valerius', army: 'Iron Wardens', faction: 'Space Marines', bio: 'Holds the line. Always holds the line.' },
  { name: 'Grukk', army: "Da Rusty Choppaz", faction: 'Orks', bio: 'More dakka. Then some more.' },
  { name: 'Szarekh-7', army: 'Dynasty of Ash', faction: 'Necrons', bio: 'Patience measured in millennia.' },
  { name: 'Magos Venn', army: 'Forge Kappa-9', faction: 'Adeptus Mechanicus', bio: 'Every battle is data.' },
  { name: 'Cassia', army: 'Ashen Lances', faction: 'Space Marines', bio: 'Fast, aggressive, occasionally reckless.' },
  { name: 'Brakk', army: 'Bad Moon Rising', faction: 'Orks', bio: 'Has never retreated on purpose.' },
];

dev.post('/seed', async (c) => {
  if (c.env.ENVIRONMENT !== 'development') throw new HttpError(404, 'not_found', 'Unknown API route');
  const db = c.env.DB;
  if (await first(db, 'SELECT 1 FROM tournaments WHERE is_demo = 1')) return c.json({ ok: true, note: 'Demo data already present' });
  const communityId = await ensureCommunity(db);
  await run(db, "UPDATE communities SET name = 'The Crucible' WHERE id = ?", communityId);
  const gameId = await ensureDefaultGame(db, communityId);
  const password = await hashPassword('crucible-demo-pass');
  let owner = await first<{ id: string; pid: string }>(db, "SELECT u.id, p.id pid FROM users u JOIN players p ON p.user_id = u.id WHERE u.role = 'owner' LIMIT 1");
  if (!owner) {
    const uid = newId('u_');
    const pid = newId('p_');
    await db.batch([
      db.prepare("INSERT INTO users (id, community_id, role, email, email_verified_at, password_hash) VALUES (?, ?, 'owner', 'admin@example.test', datetime('now'), ?)").bind(uid, communityId, password),
      db.prepare('INSERT INTO players (id, community_id, user_id, display_name, is_demo) VALUES (?,?,?,?,1)').bind(pid, communityId, uid, 'Warmaster (admin)'),
      db.prepare('INSERT INTO notification_preferences (user_id) VALUES (?)').bind(uid),
    ]);
    owner = { id: uid, pid };
  }
  const factions = await all<{ id: string; name: string }>(db, 'SELECT id, name FROM factions WHERE game_id = ?', gameId);
  const heroes = await all<{ id: string; faction_id: string }>(db, 'SELECT id, faction_id FROM heroes WHERE game_id = ?', gameId);
  const maps = await all<{ id: string }>(db, 'SELECT id FROM maps WHERE game_id = ?', gameId);
  const players: { pid: string; uid: string; faction: string }[] = [];
  for (const [i, d] of DEMO.entries()) {
    const uid = newId('u_');
    const pid = newId('p_');
    const fid = factions.find((f) => f.name === d.faction)!.id;
    await db.batch([
      db.prepare("INSERT INTO users (id, community_id, role, email, email_verified_at, password_hash) VALUES (?, ?, 'player', ?, datetime('now'), ?)").bind(uid, communityId, `player${i + 1}@example.test`, password),
      db.prepare('INSERT INTO players (id, community_id, user_id, display_name, bio, army_name, preferred_faction_id, is_demo, visibility) VALUES (?,?,?,?,?,?,?,1,?)').bind(pid, communityId, uid, d.name, d.bio, d.army, fid, 'community'),
      db.prepare('INSERT INTO notification_preferences (user_id) VALUES (?)').bind(uid),
    ]);
    players.push({ pid, uid, faction: fid });
  }
  const admin: SessionUser = { id: owner.id, communityId, role: 'owner', email: 'admin@example.test', emailVerified: true, timezone: 'Europe/London', playerId: owner.pid, displayName: 'Admin', sessionId: 'seed' };
  const rnd = (() => {
    let s = 42;
    return () => ((s = (s * 16807) % 2147483647) / 2147483647);
  })();
  const discord = { guildUrl: '', rooms: [{ name: 'Match Room 1' }, { name: 'Match Room 2' }, { name: 'Match Room 3' }] };

  // --- Completed tournament ---
  const done = await createTournament(db, admin, { gameId, name: 'Autumn Crusade 2026', description: 'The first Crucible campaign: six commanders, one throne.', config: defaultTournamentConfig(), playerIds: players.map((p) => ({ playerId: p.pid, factionId: p.faction })), status: 'active', isDemo: true, discord });
  await run(db, "UPDATE tournaments SET starts_at = '2026-10-05T20:00:00Z', ends_at = '2026-10-30T22:00:00Z' WHERE id = ?", done);
  await generateLeague(db, admin, done);
  const strength = [0.75, 0.55, 0.7, 0.5, 0.6, 0.35];
  const day = (n: number, h = 20) => new Date(Date.UTC(2026, 9, 5 + n, h, 0)).toISOString();
  const playOut = async (tid: string, filter: (m: MatchRow) => boolean, when: (i: number) => string, allowDraw: boolean) => {
    const ms = await all<MatchRow>(db, 'SELECT * FROM matches WHERE tournament_id = ? ORDER BY round, sequence', tid);
    let i = 0;
    for (const m of ms.filter(filter)) {
      if (!m.participant_a || !m.participant_b) continue;
      const pa = await first<{ player_id: string; faction_id: string }>(db, 'SELECT player_id, faction_id FROM participants WHERE id = ?', m.participant_a);
      const pb = await first<{ player_id: string; faction_id: string }>(db, 'SELECT player_id, faction_id FROM participants WHERE id = ?', m.participant_b);
      const sa = strength[players.findIndex((p) => p.pid === pa!.player_id)];
      const sb = strength[players.findIndex((p) => p.pid === pb!.player_id)];
      const r = rnd();
      const pA = sa / (sa + sb);
      const outcome: Outcome = allowDraw && r > 0.9 ? 'draw' : r * 0.9 < pA * 0.9 ? 'a_win' : 'b_win';
      const at = when(i++);
      await run(db, 'UPDATE matches SET scheduled_at = ?, started_at = ? WHERE id = ?', at, at, m.id);
      const ha = heroes.filter((h) => h.faction_id === pa!.faction_id);
      const hb = heroes.filter((h) => h.faction_id === pb!.faction_id);
      await reportResult(db, admin, m.id, {
        outcome,
        expectedVersion: m.version,
        idempotencyKey: newId('seed_'),
        durationMinutes: outcome === 'draw' ? 30 : 14 + Math.floor(rnd() * 15),
        mapId: maps[Math.floor(rnd() * maps.length)].id,
        heroA: ha[Math.floor(rnd() * ha.length)]?.id,
        heroB: hb[Math.floor(rnd() * hb.length)]?.id,
      });
      await run(db, 'UPDATE matches SET completed_at = ? WHERE id = ?', new Date(Date.parse(at) + 28 * 60000).toISOString(), m.id);
    }
  };
  await playOut(done, (m) => !m.bracket_key, (i) => day(Math.floor(i / 3) * 2, 20 + (i % 3 === 0 ? 0 : 0)), true);
  // Resolve any league tie deterministically for the demo via admin order (documented admin action).
  try {
    await generatePlayoffs(db, admin, done);
  } catch (e) {
    const rows = await all<{ id: string }>(db, 'SELECT id FROM participants WHERE tournament_id = ? ORDER BY seed', done);
    const cfg = defaultTournamentConfig();
    (cfg.stages[0] as { adminOrder?: string[] }).adminOrder = rows.map((r) => r.id);
    await run(db, 'UPDATE tournaments SET config = ? WHERE id = ?', JSON.stringify(cfg), done);
    await run(db, "UPDATE stages SET config = ? WHERE tournament_id = ? AND key = 'league'", JSON.stringify(cfg.stages[0]), done);
    void e;
    await generatePlayoffs(db, admin, done);
  }
  for (let round = 1; round <= 3; round++) await playOut(done, (m) => !!m.bracket_key && m.round === round && m.status !== 'completed', (i) => day(20 + round * 2, 20 + i), false);
  // Leftover unresolved knockout draws (none expected as draws are disabled) – nothing to do.

  // --- Active tournament ---
  const live = await createTournament(db, admin, { gameId, name: 'Winter Campaign 2026', description: 'Round two. The ice remembers who fell.', config: defaultTournamentConfig(), playerIds: [...players].reverse().map((p) => ({ playerId: p.pid, factionId: p.faction })), status: 'active', isDemo: true, discord });
  await run(db, "UPDATE tournaments SET starts_at = '2026-11-23T21:00:00Z' WHERE id = ?", live);
  await generateLeague(db, admin, live);
  const base = Date.UTC(2026, 10, 23, 21, 0);
  await playOut(live, (m) => !m.bracket_key && m.round <= 3, (i) => new Date(base + Math.floor(i / 3) * 2 * 86400_000).toISOString(), true);
  // Schedule the remaining two rounds: one tonight-ish, one later.
  const rest = await all<MatchRow>(db, "SELECT * FROM matches WHERE tournament_id = ? AND status = 'pending' ORDER BY round, sequence", live);
  const soon = Date.now() + 2 * 3600_000;
  for (const [i, m] of rest.entries()) {
    const at = new Date(i < 3 ? soon - (soon % 1800_000) : soon + 2 * 86400_000 - (soon % 1800_000)).toISOString();
    await scheduleMatch(db, admin, m.id, at, { confirmed: true, override: true });
  }
  // One match underway for the Live Centre.
  await run(db, "UPDATE matches SET status = 'in_progress', started_at = ? WHERE id = ?", new Date(Date.now() - 17 * 60000).toISOString(), rest[0].id);
  await run(db, 'INSERT INTO player_status (tournament_id, player_id, state, match_id, updated_at) SELECT ?, player_id, \'playing\', ?, datetime(\'now\') FROM participants WHERE id IN (?, ?)', live, rest[0].id, rest[0].participant_a, rest[0].participant_b);
  await run(db, 'INSERT OR REPLACE INTO player_status (tournament_id, player_id, state, match_id, updated_at) SELECT ?, player_id, \'ready\', ?, datetime(\'now\') FROM participants WHERE id = ?', live, rest[1].id, rest[1].participant_a);
  const firstUser = players[0];
  await run(db, 'INSERT INTO posts (id, community_id, author_id, body, kind, tournament_id) VALUES (?,?,?,?,?,?)', 'po_demo1', communityId, owner.id, 'Winter Campaign is live! Same rules as autumn: factions locked, commanders free. Three rooms on Discord — first to be ready plays first.', 'announcement', live);
  await activity(db, { communityId, tournamentId: live, kind: 'announcement', actorId: owner.id, entityType: 'post', entityId: 'po_demo1' });
  await run(db, 'INSERT INTO notes (id, entity_type, entity_id, author_id, kind, body) VALUES (?,?,?,?,?,?)', newId('n_'), 'match', rest[0].id, firstUser.uid, 'note', 'Going heavy on early cover control this time. If Grukk rushes the left again I have a surprise waiting.');
  return c.json({ ok: true, completed: done, active: live, login: { admin: 'admin@example.test', player: 'player1@example.test', password: 'crucible-demo-pass' } });
});
