import { makeTiles } from '../tiles/tiles.ts';
import { shuffle } from './random.ts';
import type { Shuffler } from './random.ts';

export function deal(seed: number, dealer: number, shuffler: Shuffler = shuffle) {
  const shuffled = shuffler(makeTiles(), seed);
  const live = shuffled.values.slice(0, 122);
  const dead = shuffled.values.slice(122);
  const hands = Array.from({ length: 4 }, () => [] as number[]);
  for (const count of [4, 4, 4, 1]) {
    for (let offset = 0; offset < 4; offset++) {
      hands[(dealer + offset) % 4].push(...live.splice(0, count));
    }
  }
  return { live, dead, hands, drawn: live.shift()!, seed: shuffled.seed };
}
