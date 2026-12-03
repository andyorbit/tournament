import { all } from '../lib/util';
import { computeElo } from '../../shared/engine/elo';
import type { Outcome } from '../../shared/engine/types';

export interface PlayerMatch {
  id: string;
  tournament_id: string;
  tournament_name: string;
  game_id: string;
  game_name: string;
  stage_type: string;
  bracket_key: string | null;
  round_label: string | null;
  completed_at: string;
  outcome: Outcome;
  side: 'a' | 'b';
  my_participant: string;
  opp_participant: string;
  opp_player: string;
  opp_name: string;
  my_faction: string | null;
  my_faction_name: string | null;
  my_hero: string | null;
  hero_name: string | null;
  map_name: string | null;
  duration_minutes: number | null;
  winner: string | null;
  cover_media_id: string | null;
}

export async function playerMatches(db: D1Database, playerId: string, gameId?: string): Promise<PlayerMatch[]> {
  return all<PlayerMatch>(
    db,
    `SELECT m.id, m.tournament_id, t.name tournament_name, g.id game_id, g.name game_name, s.type stage_type, m.bracket_key, m.round_label, m.completed_at, m.outcome,
            CASE WHEN me.id = m.participant_a THEN 'a' ELSE 'b' END side, me.id my_participant, op.id opp_participant, op.player_id opp_player, opp.display_name opp_name,
            me.faction_id my_faction, f.name my_faction_name, CASE WHEN me.id = m.participant_a THEN m.hero_a ELSE m.hero_b END my_hero, h.name hero_name, mp.name map_name,
            m.duration_minutes, m.winner, m.cover_media_id
       FROM participants me
       JOIN matches m ON (m.participant_a = me.id OR m.participant_b = me.id) AND m.status = 'completed'
       JOIN participants op ON op.id = CASE WHEN me.id = m.participant_a THEN m.participant_b ELSE m.participant_a END
       JOIN players opp ON opp.id = op.player_id
       JOIN tournaments t ON t.id = m.tournament_id AND t.is_sandbox = 0 AND t.deleted_at IS NULL
       JOIN games g ON g.id = t.game_id
       JOIN stages s ON s.id = m.stage_id
       LEFT JOIN factions f ON f.id = me.faction_id
       LEFT JOIN heroes h ON h.id = CASE WHEN me.id = m.participant_a THEN m.hero_a ELSE m.hero_b END
       LEFT JOIN maps mp ON mp.id = m.map_id
      WHERE me.player_id = ? AND (? IS NULL OR g.id = ?)
      ORDER BY m.completed_at`,
    playerId,
    gameId ?? null,
    gameId ?? null,
  );
}

type Res = 'W' | 'D' | 'L' | null;
export function resultOf(m: Pick<PlayerMatch, 'outcome' | 'side' | 'winner' | 'my_participant'>): Res {
  if (m.outcome === 'abandoned') return null;
  if (m.outcome === 'draw') return m.winner ? (m.winner === m.my_participant ? 'W' : 'L') : 'D';
  return m.winner === m.my_participant ? 'W' : 'L';
}

/**
 * Statistics definitions (documented in docs/STATISTICS.md):
 * - Played counts matches with a result; abandoned matches are excluded.
 * - Forfeit wins/losses count as wins/losses in the record but are excluded from Elo and average duration.
 * - Win rate = wins / played, shown as "—" when played = 0.
 * - Knockout matches resolved after a draw count as a win/loss for the resolved winner.
 */
export function summarise(ms: PlayerMatch[]) {
  let w = 0,
    d = 0,
    l = 0,
    streak = 0,
    best = 0,
    cur: Res = null;
  const durations: number[] = [];
  const by = (key: (m: PlayerMatch) => string | null) => {
    const map = new Map<string, { name: string; w: number; d: number; l: number }>();
    for (const m of ms) {
      const k = key(m);
      if (!k) continue;
      const r = resultOf(m);
      if (!r) continue;
      const row = map.get(k) ?? { name: k, w: 0, d: 0, l: 0 };
      if (r === 'W') row.w++;
      if (r === 'D') row.d++;
      if (r === 'L') row.l++;
      map.set(k, row);
    }
    return [...map.values()].sort((x, y) => y.w + y.d + y.l - (x.w + x.d + x.l));
  };
  for (const m of ms) {
    const r = resultOf(m);
    if (!r) continue;
    if (r === 'W') w++;
    if (r === 'D') d++;
    if (r === 'L') l++;
    if (r === 'W') {
      streak = cur === 'W' ? streak + 1 : 1;
      best = Math.max(best, streak);
    } else streak = 0;
    cur = r;
    if (typeof m.duration_minutes === 'number' && !m.outcome.includes('forfeit')) durations.push(m.duration_minutes);
  }
  const played = w + d + l;
  return {
    played,
    wins: w,
    draws: d,
    losses: l,
    winRate: played ? w / played : null,
    currentStreak: cur === 'W' ? streak : 0,
    bestStreak: best,
    averageDuration: durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null,
    form: ms.map(resultOf).filter(Boolean).slice(-5) as ('W' | 'D' | 'L')[],
    byFaction: by((m) => m.my_faction_name),
    byHero: by((m) => m.hero_name),
    byMap: by((m) => m.map_name),
    byOpponent: by((m) => m.opp_name),
  };
}

