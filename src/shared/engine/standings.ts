import type { EngineMatch, LeagueStageConfig, Outcome, ScoringConfig, Tiebreaker } from './types';

export interface StandingRow {
  participantId: string;
  position: number;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  forfeitsWon: number;
  forfeitsLost: number;
  remaining: number;
  points: number;
  adjustment: number;
  scoreFor: number;
  scoreAgainst: number;
  scoreDiff: number;
  form: ('W' | 'D' | 'L')[]; // most recent last
  tied: boolean; // still level after every tiebreaker
  qualifies: boolean;
  /** True when an unresolved tie straddles the qualification boundary. */
  tieAffectsQualification: boolean;
}

interface Tally {
  points: number;
  wins: number;
  draws: number;
  losses: number;
  fw: number;
  fl: number;
  played: number;
  sf: number;
  sa: number;
}

/** Result for side A: points and W/D/L classification. Abandoned matches count for nothing. */
export function sidePoints(outcome: Outcome, side: 'a' | 'b', s: ScoringConfig): { pts: number; res: 'W' | 'D' | 'L' | null; forfeit: boolean } {
  const mine = side === 'a' ? 'a' : 'b';
  switch (outcome) {
    case 'draw':
      return { pts: s.draw, res: 'D', forfeit: false };
    case 'a_win':
    case 'b_win':
      return outcome[0] === mine ? { pts: s.win, res: 'W', forfeit: false } : { pts: s.loss, res: 'L', forfeit: false };
    case 'a_forfeit_win':
    case 'b_forfeit_win':
      return outcome[0] === mine ? { pts: s.forfeitWin, res: 'W', forfeit: true } : { pts: s.forfeitLoss, res: 'L', forfeit: true };
    case 'abandoned':
      return { pts: 0, res: null, forfeit: false };
  }
}

function tally(ids: string[], matches: EngineMatch[], scoring: ScoringConfig, restrictTo?: Set<string>): Map<string, Tally> {
  const t = new Map<string, Tally>(ids.map((id) => [id, { points: 0, wins: 0, draws: 0, losses: 0, fw: 0, fl: 0, played: 0, sf: 0, sa: 0 }]));
  for (const m of matches) {
    if (m.status !== 'completed' || !m.outcome || !m.a || !m.b) continue;
    if (restrictTo && !(restrictTo.has(m.a) && restrictTo.has(m.b))) continue;
    for (const side of ['a', 'b'] as const) {
      const id = side === 'a' ? m.a : m.b;
      const row = t.get(id);
      if (!row) continue;
      const r = sidePoints(m.outcome, side, scoring);
      if (r.res === null) continue;
      row.played++;
      row.points += r.pts;
      if (r.res === 'W') r.forfeit ? row.fw++ : row.wins++;
      if (r.res === 'D') row.draws++;
      if (r.res === 'L') r.forfeit ? row.fl++ : row.losses++;
      const mineScore = side === 'a' ? m.scoreA : m.scoreB;
      const theirs = side === 'a' ? m.scoreB : m.scoreA;
      if (typeof mineScore === 'number' && typeof theirs === 'number') {
        row.sf += mineScore;
        row.sa += theirs;
      }
    }
  }
  return t;
}

/**
 * League standings, computed only from completed results plus explicit adjustments.
 *
 * Ranking: points first, then the configured tiebreakers in order. When a criterion
 * splits a tied group into smaller groups, each smaller group that is still tied is
 * re-ranked from the FIRST tiebreaker again (so head-to-head is recomputed among only
 * the remaining tied participants). When a criterion does not separate anyone, the next
 * criterion is tried. If every criterion is exhausted the participants remain tied: they
 * share a position and, if that tie crosses the qualification line, the row is flagged so
 * an administrator must decide. Alphabetical order is used only for display, never for
 * qualification.
 */
