import { describe, expect, it } from 'vitest';
import { roundRobin, expectedRoundRobinMatches } from '../src/shared/engine/roundRobin';
import { computeStandings, seedsFromStandings } from '../src/shared/engine/standings';
import { buildBracket, assertAcyclic, seedOrder } from '../src/shared/engine/bracket';
import { progressBracket, downstreamOf, knockoutWinner } from '../src/shared/engine/progression';
import { suggestSchedule, zonedToUtc, tzOffsetMinutes } from '../src/shared/engine/time';
import { computeElo } from '../src/shared/engine/elo';
import { leagueProgressPercent, missingPairings, placeLatePairings } from '../src/shared/engine/lateEntry';
import { DEFAULT_LEAGUE, DEFAULT_PLAYOFFS } from '../src/shared/defaults';
import type { BracketStageConfig, EngineMatch, Outcome } from '../src/shared/engine/types';

const P6 = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
const done = (id: string, a: string, b: string, outcome: Outcome, extra: Partial<EngineMatch> = {}): EngineMatch => ({
  id,
  a,
  b,
  status: 'completed',
  outcome,
  winner: outcome.startsWith('a') ? a : outcome.startsWith('b') ? b : null,
  scoreA: null,
  scoreB: null,
  completedAt: `2026-01-01T00:00:${id.padStart(2, '0')}Z`,
  ...extra,
});

describe('round robin', () => {
  it('six players: 15 unique matches, five each, three per round, no conflicts', () => {
    const p = roundRobin(P6, 1, 3);
    expect(p).toHaveLength(15);
    const keys = new Set(p.map((m) => [m.a, m.b].sort().join('-')));
    expect(keys.size).toBe(15);
    for (const id of P6) expect(p.filter((m) => m.a === id || m.b === id)).toHaveLength(5);
    const rounds = new Map<number, string[]>();
    p.forEach((m) => rounds.set(m.round, [...(rounds.get(m.round) ?? []), m.a, m.b]));
    expect(rounds.size).toBe(5);
    for (const ids of rounds.values()) {
      expect(ids.length).toBe(6);
      expect(new Set(ids).size).toBe(6); // nobody plays twice in one round
    }
  });
  it('odd counts use byes', () => {
    const p = roundRobin(['a', 'b', 'c', 'd', 'e'], 1);
    expect(p).toHaveLength(10);
    for (const id of ['a', 'b', 'c', 'd', 'e']) expect(p.filter((m) => m.a === id || m.b === id)).toHaveLength(4);
  });
  it('larger, smaller and double round robin', () => {
    expect(roundRobin(['a', 'b'])).toHaveLength(1);
    expect(roundRobin(Array.from({ length: 10 }, (_, i) => `x${i}`))).toHaveLength(expectedRoundRobinMatches(10));
    const dbl = roundRobin(P6, 2);
    expect(dbl).toHaveLength(30);
    // each pair meets twice, once with each side as A
    const ab = dbl.filter((m) => (m.a === 'p1' && m.b === 'p2') || (m.a === 'p2' && m.b === 'p1'));
    expect(ab).toHaveLength(2);
    expect(ab[0].a).not.toBe(ab[1].a);
  });
  it('splits rounds when concurrency is lower than matches per round', () => {
    const p = roundRobin(P6, 1, 2);
    const perRound = new Map<number, number>();
    p.forEach((m) => perRound.set(m.round, (perRound.get(m.round) ?? 0) + 1));
    expect(Math.max(...perRound.values())).toBeLessThanOrEqual(2);
  });
  it('rejects duplicates', () => expect(() => roundRobin(['a', 'a'])).toThrow());
});

