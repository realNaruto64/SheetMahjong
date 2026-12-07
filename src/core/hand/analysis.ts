import type { Decomposition, Kind } from './types.ts';

/** Terminal and honour kinds that make up a kokushi hand. */
const ORPHANS: readonly Kind[] = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];

/** True when a run can start at this kind (a number tile with two same-suit successors). */
const isRunStart = (kind: Kind): boolean => kind < 27 && kind % 9 <= 6;

type SetBlock = { type: 'run' | 'triplet'; kind: Kind };

export function toCounts(kinds: readonly Kind[]): number[] {
  const counts = Array.from({ length: 34 }, () => 0);
  for (const kind of kinds) counts[kind]++;
  return counts;
}

// --- normal-form shanten ----------------------------------------------------
//
// Every block of the normal form (run, triplet, pair-shaped set start,
// partial run) lives inside one suit, so each suit is solved on its own and
// the suit tables are combined under the 4 - meldCount block budget.
// solveSuit memoizes, per suit, the best coverage for "at most b blocks"
// (b = 0..4), once with a pair block placed inside the suit and once without.
// Single-tile blocks need no search: with k blocks chosen they fill the
// remaining budget from the leftover tiles, so a whole hand covers
// min(covered + sets - k, tiles). A complete form holds 3*sets + 2 tiles and
// the winning draw fills the last gap: shanten = 3*sets + 1 - coverage.

const SUIT_START = [0, 9, 18, 27];
const SUIT_LEN = [9, 9, 9, 7];
const SUIT_SLOTS = 10 * 5 * 5 * 2 * 5; // position, carry counts a/b, pair pending, blocks 0..4
const SUIT_STAMPS = new Int32Array(4 * SUIT_SLOTS);
const SUIT_VALUES = new Int16Array(4 * SUIT_SLOTS);
const INFEASIBLE = -32; // a required pair block cannot be placed in this suit
const UNTOUCHED = -64; // accumulator floor before any transition is merged
let suitStamp = 0;

const suitSets = [0, 1, 2, 3].map(() => new Int16Array(5));
const suitPairSets = [0, 1, 2, 3].map(() => new Int16Array(5));
const folded = new Int16Array(5);

/** Best per-suit coverage tables; memoized on (position, carry a, carry b, pair). */
function solveSuit(counts: readonly number[], start: number, len: number, runs: boolean,
  base: number, i: number, a: number, b: number, pair: number): number {
  const slot = base + (((i * 5 + a) * 5 + b) * 2 + pair) * 5;
  if (SUIT_STAMPS[slot] === suitStamp) return slot;
  SUIT_STAMPS[slot] = suitStamp;
  if (i === len) {
    const value = pair === 1 ? INFEASIBLE : 0;
    for (let k = 0; k < 5; k++) SUIT_VALUES[slot + k] = value;
    return slot;
  }
  for (let k = 0; k < 5; k++) SUIT_VALUES[slot + k] = UNTOUCHED;
  const c2 = i + 2 < len ? counts[start + i + 2] : 0;
  const runHere = runs && i + 2 < len;
  const edgeHere = runs && i + 1 < len;
  // All blocks starting at this kind are decided together: t3 triplets,
  // rn runs, pr pair-shaped set starts, ed two adjacent, ka two with a gap.
  const t3Max = a >= 3 ? 1 : 0;
  for (let t3 = 0; t3 <= t3Max; t3++) {
    const a1 = a - 3 * t3;
    const rnMax = runHere ? Math.min(a1, b, c2) : 0;
    for (let rn = 0; rn <= rnMax; rn++) {
      const a2 = a1 - rn;
      const prMax = a2 >> 1;
      for (let pr = 0; pr <= prMax; pr++) {
        const a3 = a2 - 2 * pr;
        const edMax = edgeHere ? Math.min(a3, b - rn) : 0;
        for (let ed = 0; ed <= edMax; ed++) {
          const a4 = a3 - ed;
          const kaMax = runHere ? Math.min(a4, c2 - rn) : 0;
          for (let ka = 0; ka <= kaMax; ka++) {
            const left = a4 - ka;
            const blocks = t3 + rn + pr + ed + ka;
            const cov = 3 * t3 + 3 * rn + 2 * pr + 2 * ed + 2 * ka;
            const na = b - rn - ed;
            const nb = c2 - rn - ka;
            const next = solveSuit(counts, start, len, runs, base, i + 1, na, nb, pair);
            for (let k = 0; k + blocks <= 4; k++) {
              const value = cov + SUIT_VALUES[next + k];
              if (value > SUIT_VALUES[slot + k + blocks]) SUIT_VALUES[slot + k + blocks] = value;
            }
            if (pair === 1 && left >= 2) {
              const pairNext = solveSuit(counts, start, len, runs, base, i + 1, na, nb, 0);
              for (let k = 0; k + blocks <= 4; k++) {
                const value = cov + 2 + SUIT_VALUES[pairNext + k];
                if (value > SUIT_VALUES[slot + k + blocks]) SUIT_VALUES[slot + k + blocks] = value;
              }
            }
          }
        }
      }
    }
  }
  for (let k = 1; k < 5; k++) {
    if (SUIT_VALUES[slot + k] < SUIT_VALUES[slot + k - 1]) SUIT_VALUES[slot + k] = SUIT_VALUES[slot + k - 1];
  }
  return slot;
}