export function computeStandings(
  participantIds: string[],
  matches: EngineMatch[],
  cfg: Pick<LeagueStageConfig, 'scoring' | 'tiebreakers' | 'qualifyCount' | 'adminOrder'>,
  adjustments: { participantId: string; points: number }[] = [],
  displayName: (id: string) => string = (id) => id,
): StandingRow[] {
  const base = tally(participantIds, matches, cfg.scoring);
  const adj = new Map<string, number>();
  for (const a of adjustments) adj.set(a.participantId, (adj.get(a.participantId) ?? 0) + a.points);
  const total = (id: string) => base.get(id)!.points + (adj.get(id) ?? 0);

  const value = (crit: Tiebreaker, group: string[]): Map<string, number | null> => {
    const out = new Map<string, number | null>();
    if (crit === 'head_to_head') {
      const mini = tally(group, matches, cfg.scoring, new Set(group));
      group.forEach((id) => out.set(id, mini.get(id)!.points));
    } else if (crit === 'wins') {
      group.forEach((id) => out.set(id, base.get(id)!.wins + base.get(id)!.fw));
    } else if (crit === 'score_diff') {
      group.forEach((id) => out.set(id, base.get(id)!.sf - base.get(id)!.sa));
    } else if (crit === 'admin_order') {
      const order = cfg.adminOrder ?? [];
      group.forEach((id) => {
        const i = order.indexOf(id);
        out.set(id, i === -1 ? null : -i);
      });
    }
    return out;
  };

  // Returns ordered list of tie-groups (each inner array = participants sharing a rank).
  const rank = (group: string[], critIdx: number): string[][] => {
    if (group.length <= 1) return [group];
    const crits = cfg.tiebreakers;
    if (critIdx >= crits.length) return [group];
    const vals = value(crits[critIdx], group);
    if ([...vals.values()].some((v) => v === null)) {
      // admin_order incomplete: separate those with a value, keep the rest tied
      const known = group.filter((id) => vals.get(id) !== null);
      const unknown = group.filter((id) => vals.get(id) === null);
      if (known.length === 0) return rank(group, critIdx + 1);
      const ordered = known.sort((x, y) => (vals.get(y)! as number) - (vals.get(x)! as number)).map((id) => [id]);
      return [...ordered, ...rank(unknown, 0 + (unknown.length < group.length ? 0 : critIdx + 1))];
    }
    const buckets = new Map<number, string[]>();
    for (const id of group) {
      const v = vals.get(id)!;
      buckets.set(v, [...(buckets.get(v) ?? []), id]);
    }
    if (buckets.size === 1) return rank(group, critIdx + 1);
    return [...buckets.entries()]
      .sort((x, y) => y[0] - x[0])
      .flatMap(([, ids]) => (ids.length === 1 ? [ids] : rank(ids, 0)));
  };

  const byPoints = new Map<number, string[]>();
  for (const id of participantIds) byPoints.set(total(id), [...(byPoints.get(total(id)) ?? []), id]);
  const groups = [...byPoints.entries()].sort((x, y) => y[0] - x[0]).flatMap(([, ids]) => rank(ids, 0));

  const formFor = (id: string) =>
    matches
      .filter((m) => m.status === 'completed' && m.outcome && m.outcome !== 'abandoned' && (m.a === id || m.b === id))
      .sort((x, y) => (x.completedAt ?? '').localeCompare(y.completedAt ?? ''))
      .map((m) => sidePoints(m.outcome!, m.a === id ? 'a' : 'b', cfg.scoring).res!)
      .slice(-5);

  const remainingFor = (id: string) =>
    matches.filter((m) => (m.a === id || m.b === id) && !['completed', 'cancelled', 'bye'].includes(m.status)).length;

  const rows: StandingRow[] = [];
  let pos = 1;
  for (const g of groups) {
    const startPos = pos;
    const endPos = pos + g.length - 1;
    const straddles = g.length > 1 && startPos <= cfg.qualifyCount && endPos > cfg.qualifyCount;
    for (const id of [...g].sort((x, y) => displayName(x).localeCompare(displayName(y)))) {
      const b = base.get(id)!;
      rows.push({
        participantId: id,
        position: startPos,
        played: b.played,
        wins: b.wins + b.fw,
        draws: b.draws,
        losses: b.losses + b.fl,
        forfeitsWon: b.fw,
        forfeitsLost: b.fl,
        remaining: remainingFor(id),
        points: total(id),
        adjustment: adj.get(id) ?? 0,
        scoreFor: b.sf,
        scoreAgainst: b.sa,
        scoreDiff: b.sf - b.sa,
        form: formFor(id),
        tied: g.length > 1,
        qualifies: endPos <= cfg.qualifyCount,
        tieAffectsQualification: straddles,
      });
    }
    pos += g.length;
  }
  return rows;
}

/** Seeds for the next stage. Returns null if an unresolved tie affects qualification. */
export function seedsFromStandings(rows: StandingRow[], count: number): string[] | null {
  if (rows.some((r) => r.tieAffectsQualification)) return null;
  if (rows.slice(0, count).some((r, i, arr) => r.tied && arr.filter((x) => x.position === r.position).length > 1)) {
    // ties fully inside the qualified zone still affect seeding order
    return null;
  }
  return rows.slice(0, count).map((r) => r.participantId);
}