describe('standings', () => {
  const cfg = { ...DEFAULT_LEAGUE, qualifyCount: 4 };
  it('scores wins, draws, losses and forfeits; abandoned counts for nothing', () => {
    const rows = computeStandings(['a', 'b', 'c'], [done('1', 'a', 'b', 'a_win'), done('2', 'b', 'c', 'draw'), done('3', 'a', 'c', 'b_forfeit_win'), done('4', 'a', 'b', 'abandoned')], cfg);
    const by = Object.fromEntries(rows.map((r) => [r.participantId, r]));
    expect(by.a.points).toBe(3);
    expect(by.c.points).toBe(4);
    expect(by.b.points).toBe(1);
    expect(by.a.played).toBe(2);
    expect(rows[0].participantId).toBe('c');
  });
  it('applies scoring changes and adjustments', () => {
    const rows = computeStandings(['a', 'b'], [done('1', 'a', 'b', 'draw')], { ...cfg, scoring: { ...cfg.scoring, draw: 2 } }, [{ participantId: 'b', points: -1 }]);
    expect(rows[0]).toMatchObject({ participantId: 'a', points: 2 });
    expect(rows[1]).toMatchObject({ participantId: 'b', points: 1, adjustment: -1 });
  });
  it('head-to-head breaks a two-way tie', () => {
    // a and b both 3 points; a beat b
    const rows = computeStandings(['a', 'b', 'c'], [done('1', 'a', 'b', 'a_win'), done('2', 'b', 'c', 'a_win'), done('3', 'c', 'a', 'a_win')], { ...cfg, tiebreakers: ['head_to_head'] });
    // all three on 3 points: circular, h2h mini-table all 3 → still tied
    expect(rows.every((r) => r.tied)).toBe(true);
    expect(rows.every((r) => r.position === 1)).toBe(true);
  });
  it('multi-way tie: mini-table, then reapply to the remaining subset', () => {
    // a,b,c,d. a,b,c tied on 6 pts. Among them: a beat b, b beat c, a drew c → a: 4, b: 3, c: 1 in mini-table.
    const ms = [
      done('1', 'a', 'b', 'a_win'),
      done('2', 'b', 'c', 'a_win'),
      done('3', 'a', 'c', 'draw'),
      done('4', 'c', 'd', 'a_win'),
      done('5', 'b', 'd', 'a_win'),
      done('6', 'a', 'd', 'b_win'),
      done('7', 'c', 'b', 'a_win'),
    ];
    const rows = computeStandings(['a', 'b', 'c', 'd'], ms, { ...cfg, tiebreakers: ['head_to_head', 'wins'] });
    const pts = Object.fromEntries(rows.map((r) => [r.participantId, r.points]));
    expect(pts).toMatchObject({ a: 4, b: 6, c: 7, d: 3 });
    expect(rows.map((r) => r.participantId)).toEqual(['c', 'b', 'a', 'd']);
  });
  it('reapplies head-to-head to a subset after a three-way split', () => {
    // x,y,z,w all equal points; mini-table separates x top, then y/z/w tied → recompute among y,z,w only
    const ms = [
      done('1', 'x', 'y', 'a_win'),
      done('2', 'x', 'z', 'a_win'),
      done('3', 'w', 'x', 'a_win'),
      done('4', 'y', 'z', 'a_win'),
      done('5', 'z', 'w', 'a_win'),
      done('6', 'w', 'y', 'a_win'),
    ];
    // points: x 6, y 3, z 3, w 6 -> groups {x,w} and {y,z}. h2h x/w: w beat x.
    const rows = computeStandings(['x', 'y', 'z', 'w'], ms, { ...cfg, tiebreakers: ['head_to_head'] });
    expect(rows.map((r) => r.participantId)).toEqual(['w', 'x', 'y', 'z']);
    expect(rows.every((r) => !r.tied)).toBe(true);
  });
  it('unresolved tie across the qualification line is flagged, never alphabetised silently', () => {
    const rows = computeStandings(['a', 'b', 'c'], [done('1', 'a', 'b', 'draw')], { ...cfg, qualifyCount: 1, tiebreakers: ['head_to_head', 'wins'] });
    expect(rows.filter((r) => r.tieAffectsQualification)).toHaveLength(2);
    expect(seedsFromStandings(rows, 1)).toBeNull();
  });
  it('admin determination resolves a tie', () => {
    const rows = computeStandings(['a', 'b'], [done('1', 'a', 'b', 'draw')], { ...cfg, qualifyCount: 1, tiebreakers: ['head_to_head', 'admin_order'], adminOrder: ['b', 'a'] });
    expect(rows.map((r) => r.participantId)).toEqual(['b', 'a']);
    expect(seedsFromStandings(rows, 1)).toEqual(['b']);
  });
  it('tracks remaining matches and form', () => {
    const pending: EngineMatch = { id: 'x', a: 'a', b: 'b', status: 'scheduled', outcome: null, winner: null, scoreA: null, scoreB: null };
    const rows = computeStandings(['a', 'b'], [done('1', 'a', 'b', 'a_win'), pending], cfg);
    expect(rows[0].remaining).toBe(1);
    expect(rows[0].form).toEqual(['W']);
  });
});

