import type { Outcome } from './types';

export interface EloMatch {
  a: string;
  b: string;
  outcome: Outcome;
  completedAt: string;
}

/**
 * Standard Elo. Expected score E = 1 / (1 + 10^((Rb - Ra) / 400)).
 * Win = 1, draw = 0.5, loss = 0. Forfeits and abandoned matches are excluded because
 * they say nothing about playing strength. Ratings are always recomputed from the full,
 * chronologically ordered history, so correcting an old result updates every later rating.
 */
export function computeElo(matches: EloMatch[], initial = 1200, k = 32): Map<string, number> {
  const r = new Map<string, number>();
  const get = (id: string) => r.get(id) ?? initial;
  for (const m of [...matches].sort((x, y) => x.completedAt.localeCompare(y.completedAt))) {
    let sa: number;
    if (m.outcome === 'a_win') sa = 1;
    else if (m.outcome === 'b_win') sa = 0;
    else if (m.outcome === 'draw') sa = 0.5;
    else continue;
    const ra = get(m.a);
    const rb = get(m.b);
    const ea = 1 / (1 + 10 ** ((rb - ra) / 400));
    r.set(m.a, ra + k * (sa - ea));
    r.set(m.b, rb + k * (1 - sa - (1 - ea)));
  }
  return r;
}
