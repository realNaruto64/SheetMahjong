import { shuffle } from '../core/wall/random.ts';
import type { Shuffler } from '../core/wall/random.ts';

export function privateShuffler(key: string): Shuffler {
  let block = -1;
  let bytes: number[] = [];
  const drawWord = (seed: number) => {
    const nextBlock = Math.floor(seed / 8);
    if (block !== nextBlock) {
      bytes = Utilities.computeHmacSha256Signature(`SheetMahjong:${nextBlock}`, key);
      block = nextBlock;
    }
    const offset = (seed % 8) * 4;
    const word = ((bytes[offset] & 255) << 24 | (bytes[offset + 1] & 255) << 16 |
      (bytes[offset + 2] & 255) << 8 | (bytes[offset + 3] & 255)) >>> 0;
    return { seed: seed + 1, word };
  };
  return (values, seed) => shuffle(values, seed, drawWord);
}
