/** A reproducible stream, including for seed zero. */
export function nextWord(seed: number): { seed: number; word: number } {
  const next = (seed + 0x9e3779b9) >>> 0;
  let word = Math.imul(next ^ (next >>> 16), 0x21f0aaad);
  word = Math.imul(word ^ (word >>> 15), 0x735a2d97);
  return { seed: next, word: (word ^ (word >>> 15)) >>> 0 };
}

export function chooseIndex(seed: number, size: number, drawWord = nextWord): { seed: number; index: number } {
  const bound = Math.floor(0x100000000 / size) * size;
  let draw = drawWord(seed);
  while (draw.word >= bound) draw = drawWord(draw.seed);
  return { seed: draw.seed, index: draw.word % size };
}

export type Shuffler = <T>(values: readonly T[], seed: number) => { values: T[]; seed: number };

export function shuffle<T>(values: readonly T[], seed: number, drawWord = nextWord): { values: T[]; seed: number } {
  const shuffled = [...values];
  for (let end = shuffled.length - 1; end > 0; end--) {
    const draw = chooseIndex(seed, end + 1, drawWord);
    seed = draw.seed;
    [shuffled[end], shuffled[draw.index]] = [shuffled[draw.index], shuffled[end]];
  }
  return { values: shuffled, seed };
}
