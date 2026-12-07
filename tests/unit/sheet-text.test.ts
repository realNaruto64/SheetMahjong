import { describe, expect, it } from 'vitest';
import { actionOptions, kindText, tileText } from '../../src/application/action-labels.ts';
import { playerView } from '../../src/application/player-view.ts';
import type { PlayerView } from '../../src/application/player-view.ts';
import { BOARD_COLS, BOARD_END, tableValues } from '../../src/application/table-layout.ts';
import { createGame, startReadyGame } from '../../src/core/game/game.ts';
import { defaultRules } from '../../src/core/rules/config.ts';

const cpu = Array.from({ length: 4 }, (_, i) => ({
  id: String(i), name: `P${i}`, kind: 'cpu' as const,
}));

function turnView(seed: number) {
  const game = startReadyGame(createGame('game', cpu, seed));
  if (game.phase !== 'WAITING_DISCARD') throw new Error('Expected turn');
  return { game, view: playerView(game, game.seats[game.activeSeat].id) };
}

/** 表示席0が絶対席1になる並び（自風1・rotation 4）。席名は絶対席1〜0の順。 */
const seats = ['A', 'B', 'C', 'D'].map((name, offset) => ({
  id: name, name, wind: (offset + 1) % 4, dealer: offset === 0, points: 25_000,
  riichi: false, melds: [], river: [], handCount: 13, active: false,
}));
const baseView = {
  seats, rotation: 4, roundWind: 28, handNumber: 1, honba: 0, deposits: 0,
  liveCount: 40, doraIndicators: [0], hand: [4, 8, 12], drawn: null,
};
const record = {
  outcome: 'WIN' as const,
  wins: [{ seat: 2, tsumo: false, fromSeat: 3, yaku: [{ name: '立直', han: 1 }], han: 2, fu: 30, points: 2000 }],
  deltas: [-1000, 0, 5000, -3000],
};

describe('sheet text', () => {
  it('writes suits and honors in Japanese and marks red fives', () => {
    expect(kindText(0)).toBe('1萬');
    expect(kindText(13)).toBe('5筒');
    expect(kindText(26)).toBe('9索');
    expect(kindText(27)).toBe('東');
    expect(kindText(33)).toBe('中');
    expect(tileText(16, defaultRules.redFives)).toBe('赤5萬');
    expect(tileText(17, defaultRules.redFives)).toBe('5萬');
  });

  it('labels every legal action of a turn once, keeping the actions themselves', () => {
    const { view } = turnView(0);
    const options = actionOptions(view, defaultRules.redFives);
    expect(options.length).toBeGreaterThan(0);
    expect(new Set(options.map(option => option.label)).size).toBe(options.length);
    for (const option of options) expect(view.actions).toContain(option.action);
    expect(options.filter(option => option.label.endsWith('（ツモ切り）'))).toHaveLength(1);
    expect(options.at(-1)?.label).toMatch(/（ツモ切り）$/);
    const handDiscards = options.slice(0, -1).flatMap(({ action }) =>
      action.type === 'DISCARD' ? [action.tile] : []);
    expect(handDiscards).toEqual([...handDiscards].sort((a, b) => a - b));
  });

  it('labels readiness while the lobby waits for humans', () => {
    const lobby = createGame('lobby',
      [{ id: '0', name: 'P0', kind: 'human' }, cpu[1], cpu[2], cpu[3]], 0);
    const view = playerView(lobby, '0');
    expect(actionOptions(view, defaultRules.redFives).map(option => option.label)).toEqual(['準備完了']);
  });

  it('labels a chi by its lowest kind and suit', () => {
    const action = { type: 'CHI', turnId: 1, kind: 2 } as const;
    const view = {
      phase: 'WAITING_REACTIONS',
      actions: [action],
      drawn: null,
      target: { tile: 8, from: 0, kan: false, riichi: false },
    } as unknown as PlayerView;
    expect(actionOptions(view, defaultRules.redFives))
      .toEqual([{ label: 'チー 3-4-5萬', action }]);
  });

  it('puts individual hand tiles and a separate draw on the bottom edge', () => {
    const { view } = turnView(0);
    if (view.phase === 'LOBBY') throw new Error('Expected player turn');
    const { values } = tableValues(view, defaultRules.redFives);
    if (view.drawn === null) throw new Error('Expected a drawn tile');
    expect(values).toHaveLength(BOARD_END);
    for (const row of values) expect(row).toHaveLength(BOARD_COLS);
    expect(values[8][7]).toBe('東1局');
    const hand = values.at(-1)!;
    expect(hand.slice(2, 15)).toEqual(
      [...view.hand].sort((a, b) => a - b).map(tile => tileText(tile, defaultRules.redFives)));
    expect(hand[15]).toBe('');
    expect(hand[16]).toBe(tileText(view.drawn, defaultRules.redFives));
  });

  it('keeps six upright discards per row in each seat area and marks riichi', () => {
    const river = Array.from({ length: 36 }, (_, index) => ({ tile: index, riichi: index === 6 }));
    const turn = turnView(0).view;
    if (turn.phase !== 'WAITING_DISCARD') throw new Error('Expected player turn');
    const view = { ...turn, doraIndicators: [0, 4, 8, 12, 16], seats: turn.seats.map(seat => ({ ...seat, river })) };
    const { values, backgrounds } = tableValues(view, defaultRules.redFives);
    for (const [row, col] of [[14, 7], [8, 12], [2, 7], [8, 2]]) {
      const start = row - 1;
      expect(values[start][col - 1]).toBe('1萬');
      expect(values[start + 1][col - 1]).toBe('2萬');
      expect(values[start + 5][col + 4]).toBe('9萬');
      expect(backgrounds[start + 1][col - 1]).not.toBe(backgrounds[start][col - 1]);
    }
    expect(values[9].slice(7, 11)).toEqual(['供託', '0', '残り', String(turn.liveCount)]);
    expect(values[10].slice(7, 11)).toEqual(['ドラ', '1萬', '2萬', '3萬']);
    expect(values[11].slice(8, 10)).toEqual(['4萬', '赤5萬']);
  });

  it('names seats from the player viewpoint when a discard or a win is shown', () => {
    const reactions = {
      ...baseView, phase: 'WAITING_REACTIONS', target: { tile: 8, from: 3, kan: false, riichi: false },
    } as unknown as PlayerView;
    expect(tableValues(reactions, defaultRules.redFives).status).toBe('Cの打牌　3萬');

    const hand = { ...baseView, phase: 'HAND_RESULT', record } as unknown as PlayerView;
    const { result } = tableValues(hand, defaultRules.redFives);
    expect(result.split('\n')).toEqual(['和了', 'B　ロン（Cから）　2翻30符　2000点', '立直1翻',
      '点数移動　D -1000　A 0　B +5000　C -3000']);

    const match = {
      ...baseView, phase: 'MATCH_RESULT', record, // コアの順位は0始まり
      final: { ranks: [1, 0, 2, 3], scores: [10, 50, -10, -50] },
    } as unknown as PlayerView;
    const final = tableValues(match, defaultRules.redFives).result;
    expect(final.split('\n').slice(-5)).toEqual(['最終結果', '1位　A　50', '2位　D　10', '3位　B　-10', '4位　C　-50']);
  });
});
