import { describe, expect, it } from 'vitest';
import type { Decomposition, Kind } from '../../src/core/hand/types.ts';
import { decompose, isComplete, shanten, toCounts, waits } from '../../src/core/hand/analysis.ts';
import { makeTiles, tileKind } from '../../src/core/tiles/tiles.ts';

const man = (n: number): Kind => n - 1;
const pin = (n: number): Kind => n + 8;
const sou = (n: number): Kind => n + 17;
const east = 27;
const south = 28;
const west = 29;
const north = 30;
const haku = 31;
const hatsu = 32;
const chun = 33;

const many = (kind: Kind, times: number): Kind[] => Array.from({ length: times }, () => kind);
const run = (from: number, count: number, base: (n: number) => Kind): Kind[] =>
  Array.from({ length: count }, (_, i) => base(from + i));

/** Every decomposition must rebuild exactly the concealed counts it came from. */
const rebuilds = (decomposition: Decomposition, counts: number[]): boolean => {
  const rebuilt = toCounts([]);
  if (decomposition.form === 'normal') {
    rebuilt[decomposition.pair] += 2;
    for (const set of decomposition.sets) {
      if (set.type === 'triplet') rebuilt[set.kind] += 3;
      else for (const kind of [set.kind, set.kind + 1, set.kind + 2]) rebuilt[kind]++;
    }
  } else if (decomposition.form === 'chiitoi') {
    for (const kind of decomposition.pairs) rebuilt[kind] += 2;
  } else {
    rebuilt[decomposition.pair] += 2;
    for (const kind of [man(1), man(9), pin(1), pin(9), sou(1), sou(9), east, south, west, north, haku, hatsu, chun]) {
      if (kind !== decomposition.pair) rebuilt[kind]++;
    }
  }
  return rebuilt.every((count, kind) => count === counts[kind]);
};

const normalWin = [...run(1, 9, man), ...run(1, 3, pin), sou(5), sou(5)];
const chiitoiWin = [man(1), man(2), man(3), man(4), man(5), man(6), man(7)].flatMap(kind => many(kind, 2));
const kokushiWin = [...many(man(1), 2), man(9), pin(1), pin(9), sou(1), sou(9), east, south, west, north, haku, hatsu, chun];
const kokushiTenpai = [man(1), man(9), pin(1), pin(9), sou(1), sou(9), east, south, west, north, haku, hatsu, chun];

