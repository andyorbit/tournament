export interface Pairing {
  round: number;
  sequence: number;
  a: string;
  b: string;
}

/**
 * Round-robin pairings using the circle (Berger) method.
 * - Odd participant counts get a bye each round (the bye is simply omitted).
 * - `encounters` > 1 repeats the cycle with sides swapped.
 * - `concurrency` splits a round whose match count exceeds the simultaneous capacity
 *   into several sub-rounds, so no round ever needs more than `concurrency` rooms.
 * A participant never appears twice in one round.
 */
export function roundRobin(ids: string[], encounters = 1, concurrency = Infinity): Pairing[] {
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate participants');
  if (ids.length < 2) return [];
  if (encounters < 1) throw new Error('Encounters must be at least 1');
  const cap = Math.max(1, Math.floor(concurrency));
  const list: (string | null)[] = [...ids];
  if (list.length % 2 === 1) list.push(null);
  const n = list.length;
  const baseRounds: [string, string][][] = [];
  let arr = [...list];
  for (let r = 0; r < n - 1; r++) {
    const round: [string, string][] = [];
    for (let i = 0; i < n / 2; i++) {
      const x = arr[i];
      const y = arr[n - 1 - i];
      if (x && y) round.push(r % 2 === 0 || i > 0 ? [x, y] : [y, x]);
    }
    baseRounds.push(round);
    // rotate all but the first
    arr = [arr[0], arr[n - 1], ...arr.slice(1, n - 1)];
  }
  const out: Pairing[] = [];
  let roundNo = 0;
  for (let e = 0; e < encounters; e++) {
    for (const round of baseRounds) {
      for (let i = 0; i < round.length; i += cap) {
        roundNo++;
        round.slice(i, i + cap).forEach(([x, y], idx) => {
          const [a, b] = e % 2 === 0 ? [x, y] : [y, x];
          out.push({ round: roundNo, sequence: idx + 1, a, b });
        });
      }
    }
  }
  return out;
}

export function expectedRoundRobinMatches(n: number, encounters = 1): number {
  return (n * (n - 1) * encounters) / 2;
}
