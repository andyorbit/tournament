import type { BracketDef, BracketMatchDef, BracketStageConfig, BracketState, EngineMatch, SlotSource } from './types';

const seed = (n: number): SlotSource => ({ kind: 'seed', seed: n });
const W = (m: string): SlotSource => ({ kind: 'winner', match: m });
const L = (m: string): SlotSource => ({ kind: 'loser', match: m });
const P = (pool: string, pick: number): SlotSource => ({ kind: 'pool', pool, pick });

/** Standard seeding order for a power-of-two bracket, e.g. 8 -> [1,8,4,5,2,7,3,6]. */
export function seedOrder(size: number): number[] {
  let order = [1];
  while (order.length < size) {
    const n = order.length * 2;
    order = order.flatMap((s) => [s, n + 1 - s]);
  }
  return order;
}

export function validateBracketConfig(cfg: BracketStageConfig): string[] {
  const errs: string[] = [];
  if (cfg.format === 'wildcard_six' && cfg.qualifiers !== 6) errs.push('The wildcard playoff format needs exactly 6 qualifiers.');
  if (cfg.format === 'top_two_bye' && cfg.qualifiers !== 6) errs.push('The top-two-bye playoff format needs exactly 6 qualifiers.');
  if (cfg.format === 'single_elimination' && (cfg.qualifiers < 2 || cfg.qualifiers > 64)) errs.push('Single elimination supports 2–64 qualifiers.');
  for (const b of [cfg.bestOf, cfg.semiBestOf, cfg.finalBestOf]) if (b < 1 || b % 2 === 0) errs.push('Series lengths must be odd (1, 3, 5…).');
  if (cfg.format !== 'wildcard_six' && cfg.semiPairing === 'top_vs_wildcard') {
    // harmless: treated as reseed when there is no wildcard
  }
  return errs;
}

/** Build the static bracket graph. Participants are resolved later from sources. */
export function buildBracket(cfg: BracketStageConfig): BracketDef {
  const errs = validateBracketConfig(cfg);
  if (errs.length) throw new Error(errs.join(' '));
  const m: BracketMatchDef[] = [];
  const pools: BracketDef['pools'] = [];
  if (cfg.format === 'wildcard_six') {
    m.push({ key: 'R1-1', round: 1, label: 'Quarter-final 1 (1 v 6)', a: seed(1), b: seed(6), bestOf: cfg.bestOf });
    m.push({ key: 'R1-2', round: 1, label: 'Quarter-final 2 (2 v 5)', a: seed(2), b: seed(5), bestOf: cfg.bestOf });
    m.push({ key: 'R1-3', round: 1, label: 'Quarter-final 3 (3 v 4)', a: seed(3), b: seed(4), bestOf: cfg.bestOf });
    pools.push({ key: 'SF', entrants: [W('R1-1'), W('R1-2'), W('R1-3')], wildcardFrom: ['R1-1', 'R1-2', 'R1-3'] });
    m.push({ key: 'SF-1', round: 2, label: 'Semi-final 1', a: P('SF', 0), b: P('SF', 3), bestOf: cfg.semiBestOf });
    m.push({ key: 'SF-2', round: 2, label: 'Semi-final 2', a: P('SF', 1), b: P('SF', 2), bestOf: cfg.semiBestOf });
    m.push({ key: 'F', round: 3, label: 'Grand Final', a: W('SF-1'), b: W('SF-2'), bestOf: cfg.finalBestOf });
    if (cfg.thirdPlace) m.push({ key: '3P', round: 3, label: 'Third-place match', a: L('SF-1'), b: L('SF-2'), bestOf: cfg.bestOf });
  } else if (cfg.format === 'top_two_bye') {
    m.push({ key: 'Q-1', round: 1, label: 'Qualifier 1 (3 v 6)', a: seed(3), b: seed(6), bestOf: cfg.bestOf });
    m.push({ key: 'Q-2', round: 1, label: 'Qualifier 2 (4 v 5)', a: seed(4), b: seed(5), bestOf: cfg.bestOf });
    pools.push({ key: 'SF', entrants: [seed(1), seed(2), W('Q-1'), W('Q-2')] });
    m.push({ key: 'SF-1', round: 2, label: 'Semi-final 1', a: P('SF', 0), b: P('SF', 3), bestOf: cfg.semiBestOf });
    m.push({ key: 'SF-2', round: 2, label: 'Semi-final 2', a: P('SF', 1), b: P('SF', 2), bestOf: cfg.semiBestOf });
    m.push({ key: 'F', round: 3, label: 'Grand Final', a: W('SF-1'), b: W('SF-2'), bestOf: cfg.finalBestOf });
    if (cfg.thirdPlace) m.push({ key: '3P', round: 3, label: 'Third-place match', a: L('SF-1'), b: L('SF-2'), bestOf: cfg.bestOf });
  } else {
    const n = cfg.qualifiers;
    let size = 1;
    while (size < n) size *= 2;
    const rounds = Math.log2(size);
    const order = seedOrder(size);
    const label = (r: number, i: number) => {
      const left = rounds - r;
      if (left === 0) return 'Grand Final';
      if (left === 1) return `Semi-final ${i}`;
      if (left === 2) return `Quarter-final ${i}`;
      return `Round ${r} · Match ${i}`;
    };
    const bo = (r: number) => (r === rounds ? cfg.finalBestOf : r === rounds - 1 ? cfg.semiBestOf : cfg.bestOf);
    let prev: string[] = [];
    for (let r = 1; r <= rounds; r++) {
      const cur: string[] = [];
      const count = size / 2 ** r;
      for (let i = 0; i < count; i++) {
        const key = r === rounds ? 'F' : `R${r}-${i + 1}`;
        const a = r === 1 ? seed(order[i * 2]) : W(prev[i * 2]);
        const b = r === 1 ? seed(order[i * 2 + 1]) : W(prev[i * 2 + 1]);
        m.push({ key, round: r, label: label(r, i + 1), a, b, bestOf: bo(r) });
        cur.push(key);
      }
      prev = cur;
    }
    if (cfg.thirdPlace && rounds >= 2) {
      const semis = m.filter((x) => x.round === rounds - 1).map((x) => x.key);
      m.push({ key: '3P', round: rounds, label: 'Third-place match', a: L(semis[0]), b: L(semis[1]), bestOf: cfg.bestOf });
    }
  }
  assertAcyclic(m);
  return { matches: m, pools };
}