describe('hand analysis', () => {
  it('counts tile kinds into a length-34 array', () => {
    const counts = toCounts([man(1), man(1), pin(9), chun]);
    expect(counts).toHaveLength(34);
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(4);
    expect(counts.filter(count => count > 0)).toEqual([2, 1, 1]);
  });

  it('returns -1 for every winning form', () => {
    expect(shanten(toCounts(normalWin), 0)).toBe(-1);
    expect(shanten(toCounts(chiitoiWin), 0)).toBe(-1);
    expect(shanten(toCounts(kokushiWin), 0)).toBe(-1);
  });

  it('counts shanten 0 to 6 for normal hands', () => {
    // 0: 123m456m789m123p + 5p
    const zero = [...run(1, 9, man), ...run(1, 3, pin), pin(5)];
    // 1: 123m456m789m + 12p 3s 9s
    const one = [...run(1, 9, man), pin(1), pin(2), sou(3), sou(9)];
    // 2: 123m456m + 12p 45s 東 9p 1s
    const two = [...run(1, 6, man), pin(1), pin(2), sou(4), sou(5), east, pin(9), sou(1)];
    // 3: 123m + 12p 45p 78s 東 1s 4s 白
    const three = [...run(1, 3, man), pin(1), pin(2), pin(4), pin(5), sou(7), sou(8), east, sou(1), sou(4), haku];
    // 4: 12m 45p 78s 東東 白 9m 9p 4s 1s
    const four = [man(1), man(2), pin(4), pin(5), sou(7), sou(8), east, east, haku, man(9), pin(9), sou(4), sou(1)];
    // 5: 12m 45p 78s + 2s 5s 8p 5m 2p 8m 東
    const five = [man(1), man(2), pin(4), pin(5), sou(7), sou(8), sou(2), sou(5), pin(8), man(5), pin(2), man(8), east];
    // 6: 13 distinct singles, the chiitoi floor (no pair anywhere)
    const six = [man(1), man(4), man(7), pin(2), pin(5), pin(8), sou(3), sou(6), sou(9), haku, hatsu, chun, man(5)];
    for (const [hand, expected] of [[zero, 0], [one, 1], [two, 2], [three, 3], [four, 4], [five, 5], [six, 6]] as const) {
      expect(shanten(toCounts(hand), 0)).toBe(expected);
    }
  });

  it('counts chiitoi shanten and never splits four of a kind into two pairs', () => {
    // 1122334455m + 7p 8p 9s: five pairs and three singles, 1-shanten
    const pairs5 = [...run(1, 5, man).flatMap(kind => many(kind, 2)), pin(7), pin(8), sou(9)];
    expect(shanten(toCounts(pairs5), 0)).toBe(1);
    // 1m x4 + 東東南南西西北北 + 白: the quad is a single pair, so this is 2-shanten
    const quad = [...many(man(1), 4), ...many(east, 2), ...many(south, 2), ...many(west, 2), ...many(north, 2), haku];
    expect(shanten(toCounts(quad), 0)).toBe(2);
  });

  it('counts kokushi shanten', () => {
    // 11 orphan kinds + 5m 5p: 2-shanten
    const two = [...kokushiTenpai.slice(0, 11), man(5), pin(5)];
    expect(shanten(toCounts(two), 0)).toBe(2);
    const twoPairs = [...kokushiTenpai.slice(0, 11), man(1), man(9)];
    expect(shanten(toCounts(twoPairs), 0)).toBe(1);
    expect(shanten(toCounts(kokushiTenpai), 0)).toBe(0);
  });

  it('applies called melds to the normal form only', () => {
    // 1 meld, 11 concealed tiles: 123m456m789m55p is a win
    const win = [...run(1, 9, man), pin(5), pin(5)];
    expect(shanten(toCounts(win), 1)).toBe(-1);
    expect(isComplete(toCounts(win), 1)).toBe(true);
    // 1 meld, 10 concealed tiles: 123m456m12p55s waits only on 3p
    const tenpai = [...run(1, 6, man), pin(1), pin(2), sou(5), sou(5)];
    expect(shanten(toCounts(tenpai), 1)).toBe(0);
    expect(waits(toCounts(tenpai), 1)).toEqual([pin(3)]);
    // 1 meld, 1122334477m: 123m 123m + 44m/77m shanpon, waiting on 1m 4m 7m
    const quadWait = [...run(1, 4, man).flatMap(kind => many(kind, 2)), ...many(man(7), 2)];
    expect(shanten(toCounts(quadWait), 1)).toBe(0);
    expect(waits(toCounts(quadWait), 1)).toEqual([man(1), man(4), man(7)]);
    // 4 melds: two concealed tiles win as a pair, tenpai without it
    expect(shanten(toCounts([sou(5), sou(5)]), 4)).toBe(-1);
    expect(shanten(toCounts([sou(5), pin(9)]), 4)).toBe(0);
    expect(waits(toCounts([pin(9)]), 4)).toEqual([pin(9)]);
  });

  it('decomposes a normal win uniquely', () => {
    const decompositions = decompose(toCounts(normalWin), 0);
    expect(decompositions).toEqual([{
      form: 'normal',
      pair: sou(5),
      sets: [
        { type: 'run', kind: man(1) },
        { type: 'run', kind: man(4) },
        { type: 'run', kind: man(7) },
        { type: 'run', kind: pin(1) },
      ],
    }]);
    expect(decompositions.every(d => rebuilds(d, toCounts(normalWin)))).toBe(true);
  });

  it('lists every distinct set decomposition of 111222333m444p55s', () => {
    const win = [...run(1, 3, man).flatMap(kind => many(kind, 3)), ...many(pin(4), 3), sou(5), sou(5)];
    const counts = toCounts(win);
    const decompositions = decompose(counts, 0);
    expect(decompositions).toHaveLength(2);
    expect(decompositions.every(d => rebuilds(d, counts))).toBe(true);
    const shapes = decompositions.map(d => d.form === 'normal'
      ? `${d.pair}:${d.sets.map(set => `${String(set.kind).padStart(2, '0')}${set.type[0]}`).sort().join(',')}`
      : d.form);
    expect(shapes).toEqual(expect.arrayContaining([
      '22:00r,00r,00r,12t', // 123m 123m 123m 444p
      '22:00t,01t,02t,12t', // 111m 222m 333m 444p
    ]));
  });

  it('decomposes chiitoi and refuses to split a quad into pairs', () => {
    // 11223344556677m is chiitoi and also a normal win (123m 123m 345m 345m 77m etc.)
    const counts = toCounts(chiitoiWin);
    const decompositions = decompose(counts, 0);
    expect(decompositions).toHaveLength(4);
    expect(decompositions).toContainEqual({
      form: 'chiitoi',
      pairs: [man(1), man(2), man(3), man(4), man(5), man(6), man(7)],
    });
    expect(decompositions.every(d => rebuilds(d, counts))).toBe(true);
    // 1111m + 2233445566p: six pair kinds at best, so neither chiitoi nor normal
    const quad = [...many(man(1), 4), ...run(2, 5, pin).flatMap(kind => many(kind, 2))];
    expect(decompose(toCounts(quad), 0)).toEqual([]);
    expect(isComplete(toCounts(quad), 0)).toBe(false);
  });

  it('decomposes kokushi and reports the doubled kind', () => {
    expect(decompose(toCounts(kokushiWin), 0)).toEqual([{ form: 'kokushi', pair: man(1) }]);
    const swapped = [...many(sou(9), 2), man(1), man(9), pin(1), pin(9), sou(1), east, south, west, north, haku, hatsu, chun];
    expect(decompose(toCounts(swapped), 0)).toEqual([{ form: 'kokushi', pair: sou(9) }]);
  });

  it('finds single-sided, multi-sided and nine-sided waits', () => {
    // 123m456m789m123p + 5p: single wait on the pair
    expect(waits(toCounts([...run(1, 9, man), ...run(1, 3, pin), pin(5)]), 0)).toEqual([pin(5)]);
    // 123m456m789m + 23p 55s: ryanmen on 1p and 4p
    expect(waits(toCounts([...run(1, 9, man), pin(2), pin(3), sou(5), sou(5)]), 0)).toEqual([pin(1), pin(4)]);
    // 11m99m11p99p11s99s + 東: chiitoi single wait on 東, no normal waits
    const chiitoiWait = [...many(man(1), 2), ...many(man(9), 2), ...many(pin(1), 2), ...many(pin(9), 2),
      ...many(sou(1), 2), ...many(sou(9), 2), east];
    expect(waits(toCounts(chiitoiWait), 0)).toEqual([east]);
    // kokushi 13-sided wait
    expect(waits(toCounts(kokushiTenpai), 0))
      .toEqual([man(1), man(9), pin(1), pin(9), sou(1), sou(9), east, south, west, north, haku, hatsu, chun]);
    // kokushi with a doubled 1m and 白 missing: single wait on 白
    const kokushiSingle = [...many(man(1), 2), man(9), pin(1), pin(9), sou(1), sou(9), east, south, west, north, hatsu, chun];
    expect(waits(toCounts(kokushiSingle), 0)).toEqual([haku]);
    // nine gates 1112345678999m: waits on all nine manzu kinds
    const nineGates = [...many(man(1), 3), ...run(2, 7, man), ...many(man(9), 3)];
    expect(waits(toCounts(nineGates), 0)).toEqual(run(1, 9, man));
  });

  it('keeps shanten 0 and non-empty waits in agreement', () => {
    const hands: readonly Kind[][] = [
      [...run(1, 9, man), ...run(1, 3, pin), pin(5)],
      [...run(1, 9, man), pin(1), pin(2), sou(3), sou(9)],
      [...run(1, 6, man), pin(1), pin(2), sou(4), sou(5), east, pin(9), sou(1)],
      [...run(1, 3, man), pin(1), pin(2), pin(4), pin(5), sou(7), sou(8), east, sou(1), sou(4), haku],
      [man(1), man(2), pin(4), pin(5), sou(7), sou(8), east, east, haku, man(9), pin(9), sou(4), sou(1)],
      [man(1), man(2), pin(4), pin(5), sou(7), sou(8), sou(2), sou(5), pin(8), man(5), pin(2), man(8), east],
      [man(1), man(4), man(7), pin(2), pin(5), pin(8), sou(3), sou(6), sou(9), haku, hatsu, chun, man(5)],
      [...run(1, 5, man).flatMap(kind => many(kind, 2)), pin(7), pin(8), sou(9)],
      [...many(man(1), 4), ...many(east, 2), ...many(south, 2), ...many(west, 2), ...many(north, 2), haku],
      [...run(1, 6, man).flatMap(kind => many(kind, 2)), man(7)],
      kokushiTenpai,
      [...many(man(1), 2), man(9), pin(1), pin(9), sou(1), sou(9), east, south, west, north, hatsu, chun],
      [...many(man(1), 3), ...run(2, 7, man), ...many(man(9), 3)],
      [...run(1, 6, man), pin(1), pin(2), sou(5), sou(5)],
      [...run(1, 4, man).flatMap(kind => many(kind, 2)), ...many(man(7), 2)],
    ];
    for (const hand of hands) {
      const counts = toCounts(hand);
      expect(shanten(counts, 0) === 0).toBe(waits(counts, 0).length > 0);
    }
    // The same agreement with one called meld (10 concealed tiles).
    const meldHands: readonly Kind[][] = [
      [...run(1, 6, man), pin(1), pin(2), sou(5), sou(5)],
      [...run(1, 4, man).flatMap(kind => many(kind, 2)), ...many(man(7), 2)],
      [...many(man(1), 3), ...many(man(2), 3), sou(5), sou(5), pin(7), pin(9)],
    ];
    for (const hand of meldHands) {
      const counts = toCounts(hand);
      expect(shanten(counts, 1) === 0).toBe(waits(counts, 1).length > 0);
    }
  });
});