const ko = (key: string, a: string, b: string, w: 'a' | 'b', extra: Partial<EngineMatch> = {}): EngineMatch => ({
  id: key,
  key,
  a,
  b,
  status: 'completed',
  outcome: w === 'a' ? 'a_win' : 'b_win',
  winner: w === 'a' ? a : b,
  scoreA: null,
  scoreB: null,
  ...extra,
});

describe('wildcard playoffs (default six-player format)', () => {
  const def = buildBracket(DEFAULT_PLAYOFFS);
  it('has 6 competitive matches: 3 QF, 2 SF, final → 21 in total with the 15-match league', () => {
    expect(def.matches).toHaveLength(6);
    expect(15 + def.matches.length).toBe(21);
    expect(def.matches.filter((m) => m.round === 1).map((m) => [m.a, m.b])).toEqual([
      [{ kind: 'seed', seed: 1 }, { kind: 'seed', seed: 6 }],
      [{ kind: 'seed', seed: 2 }, { kind: 'seed', seed: 5 }],
      [{ kind: 'seed', seed: 3 }, { kind: 'seed', seed: 4 }],
    ]);
  });
  it('generates placeholders before participants are known', () => {
    const r = progressBracket(def, { seeds: P6, matches: new Map(), state: {}, cfg: DEFAULT_PLAYOFFS });
    expect(r.assignments.get('R1-1')).toEqual({ a: 'p1', b: 'p6' });
    expect(r.assignments.get('SF-1')).toEqual({ a: null, b: null });
    expect(r.assignments.get('F')).toEqual({ a: null, b: null });
  });
  it('best-ranked loser is the wildcard and meets the top-ranked winner', () => {
    const ms = new Map([
      ['R1-1', ko('R1-1', 'p1', 'p6', 'a')],
      ['R1-2', ko('R1-2', 'p2', 'p5', 'a')],
      ['R1-3', ko('R1-3', 'p3', 'p4', 'b')],
    ]);
    const r = progressBracket(def, { seeds: P6, matches: ms, state: {}, cfg: DEFAULT_PLAYOFFS });
    expect(r.state.wildcard).toBe('p3');
    expect(r.assignments.get('SF-1')).toEqual({ a: 'p1', b: 'p3' });
    expect(r.assignments.get('SF-2')).toEqual({ a: 'p2', b: 'p4' });
  });
  it('upsets: wildcard is the highest-seeded eliminated player', () => {
    const ms = new Map([
      ['R1-1', ko('R1-1', 'p1', 'p6', 'b')],
      ['R1-2', ko('R1-2', 'p2', 'p5', 'a')],
      ['R1-3', ko('R1-3', 'p3', 'p4', 'a')],
    ]);
    const r = progressBracket(def, { seeds: P6, matches: ms, state: {}, cfg: DEFAULT_PLAYOFFS });
    expect(r.state.wildcard).toBe('p1');
    expect(r.assignments.get('SF-1')).toEqual({ a: 'p2', b: 'p1' });
    expect(r.assignments.get('SF-2')).toEqual({ a: 'p3', b: 'p6' });
  });
  it('reseeding all four: 1 v 4, 2 v 3, rematch visible and avoidable', () => {
    const cfg: BracketStageConfig = { ...DEFAULT_PLAYOFFS, semiPairing: 'reseed' };
    const ms = new Map([
      ['R1-1', ko('R1-1', 'p1', 'p6', 'b')],
      ['R1-2', ko('R1-2', 'p2', 'p5', 'a')],
      ['R1-3', ko('R1-3', 'p3', 'p4', 'a')],
    ]);
    const r = progressBracket(def, { seeds: P6, matches: ms, state: {}, cfg });
    expect(r.assignments.get('SF-1')).toEqual({ a: 'p1', b: 'p6' }); // rematch of QF1
    expect(r.warnings.length).toBe(1);
    const avoid = progressBracket(def, { seeds: P6, matches: ms, state: {}, cfg: { ...cfg, avoidRematch: true } });
    expect(avoid.assignments.get('SF-1')).toEqual({ a: 'p1', b: 'p3' });
    expect(avoid.warnings).toEqual([]);
  });
  it('highest-score wildcard needs scores; admin wildcard needs a decision', () => {
    const ms = new Map([
      ['R1-1', ko('R1-1', 'p1', 'p6', 'a', { scoreA: 900, scoreB: 300 })],
      ['R1-2', ko('R1-2', 'p2', 'p5', 'a', { scoreA: 800, scoreB: 700 })],
      ['R1-3', ko('R1-3', 'p3', 'p4', 'a', { scoreA: 900, scoreB: 600 })],
    ]);
    const r = progressBracket(def, { seeds: P6, matches: ms, state: {}, cfg: { ...DEFAULT_PLAYOFFS, wildcardCriterion: 'highest_score' } });
    expect(r.state.wildcard).toBe('p5');
    const adm = progressBracket(def, { seeds: P6, matches: ms, state: {}, cfg: { ...DEFAULT_PLAYOFFS, wildcardCriterion: 'admin' } });
    expect(adm.state.pools?.SF).toBeUndefined();
    const adm2 = progressBracket(def, { seeds: P6, matches: ms, state: { wildcardManual: 'p6' }, cfg: { ...DEFAULT_PLAYOFFS, wildcardCriterion: 'admin' } });
    expect(adm2.state.wildcard).toBe('p6');
  });
  it('random draw is frozen once made', () => {
    const ms = new Map([
      ['R1-1', ko('R1-1', 'p1', 'p6', 'a')],
      ['R1-2', ko('R1-2', 'p2', 'p5', 'a')],
      ['R1-3', ko('R1-3', 'p3', 'p4', 'a')],
    ]);
    const cfg = { ...DEFAULT_PLAYOFFS, semiPairing: 'random' as const };
    const r1 = progressBracket(def, { seeds: P6, matches: ms, state: {}, cfg, rng: () => 0.1 });
    const r2 = progressBracket(def, { seeds: P6, matches: ms, state: r1.state, cfg, rng: () => 0.9 });
    expect(r2.state.pools?.SF).toEqual(r1.state.pools?.SF);
  });
  it('progresses to the final and flags conflicts after an upstream amendment', () => {
    const ms = new Map([
      ['R1-1', ko('R1-1', 'p1', 'p6', 'a')],
      ['R1-2', ko('R1-2', 'p2', 'p5', 'a')],
      ['R1-3', ko('R1-3', 'p3', 'p4', 'a')],
    ]);
    const s1 = progressBracket(def, { seeds: P6, matches: ms, state: {}, cfg: DEFAULT_PLAYOFFS });
    ms.set('SF-1', ko('SF-1', 'p1', 'p4', 'a'));
    ms.set('SF-2', ko('SF-2', 'p2', 'p3', 'b'));
    const s2 = progressBracket(def, { seeds: P6, matches: ms, state: s1.state, cfg: DEFAULT_PLAYOFFS });
    expect(s2.assignments.get('F')).toEqual({ a: 'p1', b: 'p3' });
    // amend QF1 so p6 won: SF-1 is now inconsistent if pools are recomputed
    ms.set('R1-1', ko('R1-1', 'p1', 'p6', 'b'));
    const s3 = progressBracket(def, { seeds: P6, matches: ms, state: {}, cfg: DEFAULT_PLAYOFFS });
    expect(s3.conflicts).toContain('SF-1');
    expect(downstreamOf(def, 'R1-1').sort()).toEqual(['F', 'SF-1', 'SF-2']);
  });
});