function normalShanten(counts: readonly number[], sets: number): number {
  let tiles = 0;
  for (let kind = 0; kind < 34; kind++) tiles += counts[kind];
  suitStamp++;
  for (let suit = 0; suit < 4; suit++) {
    const start = SUIT_START[suit];
    const base = suit * SUIT_SLOTS;
    // A real hand never holds five copies of one kind; clamp keeps the memo in range.
    const a0 = Math.min(counts[start], 4);
    const b0 = Math.min(counts[start + 1], 4);
    const setsSlot = solveSuit(counts, start, SUIT_LEN[suit], suit < 3, base, 0, a0, b0, 0);
    const pairSlot = solveSuit(counts, start, SUIT_LEN[suit], suit < 3, base, 0, a0, b0, 1);
    for (let k = 0; k < 5; k++) {
      suitSets[suit][k] = SUIT_VALUES[setsSlot + k];
      suitPairSets[suit][k] = SUIT_VALUES[pairSlot + k];
    }
  }
  let best = UNTOUCHED;
  // host -1: the pair block is a lone candidate tile, which always exists
  // while the set blocks leave any tile uncovered.
  for (let host = -1; host < 4; host++) {
    for (let k = 0; k < 5; k++) folded[k] = 0;
    for (let suit = 0; suit < 4; suit++) {
      const table = host >= 0 && suit === host ? suitPairSets[suit] : suitSets[suit];
      for (let k = 4; k >= 0; k--) {
        let value = folded[k] + table[0];
        for (let j = 1; j <= k; j++) {
          const other = folded[k - j] + table[j];
          if (other > value) value = other;
        }
        folded[k] = value;
      }
    }
    for (let k = 0; k <= sets; k++) {
      const covered = Math.min(folded[k] + (host < 0 ? 1 : 0) + sets - k, tiles);
      if (covered > best) best = covered;
    }
  }
  return 3 * sets + 1 - best;
}

export function shanten(counts: readonly number[], meldCount: number): number {
  const sets = 4 - meldCount;
  const normal = normalShanten(counts, sets);
  if (meldCount > 0) return normal;
  let pairs = 0;
  let singles = 0;
  for (let kind = 0; kind < 34; kind++) {
    if (counts[kind] >= 2) pairs++;
    else if (counts[kind] === 1) singles++;
  }
  // Seven pair blocks; a kind with three or four copies is still one pair,
  // and singles beyond the seventh block cannot become a new pair.
  const chiitoi = 13 - (2 * pairs + Math.min(singles, 7 - pairs));
  const orphanKinds = ORPHANS.filter(kind => counts[kind] > 0).length;
  const kokushi = 13 - orphanKinds - Number(ORPHANS.some(kind => counts[kind] >= 2));
  return Math.min(normal, chiitoi, kokushi);
}

export function decompose(counts: readonly number[], meldCount: number): Decomposition[] {
  const out: Decomposition[] = [];
  const concealed = [...counts];
  const blocks: SetBlock[] = [];
  const seen = new Set<string>();
  const collect = (pair: Kind, left: number): void => {
    if (left === 0) {
      if (concealed.some(count => count !== 0)) return;
      const sorted = blocks.map(block => ({ ...block }))
        .sort((a, b) => a.kind - b.kind || (a.type === b.type ? 0 : a.type === 'run' ? -1 : 1));
      const key = `${pair}|${sorted.map(block => `${block.kind}${block.type}`).join(',')}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ form: 'normal', pair, sets: sorted });
      }
      return;
    }
    let first = 0;
    while (first < 34 && concealed[first] === 0) first++;
    if (first === 34) return;
    if (concealed[first] >= 3) {
      concealed[first] -= 3;
      blocks.push({ type: 'triplet', kind: first });
      collect(pair, left - 1);
      blocks.pop();
      concealed[first] += 3;
    }
    if (isRunStart(first) && concealed[first + 1] > 0 && concealed[first + 2] > 0) {
      concealed[first]--;
      concealed[first + 1]--;
      concealed[first + 2]--;
      blocks.push({ type: 'run', kind: first });
      collect(pair, left - 1);
      blocks.pop();
      concealed[first]++;
      concealed[first + 1]++;
      concealed[first + 2]++;
    }
  };
  const sets = 4 - meldCount;
  for (let pair = 0; pair < 34; pair++) {
    if (concealed[pair] < 2) continue;
    concealed[pair] -= 2;
    collect(pair, sets);
    concealed[pair] += 2;
  }
  if (meldCount === 0) {
    const chiitoi = Array.from({ length: 34 }, (_, kind) => kind as Kind)
      .filter(kind => counts[kind] === 2);
    if (chiitoi.length === 7) out.push({ form: 'chiitoi', pairs: chiitoi });
    let kokushi = true;
    let kokushiPair = -1;
    for (let kind = 0; kind < 34; kind++) {
      const count = counts[kind];
      if (count === 0) continue;
      if (!ORPHANS.includes(kind) || count > 2 || (count === 2 && kokushiPair >= 0)) kokushi = false;
      else if (count === 2) kokushiPair = kind;
    }
    if (kokushi && kokushiPair >= 0 && ORPHANS.every(kind => counts[kind] >= 1)) {
      out.push({ form: 'kokushi', pair: kokushiPair });
    }
  }
  return out;
}

export function waits(counts: readonly number[], meldCount: number): Kind[] {
  // Judged purely on the winning shape: a kind whose four physical copies are
  // already in this hand can still appear in the result.
  const out: Kind[] = [];
  const hand = [...counts];
  for (let kind = 0; kind < 34; kind++) {
    hand[kind]++;
    if (isComplete(hand, meldCount)) out.push(kind);
    hand[kind]--;
  }
  return out;
}

export function isComplete(counts: readonly number[], meldCount: number): boolean {
  return decompose(counts, meldCount).length > 0;
}