// --- randomized cross-checks against the previous implementation ------------

const isRunKind = (kind: Kind): boolean => kind < 27 && kind % 9 <= 6;

/** The previous shanten: exhaustive block search over all 34 kinds at once. */
const referenceSetCoverage = (counts: number[], blocks: number): number => {
  let first = 0;
  while (first < 34 && counts[first] === 0) first++;
  if (first === 34 || blocks === 0) return 0;
  let best = 0;
  const cover = (tiles: number, block: readonly Kind[]): void => {
    if (block.some(kind => counts[kind] === 0)) return;
    for (const kind of block) counts[kind]--;
    const covered = tiles + referenceSetCoverage(counts, blocks - 1);
    for (const kind of block) counts[kind]++;
    if (covered > best) best = covered;
  };
  if (counts[first] >= 3) cover(3, [first, first, first]);
  if (isRunKind(first)) cover(3, [first, first + 1, first + 2]);
  if (counts[first] >= 2) cover(2, [first, first]);
  if (first < 27 && first % 9 <= 7) cover(2, [first, first + 1]);
  if (isRunKind(first)) cover(2, [first, first + 2]);
  cover(1, [first]);
  const rest = counts[first];
  counts[first] = 0;
  const floated = referenceSetCoverage(counts, blocks);
  counts[first] = rest;
  if (floated > best) best = floated;
  return best;
};