export async function eloFor(db: D1Database, gameId: string, initial = 1200, k = 32) {
  const rows = await all<{ a: string; b: string; outcome: Outcome; completed_at: string; winner: string | null; pa: string }>(
    db,
    `SELECT x.player_id a, y.player_id b, m.outcome, m.completed_at, m.winner, m.participant_a pa
       FROM matches m JOIN participants x ON x.id = m.participant_a JOIN participants y ON y.id = m.participant_b JOIN tournaments t ON t.id = m.tournament_id
      WHERE m.status = 'completed' AND t.game_id = ? AND t.is_sandbox = 0 AND t.deleted_at IS NULL`,
    gameId,
  );
  // Knockout draws resolved by a moderator count as wins for the recorded winner.
  return computeElo(
    rows.map((r) => ({ a: r.a, b: r.b, completedAt: r.completed_at, outcome: r.outcome === 'draw' && r.winner ? (r.winner === r.pa ? 'a_win' : 'b_win') : r.outcome })),
    initial,
    k,
  );
}

/** Achievements derived from recorded data only. */
export async function achievementsFor(db: D1Database, playerId: string, ms: PlayerMatch[]) {
  const out: { key: string; detail: string }[] = [];
  const wins = ms.filter((m) => resultOf(m) === 'W');
  if (wins.length) out.push({ key: 'first_victory', detail: `vs ${wins[0].opp_name}` });
  const s = summarise(ms);
  if (s.bestStreak >= 3) out.push({ key: 'win_streak', detail: `${s.bestStreak} wins in a row` });
  const byT = new Map<string, PlayerMatch[]>();
  ms.filter((m) => m.stage_type === 'round_robin').forEach((m) => byT.set(m.tournament_id, [...(byT.get(m.tournament_id) ?? []), m]));
  for (const [tid, list] of byT) {
    const remaining = await all<{ n: number }>(db, "SELECT COUNT(*) n FROM matches m JOIN participants p ON p.id IN (m.participant_a, m.participant_b) JOIN stages s ON s.id = m.stage_id WHERE p.player_id = ? AND m.tournament_id = ? AND s.type = 'round_robin' AND m.status NOT IN ('completed','cancelled')", playerId, tid);
    if (list.length >= 3 && remaining[0].n === 0 && list.every((m) => resultOf(m) !== 'L')) out.push({ key: 'undefeated_league', detail: list[0].tournament_name });
  }
  const champs = await all<{ name: string }>(db, 'SELECT t.name FROM tournaments t JOIN participants p ON p.id = t.champion_participant_id WHERE p.player_id = ? AND t.is_sandbox = 0', playerId);
  champs.forEach((c) => out.push({ key: 'champion', detail: c.name }));
  for (const m of wins.filter((x) => x.stage_type === 'bracket')) {
    const seed = await all<{ seed: number | null }>(db, "SELECT json_extract(s.state, '$.seeds[0]') = ? top FROM stages s WHERE s.tournament_id = ? AND s.type = 'bracket'", m.opp_participant, m.tournament_id);
    if ((seed[0] as unknown as { top: number })?.top === 1) out.push({ key: 'giant_killer', detail: `beat top seed ${m.opp_name}` });
  }
  const fw = new Map<string, number>();
  wins.forEach((m) => m.my_faction_name && fw.set(m.my_faction_name, (fw.get(m.my_faction_name) ?? 0) + 1));
  for (const [f, n] of fw) if (n >= 5) out.push({ key: 'faction_specialist', detail: `${n} wins as ${f}` });
  const fastest = await all<{ id: string }>(
    db,
    `SELECT m.id FROM matches m JOIN tournaments t ON t.id = m.tournament_id WHERE m.status = 'completed' AND m.winner IS NOT NULL AND m.duration_minutes > 0 AND t.is_sandbox = 0 AND m.outcome NOT LIKE '%forfeit%' ORDER BY m.duration_minutes, m.completed_at LIMIT 1`,
  );
  if (fastest[0] && wins.some((w) => w.id === fastest[0].id)) out.push({ key: 'fastest_victory', detail: `${wins.find((w) => w.id === fastest[0].id)!.duration_minutes} minutes` });
  return out;
}
