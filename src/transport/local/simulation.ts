import { level2Action } from '../../ai/level2.ts';
import { playerView } from '../../application/player-view.ts';
import { advanceHand, applyAction, createGame, startReadyGame } from '../../core/game/game.ts';
import type { Game } from '../../core/game/game.ts';
import { defaultRules } from '../../core/rules/config.ts';
import type { RuleConfig } from '../../core/rules/config.ts';
import type { PlayerAction } from '../../core/actions/actions.ts';

export type SimulationStep = { playerId: string; action: PlayerAction } | { advance: true };

export function simulate(seed: number, format: RuleConfig['format'], observe?: (state: Game) => void) {
  const players = Array.from({ length: 4 }, (_, i) => ({
    id: String(i), name: `CPU ${i + 1}`, kind: 'cpu' as const,
  }));
  let game = startReadyGame(createGame('simulation', players, seed, { ...defaultRules, format }));
  let cpuSeed = (seed ^ 0xa3c59ac3) >>> 0;
  const history: SimulationStep[] = [];
  while (game.phase !== 'MATCH_RESULT') {
    observe?.(game);
    if (game.phase === 'LOBBY') throw new Error('Simulation failed to progress');
    if (game.phase === 'HAND_RESULT') {
      history.push({ advance: true });
      game = advanceHand(game);
      continue;
    }
    const state = game;
    const actor = state.phase === 'WAITING_DISCARD' ? state.seats[state.activeSeat]
      : state.seats.find((_, i) => i !== state.target.from && state.reactions[i] === null);
    if (!actor) throw new Error('Simulation failed to progress');
    const { action, seed: nextSeed } = level2Action(playerView(game, actor.id), cpuSeed);
    cpuSeed = nextSeed;
    if (!action) throw new Error('CPU has no action');
    const next = applyAction(game, actor.id, action);
    if (!next.ok) throw new Error(next.reason);
    history.push({ playerId: actor.id, action });
    game = next.game;
  }
  observe?.(game);
  return { game, history };
}