const referenceNormal = (counts: number[], sets: number): number => {
  let best = 0;
  for (let pair = 0; pair < 34; pair++) {
    const sizes = counts[pair] >= 2 ? [2, 1] : counts[pair] === 1 ? [1] : [];
    for (const size of sizes) {
      counts[pair] -= size;
      const covered = size + referenceSetCoverage(counts, sets);
      counts[pair] += size;
      if (covered > best) best = covered;
    }
  }
  return 3 * sets + 1 - best;
};

const referenceShanten = (counts: readonly number[], meldCount: number): number => {
  const normal = referenceNormal([...counts], 4 - meldCount);
  if (meldCount > 0) return normal;
  let pairs = 0;
  let singles = 0;
  for (let kind = 0; kind < 34; kind++) {
    if (counts[kind] >= 2) pairs++;
    else if (counts[kind] === 1) singles++;
  }
  const chiitoi = 13 - (2 * pairs + Math.min(singles, 7 - pairs));
  const orphans = [man(1), man(9), pin(1), pin(9), sou(1), sou(9), east, south, west, north, haku, hatsu, chun];
  const kokushi = orphans.filter(kind => counts[kind] === 0).length
    - Number(orphans.some(kind => counts[kind] >= 2));
  return Math.min(normal, chiitoi, kokushi);
};

