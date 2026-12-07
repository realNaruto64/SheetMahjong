import type { playerView } from '../application/player-view.ts';
import { chooseIndex } from '../core/wall/random.ts';

export function randomAction(view: ReturnType<typeof playerView>, seed: number) {
  if (view.actions.length === 0) return { action: null, seed };
  const draw = chooseIndex(seed, view.actions.length);
  return { action: view.actions[draw.index], seed: draw.seed };
}
