import { expect, it } from 'vitest';
import { HUMAN_ID, humanOptions, runUntilHuman } from '../../src/gas/match.ts';
import { advanceHand, applyAction, createGame } from '../../src/core/game/game.ts';
import type { Game } from '../../src/core/game/game.ts';
import { defaultRules } from '../../src/core/rules/config.ts';

it('plays a full east match against CPUs using only the labels offered to the human', () => {
  const players = [
    { id: HUMAN_ID, name: 'あなた', kind: 'human' as const },
    ...[1, 2, 3].map(i => ({ id: `cpu${i}`, name: `CPU ${i}`, kind: 'cpu' as const })),
  ];
  const stored: { game: Game; cpuSeed: number } = { game: createGame('m3', players, 7, defaultRules), cpuSeed: 1 };
  expect(humanOptions(stored).map(option => option.label)).toEqual(['準備完了', '再同期']);
  let turns = 0;
  while (stored.game.phase !== 'MATCH_RESULT') {
    const options = humanOptions(stored);
    const labels = options.map(option => option.label);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels.at(-1)).toBe('再同期');
    const option = options[0];
    expect(option.action).not.toBe('RESYNC');
    if (option.action === 'NEXT') {
      if (stored.game.phase !== 'HAND_RESULT') throw new Error('NEXT outside HAND_RESULT');
      stored.game = advanceHand(stored.game);
    } else if (option.action !== 'RESYNC') {
      const result = applyAction(stored.game, HUMAN_ID, option.action);
      expect(result.ok).toBe(true);
      stored.game = result.game;
    }
    const log: unknown[][] = [];
    runUntilHuman(stored, log);
    // 人間に止めたときは、パス以外の選択肢があるか局の区切りである
    const phase = stored.game.phase;
    if (phase === 'WAITING_REACTIONS') {
      expect(humanOptions(stored).some(o => o.label !== 'パス' && o.label !== '再同期')).toBe(true);
    }
    expect(++turns).toBeLessThan(2000);
  }
  expect(humanOptions(stored).map(option => option.label)).toEqual(['再同期']);
});