const lcg = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
};

/** A uniform hand drawn from a fresh 136-tile wall with the given RNG. */
const randomCounts = (rand: () => number, tiles: number): number[] => {
  const pool = makeTiles();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return toCounts(pool.slice(0, tiles).map(tileKind));
};

/** A random complete normal hand with one tile removed: a tenpai hand. */
const randomTenpai = (rand: () => number): { counts: number[]; kind: Kind } => {
  for (;;) {
    const counts = toCounts([]);
    for (let block = 0; block < 4; block++) {
      if (rand() < 0.5) {
        const kind = Math.floor(rand() * 3) * 9 + Math.floor(rand() * 7); // run start
        for (const k of [kind, kind + 1, kind + 2]) counts[k]++;
      } else {
        counts[Math.floor(rand() * 34)] += 3;
      }
    }
    counts[Math.floor(rand() * 34)] += 2;
    if (counts.some(count => count > 4)) continue;
    const present = Array.from({ length: 34 }, (_, kind) => kind as Kind).filter(kind => counts[kind] > 0);
    const kind = present[Math.floor(rand() * present.length)];
    counts[kind]--;
    return { counts, kind };
  }
};

describe('hand analysis randomized checks', () => {
  it('matches the previous coverage-based shanten on random hands', () => {
    const rand = lcg(0x5eed);
    for (let i = 0; i < 150; i++) {
      for (const [tiles, meldCount] of [[14, 0], [13, 0], [11, 1], [10, 1], [2, 4]] as const) {
        const counts = randomCounts(rand, tiles);
        expect(shanten(counts, meldCount)).toBe(referenceShanten(counts, meldCount));
      }
    }
  });

  it('keeps tenpai hands consistent between shanten, waits and the reference', () => {
    const rand = lcg(0xfeed);
    for (let i = 0; i < 60; i++) {
      const { counts, kind } = randomTenpai(rand);
      expect(shanten(counts, 0)).toBe(0);
      expect(referenceShanten(counts, 0)).toBe(0);
      expect(waits(counts, 0)).toContain(kind);
    }
  });

  it('keeps shanten 0 and non-empty waits in agreement on random hands', () => {
    const rand = lcg(0xfeed1);
    for (let i = 0; i < 80; i++) {
      const counts = randomCounts(rand, 13);
      expect(shanten(counts, 0) === 0).toBe(waits(counts, 0).length > 0);
      expect(shanten(counts, 0)).toBe(referenceShanten(counts, 0));
    }
  });

  it('evaluates 2000 random 14-tile hands in under a second', () => {
    const rand = lcg(0xfeed2);
    const hands = Array.from({ length: 2000 }, () => randomCounts(rand, 14));
    const start = Date.now();
    let total = 0;
    for (const counts of hands) total += shanten(counts, 0);
    expect(total).toBeGreaterThan(0);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