function deps(s: SlotSource, pools: Map<string, string[]>): string[] {
  if (s.kind === 'winner' || s.kind === 'loser') return [s.match];
  if (s.kind === 'pool') return pools.get(s.pool) ?? [];
  return [];
}

/** Throws when a bracket references an unknown match or contains a cycle. */
export function assertAcyclic(defs: BracketMatchDef[], poolDeps: Map<string, string[]> = new Map()): void {
  const keys = new Set(defs.map((d) => d.key));
  const graph = new Map(defs.map((d) => [d.key, [...deps(d.a, poolDeps), ...deps(d.b, poolDeps)]]));
  for (const [k, ds] of graph) for (const d of ds) if (!keys.has(d)) throw new Error(`Match ${k} depends on unknown match ${d}`);
  const state = new Map<string, number>();
  const visit = (k: string) => {
    if (state.get(k) === 2) return;
    if (state.get(k) === 1) throw new Error(`Circular stage dependency at ${k}`);
    state.set(k, 1);
    graph.get(k)!.forEach(visit);
    state.set(k, 2);
  };
  keys.forEach(visit);
}

export interface ResolveContext {
  seeds: string[]; // participant ids in seed order (index 0 = seed 1)
  matches: Map<string, EngineMatch>; // by bracket key
  state: BracketState;
  cfg: BracketStageConfig;
  rng?: () => number;
}

export function loserOf(m: EngineMatch): string | null {
  if (!m.winner || !m.a || !m.b) return null;
  return m.winner === m.a ? m.b : m.a;
}

/** Previously-played pairings in this bracket, for rematch detection. */
function metBefore(ctx: ResolveContext, x: string, y: string): boolean {
  for (const m of ctx.matches.values()) {
    if ((m.a === x && m.b === y) || (m.a === y && m.b === x)) return true;
  }
  return false;
}

