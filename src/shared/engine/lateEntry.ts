import type { Pairing } from './roundRobin';

export interface ExistingLeagueMatch {
  round: number;
  sequence: number;
  a: string | null;
  b: string | null;
  status: string;
}

const STARTED = new Set(['in_progress', 'completed', 'needs_resolution']);
const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Matches a league still needs so that every active participant meets every other
 * `encounters` times, given the matches that already exist (cancelled ones don't count).
 * Sides alternate on repeat encounters.
 */
export function missingPairings(ids: string[], existing: ExistingLeagueMatch[], encounters: number): { a: string; b: string }[] {
  const have = new Map<string, number>();
  for (const m of existing) {
    if (!m.a || !m.b || m.status === 'cancelled' || m.status === 'bye') continue;
    const k = pairKey(m.a, m.b);
    have.set(k, (have.get(k) ?? 0) + 1);
  }
  const out: { a: string; b: string }[] = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const k = pairKey(ids[i], ids[j]);
      const need = encounters - (have.get(k) ?? 0);
      for (let e = 0; e < need; e++) {
        const flip = ((have.get(k) ?? 0) + e) % 2 === 1;
        out.push(flip ? { a: ids[j], b: ids[i] } : { a: ids[i], b: ids[j] });
      }
    }
  }
  return out;
}

/**
 * Places missing pairings without moving any existing match:
 * 1. into rounds that haven't started yet (no match in them started or played), where both
 *    players are free and the round has fewer than `concurrency` matches;
 * 2. otherwise into new catch-up rounds after the last round.
 * Players with the most missing matches are placed first, so the backlog is spread evenly.
 */
export function placeLatePairings(existing: ExistingLeagueMatch[], missing: { a: string; b: string }[], concurrency: number): Pairing[] {
  const cap = Math.max(1, Math.floor(concurrency));
  const rounds = new Map<number, { busy: Set<string>; count: number; maxSeq: number; open: boolean }>();
  for (const m of existing) {
    if (m.status === 'cancelled') continue;
    const r = rounds.get(m.round) ?? { busy: new Set<string>(), count: 0, maxSeq: 0, open: true };
    if (m.a) r.busy.add(m.a);
    if (m.b) r.busy.add(m.b);
    r.count++;
    r.maxSeq = Math.max(r.maxSeq, m.sequence);
    if (STARTED.has(m.status)) r.open = false;
    rounds.set(m.round, r);
  }
  // A round is only open if no later-or-equal round has started either (don't fill the past).
  const lastStarted = Math.max(0, ...[...rounds.entries()].filter(([, r]) => !r.open).map(([n]) => n));
  for (const [n, r] of rounds) if (n <= lastStarted) r.open = false;

  const load = new Map<string, number>();
  for (const p of missing) {
    load.set(p.a, (load.get(p.a) ?? 0) + 1);
    load.set(p.b, (load.get(p.b) ?? 0) + 1);
  }
  const queue = [...missing].sort((x, y) => Math.max(load.get(y.a)!, load.get(y.b)!) - Math.max(load.get(x.a)!, load.get(x.b)!));

  const out: Pairing[] = [];
  for (const p of queue) {
    const order = [...rounds.keys()].sort((x, y) => x - y);
    let target = order.find((n) => {
      const r = rounds.get(n)!;
      return r.open && r.count < cap && !r.busy.has(p.a) && !r.busy.has(p.b);
    });
    if (target === undefined) {
      target = Math.max(0, ...order) + 1;
      rounds.set(target, { busy: new Set(), count: 0, maxSeq: 0, open: true });
    }
    const r = rounds.get(target)!;
    r.busy.add(p.a);
    r.busy.add(p.b);
    r.count++;
    r.maxSeq++;
    out.push({ round: target, sequence: r.maxSeq, a: p.a, b: p.b });
  }
  return out.sort((x, y) => x.round - y.round || x.sequence - y.sequence);
}

/** Share of league matches already played or started, 0–100. */
export function leagueProgressPercent(existing: ExistingLeagueMatch[]): number {
  const real = existing.filter((m) => m.status !== 'cancelled' && m.status !== 'bye');
  if (!real.length) return 0;
  return Math.round((100 * real.filter((m) => STARTED.has(m.status)).length) / real.length);
}
