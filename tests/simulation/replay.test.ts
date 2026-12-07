import { expect, it } from 'vitest';
import { simulate } from '../../src/transport/local/simulation.ts';
import { advanceHand, applyAction, createGame, legalActions, startReadyGame } from '../../src/core/game/game.ts';
import { defaultRules } from '../../src/core/rules/config.ts';

it.each(['east', 'south'] as const)('replays a %s schedule from its seed and action log', format => {
  const seats: string[][] = [];
  const simulation = simulate(453, format, state => {
    if (state.phase === 'WAITING_DISCARD' && state.live.length === 69) {
      expect(state.activeSeat).toBe(state.rotation % 4);
      const previous = state.records.at(-1);
      if (previous) {
        const dealer = previous.rotation % 4;
        const repeats = previous.outcome === 'ABORT' || previous.wins.some(win => win.seat === dealer)
          || (previous.tenpaiHands?.[dealer] ?? null) !== null;
        expect(state.rotation).toBe(previous.rotation + Number(!repeats));
        expect(state.honba).toBe(repeats || previous.outcome !== 'WIN' ? previous.honba + 1 : 0);
      } else {
        expect([state.rotation, state.honba]).toEqual([0, 0]);
      }
      seats.push(state.seats.map(seat => seat.id));
    }
  });
  const players = Array.from({ length: 4 }, (_, i) => ({
    id: String(i), name: `CPU ${i + 1}`, kind: 'cpu' as const,
  }));
  let game = startReadyGame(createGame('simulation', players, 453, { ...defaultRules, format }));
  for (const step of simulation.history) {
    if ('advance' in step) {
      if (game.phase !== 'HAND_RESULT') throw new Error('Expected hand result');
      game = advanceHand(game);
    } else {
      const result = applyAction(game, step.playerId, step.action);
      expect(result.ok).toBe(true);
      game = result.game;
    }
  }
  expect(game).toEqual(simulation.game);
  expect(seats).toHaveLength(simulation.game.records.length);
  expect(simulation.game.rotation).toBe(format === 'east' ? 3 : 7);
  expect(simulation.game.records.some(record => record.outcome === 'WIN')).toBe(true);
  expect(seats.every(order => order.join() === seats[0].join())).toBe(true);
});

it('keeps a plain discard next to every riichi discard', () => {
  let riichiSeen = 0;
  for (let seed = 0; seed < 20; seed++) {
    simulate(seed, 'east', state => {
      if (state.phase !== 'WAITING_DISCARD') return;
      const actions = legalActions(state, state.seats[state.activeSeat].id);
      for (const action of actions) {
        if (action.type !== 'DISCARD' || !action.riichi) continue;
        riichiSeen++;
        expect(actions).toContainEqual({ type: 'DISCARD', turnId: action.turnId, tile: action.tile });
      }
    });
  }
  expect(riichiSeen).toBeGreaterThan(0);
});