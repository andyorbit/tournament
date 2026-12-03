import { rematchWarnings, resolvePool, resolveSlot, resolveWildcard, type ResolveContext } from './bracket';
import type { BracketDef, BracketState, DrawResolution, Outcome } from './types';

export interface ProgressionResult {
  state: BracketState;
  assignments: Map<string, { a: string | null; b: string | null }>;
  /** Completed matches whose participants no longer match what their sources resolve to. */
  conflicts: string[];
  warnings: string[];
}

/**
 * Recompute who should be in each bracket slot. Pools (semi-final draws, wildcard) are
 * frozen in state once resolved, so random draws are never redrawn. Completed matches
 * are never silently changed: if an upstream amendment means a completed match now has
 * the wrong participants it is reported as a conflict for an administrator to resolve.
 */
export function progressBracket(def: BracketDef, ctx: ResolveContext): ProgressionResult {
  const state: BracketState = { ...ctx.state, pools: { ...(ctx.state.pools ?? {}) } };
  const c: ResolveContext = { ...ctx, state };
  for (const p of def.pools) {
    if (!state.pools![p.key]) {
      const wc = resolveWildcard(p, c);
      if (p.wildcardFrom && wc) state.wildcard = wc;
      const order = resolvePool(p, c);
      if (order) state.pools![p.key] = order;
    }
  }
  const assignments = new Map<string, { a: string | null; b: string | null }>();
  const conflicts: string[] = [];
  for (const md of def.matches) {
    const a = resolveSlot(md.a, c);
    const b = resolveSlot(md.b, c);
    assignments.set(md.key, { a, b });
    const cur = c.matches.get(md.key);
    if (cur && cur.status === 'completed' && (cur.a !== a || cur.b !== b)) conflicts.push(md.key);
  }
  return { state, assignments, conflicts, warnings: rematchWarnings(def, c) };
}

/** Keys of every match downstream of `key` (transitively). Used for "reset affected matches". */
export function downstreamOf(def: BracketDef, key: string): string[] {
  const out = new Set<string>();
  const poolsFed = (k: string) => def.pools.filter((p) => p.entrants.some((e) => 'match' in e && e.match === k) || p.wildcardFrom?.includes(k)).map((p) => p.key);
  const walk = (k: string) => {
    const pools = poolsFed(k);
    for (const md of def.matches) {
      const srcs = [md.a, md.b];
      const hit = srcs.some((s) => ((s.kind === 'winner' || s.kind === 'loser') && s.match === k) || (s.kind === 'pool' && pools.includes(s.pool)));
      if (hit && !out.has(md.key)) {
        out.add(md.key);
        walk(md.key);
      }
    }
  };
  walk(key);
  return [...out];
}

export interface KnockoutReport {
  outcome: Outcome;
  scoreA?: number | null;
  scoreB?: number | null;
  gamesA?: number | null;
  gamesB?: number | null;
  bestOf: number;
}

/**
 * Decide a knockout winner. Never advances anyone on an unresolved draw or on elapsed time.
 * Returns 'a' | 'b' or null (match needs resolution).
 */
export function knockoutWinner(r: KnockoutReport, policy: DrawResolution): 'a' | 'b' | null {
  if (r.bestOf > 1 && typeof r.gamesA === 'number' && typeof r.gamesB === 'number') {
    const need = Math.ceil(r.bestOf / 2);
    if (r.gamesA >= need && r.gamesA > r.gamesB) return 'a';
    if (r.gamesB >= need && r.gamesB > r.gamesA) return 'b';
  }
  switch (r.outcome) {
    case 'a_win':
    case 'a_forfeit_win':
      return 'a';
    case 'b_win':
    case 'b_forfeit_win':
      return 'b';
    case 'draw':
      if (policy === 'score' && typeof r.scoreA === 'number' && typeof r.scoreB === 'number' && r.scoreA !== r.scoreB) {
        return r.scoreA > r.scoreB ? 'a' : 'b';
      }
      return null; // rematch / overtime / moderator decision required
    case 'abandoned':
      return null;
  }
}