function shuffle<T>(arr: T[], rng: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Resolve the wildcard for a pool. Returns undefined while not yet determinable. */
export function resolveWildcard(def: BracketDef['pools'][number], ctx: ResolveContext): string | null | undefined {
  if (!def.wildcardFrom) return null;
  if (ctx.state.wildcard) return ctx.state.wildcard;
  const ms = def.wildcardFrom.map((k) => ctx.matches.get(k));
  if (ms.some((m) => !m || m.status !== 'completed' || !m.winner)) return undefined;
  const losers = ms.map((m) => ({ m: m!, id: loserOf(m!)! }));
  const seedOf = (id: string) => ctx.seeds.indexOf(id);
  switch (ctx.cfg.wildcardCriterion) {
    case 'best_ranked_loser':
      return losers.sort((x, y) => seedOf(x.id) - seedOf(y.id))[0].id;
    case 'highest_score': {
      const scored = losers.map((l) => ({ id: l.id, s: l.m.a === l.id ? l.m.scoreA : l.m.scoreB }));
      if (scored.some((x) => typeof x.s !== 'number')) return undefined; // needs scores, or admin decision
      const best = Math.max(...scored.map((x) => x.s as number));
      const top = scored.filter((x) => x.s === best);
      return top.length === 1 ? top[0].id : undefined; // tie -> admin decides
    }
    case 'random':
      return losers[Math.floor((ctx.rng ?? Math.random)() * losers.length)].id;
    case 'admin':
      return ctx.state.wildcardManual ?? undefined;
  }
}

/**
 * Resolve a pool into an ordered entrant list. Matches pick (0 v 3) and (1 v 2), so:
 * - top_vs_wildcard: qualifying winners by league seed, wildcard last → best winner meets the wildcard.
 * - reseed: all entrants (incl. wildcard) by league seed → 1 v 4, 2 v 3.
 * - random: random order (stored once, never redrawn).
 * - manual: administrator-provided order.
 * With avoidRematch, if a default semi-final repeats an earlier bracket meeting and swapping
 * picks 2 and 3 avoids every rematch, the swap is made; otherwise the rematch stands and a
 * warning is recorded for the bracket preview.
 */
export function resolvePool(def: BracketDef['pools'][number], ctx: ResolveContext): string[] | undefined {
  if (ctx.state.pools?.[def.key]) return ctx.state.pools[def.key];
  const direct: string[] = [];
  for (const s of def.entrants) {
    const r = resolveSlot(s, ctx);
    if (!r) return undefined;
    direct.push(r);
  }
  const wc = resolveWildcard(def, ctx);
  if (wc === undefined) return undefined;
  const seedOf = (id: string) => ctx.seeds.indexOf(id);
  let order: string[];
  const pairing = ctx.cfg.semiPairing;
  if (pairing === 'manual') {
    const manual = ctx.state.poolManual?.[def.key];
    if (!manual) return undefined;
    order = manual;
  } else if (pairing === 'random') {
    order = shuffle(wc ? [...direct, wc] : direct, ctx.rng ?? Math.random);
  } else if (pairing === 'top_vs_wildcard' && wc) {
    order = [...[...direct].sort((x, y) => seedOf(x) - seedOf(y)), wc];
  } else {
    order = [...direct, ...(wc ? [wc] : [])].sort((x, y) => seedOf(x) - seedOf(y));
  }
  if (ctx.cfg.avoidRematch && order.length === 4 && pairing !== 'manual') {
    const rematch = (o: string[]) => metBefore(ctx, o[0], o[3]) || metBefore(ctx, o[1], o[2]);
    if (rematch(order)) {
      const alt = [order[0], order[1], order[3], order[2]];
      if (!rematch(alt)) order = alt;
    }
  }
  return order;
}

export function resolveSlot(s: SlotSource, ctx: ResolveContext): string | null {
  switch (s.kind) {
    case 'seed':
      return ctx.seeds[s.seed - 1] ?? null;
    case 'winner': {
      const m = ctx.matches.get(s.match);
      if (!m) return null;
      if (m.status === 'bye') return m.a ?? m.b;
      return m.status === 'completed' ? m.winner : null;
    }
    case 'loser': {
      const m = ctx.matches.get(s.match);
      return m && m.status === 'completed' ? loserOf(m) : null;
    }
    case 'pool':
      return ctx.state.pools?.[s.pool]?.[s.pick] ?? null;
  }
}

/** Rematch warnings for the current resolved pools, for display in the bracket preview. */
export function rematchWarnings(def: BracketDef, ctx: ResolveContext): string[] {
  const out: string[] = [];
  for (const md of def.matches) {
    if (md.a.kind !== 'pool') continue;
    const a = resolveSlot(md.a, ctx);
    const b = resolveSlot(md.b, ctx);
    if (!a || !b) continue;
    const earlier = [...ctx.matches.values()].some(
      (m) => m.key !== md.key && ((m.a === a && m.b === b) || (m.a === b && m.b === a)) && m.status === 'completed',
    );
    if (earlier) out.push(`${md.label} is a rematch of an earlier playoff match.`);
  }
  return out;
}
