import type { playerView } from '../application/player-view.ts';
import { chooseIndex } from '../core/wall/random.ts';
import { shanten, toCounts } from '../core/hand/analysis.ts';
import { tileKind } from '../core/tiles/tiles.ts';
import type { PlayerAction } from '../core/actions/actions.ts';

type Discard = Extract<PlayerAction, { type: 'DISCARD' }>;
const isDiscard = (action: PlayerAction): action is Discard => action.type === 'DISCARD';

/** レベル2: 和了は必ず取る、テンパイならリーチ、打牌は向聴最小、鳴きはパス。 */
export function level2Action(view: ReturnType<typeof playerView>, seed: number):
  { action: PlayerAction | null; seed: number } {
  const actions = view.actions;
  if (actions.length === 0) return { action: null, seed };
  if (view.phase === 'LOBBY') return { action: actions[0], seed };
  const win = actions.find(action => action.type === 'TSUMO' || action.type === 'RON');
  if (win) return { action: win, seed };
  const discards = actions.filter(isDiscard);
  if (discards.length > 0) {
    const riichi = discards.filter(action => action.riichi);
    if (riichi.length > 0) {
      const draw = chooseIndex(seed, riichi.length);
      return { action: riichi[draw.index], seed: draw.seed };
    }
    const pool = view.drawn !== null ? [...view.hand, view.drawn] : [...view.hand];
    const counts = toCounts(pool.map(tileKind));
    const melds = view.melds.length;
    let best = Infinity;
    let candidates: Discard[] = [];
    for (const action of discards) {
      const kind = tileKind(action.tile);
      counts[kind]--;
      const value = shanten(counts, melds);
      counts[kind]++;
      if (value < best) {
        best = value;
        candidates = [action];
      } else if (value === best) {
        candidates.push(action);
      }
    }
    const draw = chooseIndex(seed, candidates.length);
    return { action: candidates[draw.index], seed: draw.seed };
  }
  const pass = actions.find(action => action.type === 'PASS');
  if (pass) return { action: pass, seed };
  const draw = chooseIndex(seed, actions.length);
  return { action: actions[draw.index], seed: draw.seed };
}