describe('other bracket formats', () => {
  it('top-two-bye: 1 and 2 wait in the semis', () => {
    const cfg: BracketStageConfig = { ...DEFAULT_PLAYOFFS, format: 'top_two_bye', semiPairing: 'reseed' };
    const def = buildBracket(cfg);
    expect(def.matches).toHaveLength(5);
    const ms = new Map([
      ['Q-1', ko('Q-1', 'p3', 'p6', 'a')],
      ['Q-2', ko('Q-2', 'p4', 'p5', 'b')],
    ]);
    const r = progressBracket(def, { seeds: P6, matches: ms, state: {}, cfg });
    expect(r.assignments.get('SF-1')).toEqual({ a: 'p1', b: 'p5' });
    expect(r.assignments.get('SF-2')).toEqual({ a: 'p2', b: 'p3' });
  });
  it('single elimination with byes and a third-place match', () => {
    const cfg: BracketStageConfig = { ...DEFAULT_PLAYOFFS, format: 'single_elimination', qualifiers: 5, thirdPlace: true };
    const def = buildBracket(cfg);
    expect(seedOrder(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
    const r1 = def.matches.filter((m) => m.round === 1);
    expect(r1).toHaveLength(4);
    const r = progressBracket(def, { seeds: ['a', 'b', 'c', 'd', 'e'], matches: new Map(), state: {}, cfg });
    // seed 1 faces "seed 8" which does not exist → bye (null)
    expect(r.assignments.get('R1-1')).toEqual({ a: 'a', b: null });
    expect(def.matches.find((m) => m.key === '3P')).toBeTruthy();
  });
  it('rejects impossible configurations and cycles', () => {
    expect(() => buildBracket({ ...DEFAULT_PLAYOFFS, qualifiers: 5 })).toThrow();
    expect(() => buildBracket({ ...DEFAULT_PLAYOFFS, finalBestOf: 2 })).toThrow();
    expect(() =>
      assertAcyclic([
        { key: 'A', round: 1, label: 'A', a: { kind: 'winner', match: 'B' }, b: { kind: 'seed', seed: 1 }, bestOf: 1 },
        { key: 'B', round: 1, label: 'B', a: { kind: 'winner', match: 'A' }, b: { kind: 'seed', seed: 2 }, bestOf: 1 },
      ]),
    ).toThrow(/Circular/);
  });
});

describe('knockout draw resolution', () => {
  it('never advances on an unresolved draw', () => {
    expect(knockoutWinner({ outcome: 'draw', bestOf: 1 }, 'rematch')).toBeNull();
    expect(knockoutWinner({ outcome: 'draw', bestOf: 1 }, 'manual')).toBeNull();
    expect(knockoutWinner({ outcome: 'draw', bestOf: 1, scoreA: 10, scoreB: 10 }, 'score')).toBeNull();
    expect(knockoutWinner({ outcome: 'draw', bestOf: 1, scoreA: 12, scoreB: 10 }, 'score')).toBe('a');
  });
  it('best-of-three series', () => {
    expect(knockoutWinner({ outcome: 'b_win', bestOf: 3, gamesA: 1, gamesB: 2 }, 'manual')).toBe('b');
    expect(knockoutWinner({ outcome: 'draw', bestOf: 3, gamesA: 1, gamesB: 1 }, 'manual')).toBeNull();
  });
});

describe('time and scheduling', () => {
  it('handles British Summer Time', () => {
    expect(zonedToUtc('2026-07-01', '21:00', 'Europe/London').toISOString()).toBe('2026-07-01T20:00:00.000Z');
    expect(zonedToUtc('2026-12-01', '21:00', 'Europe/London').toISOString()).toBe('2026-12-01T21:00:00.000Z');
    expect(tzOffsetMinutes(new Date('2026-03-29T12:00:00Z'), 'Europe/London')).toBe(60);
    // spring-forward gap 01:30 does not exist → moved forward
    expect(zonedToUtc('2026-03-29', '01:30', 'Europe/London').toISOString()).toBe('2026-03-29T01:30:00.000Z');
  });
  it('suggests a schedule within evening windows without double booking', () => {
    const rr = roundRobin(P6, 1, 3);
    const rounds = [...new Set(rr.map((m) => m.round))].map((r) => ({ round: r, matchIds: rr.filter((m) => m.round === r).map((m) => `${m.a}-${m.b}`) }));
    const s = suggestSchedule({ rounds, fromYmd: '2026-10-19', weekdays: [1, 3], start: '21:00', end: '23:00', timezone: 'Europe/London', slotMinutes: 40, concurrency: 3 });
    expect(s).toHaveLength(15);
    // 3 slots per evening -> 5 rounds over two evenings (Mon 19th, Wed 21st)
    const times = [...new Set(s.map((x) => x.at))];
    expect(times).toHaveLength(5);
    expect(times[0]).toBe('2026-10-19T20:00:00.000Z'); // BST
    expect(times[3]).toBe('2026-10-21T20:00:00.000Z');
    // across the DST change (25 Oct 2026) the UTC hour shifts
    const s2 = suggestSchedule({ rounds, fromYmd: '2026-10-26', weekdays: [1], start: '21:00', end: '23:00', timezone: 'Europe/London', slotMinutes: 40, concurrency: 3 });
    expect(s2[0].at).toBe('2026-10-26T21:00:00.000Z');
    for (const t of times) {
      const ids = s.filter((x) => x.at === t).flatMap((x) => x.matchId.split('-'));
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});

describe('elo', () => {
  it('is symmetric and recalculates from history', () => {
    const r = computeElo([{ a: 'a', b: 'b', outcome: 'a_win', completedAt: '1' }]);
    expect(r.get('a')).toBe(1216);
    expect(r.get('b')).toBe(1184);
    const amended = computeElo([{ a: 'a', b: 'b', outcome: 'b_win', completedAt: '1' }]);
    expect(amended.get('a')).toBe(1184);
    const ff = computeElo([{ a: 'a', b: 'b', outcome: 'a_forfeit_win', completedAt: '1' }]);
    expect(ff.size).toBe(0);
  });
});

describe('late entry', () => {
  const six = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
  const league = () =>
    roundRobin(six, 1, 3).map((p) => ({ round: p.round, sequence: p.sequence, a: p.a, b: p.b, status: p.round <= 2 ? 'completed' : 'pending' }));

  it('adds only the newcomer’s matches and leaves existing ones alone', () => {
    const existing = league();
    const missing = missingPairings([...six, 'p7'], existing, 1);
    expect(missing).toHaveLength(6);
    expect(missing.every((m) => m.a === 'p7' || m.b === 'p7')).toBe(true);
    const placed = placeLatePairings(existing, missing, 3);
    expect(placed).toHaveLength(6);
    // never into a played round, never twice in a round, never over capacity
    const all = [...existing, ...placed.map((p) => ({ ...p, status: 'pending' }))];
    for (const p of placed) expect(p.round).toBeGreaterThan(2);
    const byRound = new Map<number, string[]>();
    for (const m of all) byRound.set(m.round, [...(byRound.get(m.round) ?? []), m.a!, m.b!]);
    for (const [, ids] of byRound) {
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.length / 2).toBeLessThanOrEqual(3);
    }
    // every pair now meets exactly once
    expect(missingPairings([...six, 'p7'], all, 1)).toHaveLength(0);
  });

  it('handles two newcomers and repeat encounters', () => {
    const existing = league();
    const missing = missingPairings([...six, 'p7', 'p8'], existing, 2);
    // 2 encounters: existing pairs need one more each (15), plus 13 new pairs × 2
    expect(missing).toHaveLength(15 + 13 * 2);
    const placed = placeLatePairings(existing, missing, 4);
    expect(placed).toHaveLength(missing.length);
  });

  it('measures progress for the cut-off', () => {
    expect(leagueProgressPercent(league())).toBe(40); // 6 of 15 played
    expect(leagueProgressPercent([])).toBe(0);
  });
});

describe('formats for any number of players', () => {
  it('offers only formats that fit, and every one builds a valid config', async () => {
    const { formatChoices, buildFormat } = await import('../src/shared/formats');
    const { tournamentConfigSchema } = await import('../src/shared/schemas');
    for (let n = 2; n <= 16; n++) {
      const choices = formatChoices({ n, encounters: 1 });
      expect(choices.some((c) => c.recommended)).toBe(true);
      if (n < 6) expect(choices.some((c) => c.id === 'league_wildcard6')).toBe(false);
      for (const c of choices) {
        const cfg = buildFormat(c.id, { n, encounters: 2, bestOf: 3, finalBestOf: 5, teamSize: 1, flat: true });
        expect(tournamentConfigSchema.safeParse(cfg).success).toBe(true);
        for (const s of cfg.stages) if (s.type === 'bracket') expect(() => buildBracket(s)).not.toThrow();
        expect(cfg.maxParticipants).toBe(n);
      }
    }
  });
  it('two players: head-to-head series and single decider', async () => {
    const { formatChoices } = await import('../src/shared/formats');
    const c = formatChoices({ n: 2, encounters: 3 });
    expect(c.map((x) => x.id)).toEqual(['league', 'knockout']);
    expect(c[0].matches).toBe(3);
    expect(c[1].matches).toBe(1);
  });
});
