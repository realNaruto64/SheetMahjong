import { describe, expect, it } from 'vitest';
import { playerView } from '../../src/application/player-view.ts';
import { applyAction, createGame, legalActions, startReadyGame } from '../../src/core/game/game.ts';
import type { Game, MeldRecord, TurnState } from '../../src/core/game/game.ts';
import type { PlayerAction } from '../../src/core/actions/actions.ts';
import { isRedFive, makeTiles, tileKind } from '../../src/core/tiles/tiles.ts';

const cpu = Array.from({ length: 4 }, (_, i) => ({
  id: String(i), name: `P${i}`, kind: 'cpu' as const,
}));

describe('game foundation', () => {
  it('models 34 kinds, each with four physical copies and three default red fives', () => {
    const tiles = makeTiles();
    expect(new Set(tiles).size).toBe(136);
    expect(tiles.map(tileKind)).toEqual(Array.from({ length: 136 }, (_, i) => Math.floor(i / 4)));
    expect(tiles.filter(tile => isRedFive(tile, [1, 1, 1]))).toEqual([16, 52, 88]);
  });

  it('waits for all humans and accepts readiness once per participant', () => {
    for (let humans = 0; humans <= 4; humans++) {
      let game = startReadyGame(createGame('game', cpu.map((p, i) =>
        i < humans ? { ...p, kind: 'human' } : p), 0));
      for (let i = 0; i < humans; i++) {
        expect(game.phase).toBe('LOBBY');
        const reply = applyAction(game, String(i), { type: 'READY' });
        expect(reply.ok).toBe(true);
        game = reply.game;
        expect(applyAction(game, String(i), { type: 'READY' }).ok).toBe(false);
      }
      expect(game.phase).toBe('WAITING_DISCARD');
    }
  });

  it('rejects off-turn, forged and stale discards without modifying the input', () => {
    const game = startReadyGame(createGame('game', cpu, 42));
    if (game.phase !== 'WAITING_DISCARD' || game.drawn === null) throw new Error('Expected draw');
    const active = game.seats[game.activeSeat].id;
    const other = game.seats[(game.activeSeat + 1) % 4].id;
    const action = { type: 'DISCARD', tile: game.drawn, turnId: game.turnId } as const;
    const before = JSON.stringify(game);
    expect(applyAction(game, other, action)).toMatchObject({ ok: false, game });
    expect(applyAction(game, active, { ...action, tile: game.dead[0] }).ok).toBe(false);
    expect(applyAction(game, active, { ...action, turnId: 0 }).ok).toBe(false);
    expect(legalActions(game, active)).toHaveLength(14);
    const next = applyAction(game, active, action);
    expect(next.ok).toBe(true);
    expect(applyAction(next.game, active, action)).toMatchObject({ ok: false, reason: 'STALE_TURN' });
    expect(JSON.stringify(game)).toBe(before);
  });

  it('projects only own hand and public tile data for all four views', () => {
    const game = startReadyGame(createGame('game', cpu, 9));
    if (game.phase !== 'WAITING_DISCARD') throw new Error('Expected turn');
    for (const seat of game.seats) {
      const view = playerView(game, seat.id);
      if (view.phase === 'LOBBY') throw new Error('Expected player hand');
      expect(view).toMatchObject({ hand: seat.hand, doraIndicator: game.dead[4], liveCount: 69 });
      expect(view.seats[0].id).toBe(seat.id);
      for (const other of view.seats) expect(other).not.toHaveProperty('hand');
      expect(view).not.toHaveProperty('live');
      expect(view).not.toHaveProperty('dead');
      expect(view).not.toHaveProperty('seed');
      expect(view).not.toHaveProperty('randomState');
      if (seat.id !== game.seats[game.activeSeat].id) {
        expect(view.drawn).toBeNull();
        expect(view.actions).toEqual([]);
      } else {
        expect(view.drawn).toBe(game.drawn);
      }
    }
  });

  it('produces multiple seat orders with four distinct IDs', () => {
    const orders = new Set<string>();
    for (let seed = 0; seed < 24; seed++) {
      const game = startReadyGame(createGame('game', cpu, seed));
      if (game.phase !== 'WAITING_DISCARD') throw new Error('Expected turn');
      expect(new Set(game.seats.map(seat => seat.id)).size).toBe(4);
      orders.add(game.seats.map(seat => seat.id).join(''));
    }
    expect(orders.size).toBeGreaterThan(10);
  });
});

const waitOnFivePin = [0, 1, 2, 3, 4, 5, 12, 14, 24, 25, 26, 20, 20];

function arrangeTurn(hands: number[][], drawnKind: number, ponKind?: number): TurnState {
  const game = startReadyGame(createGame('rules', cpu, 1));
  if (game.phase !== 'WAITING_DISCARD') throw new Error('Expected turn');
  const remaining = makeTiles();
  const take = (kind: number) => {
    const index = remaining.findIndex(tile => tileKind(tile) === kind);
    if (index < 0) throw new Error('Test dealt more than four copies');
    return remaining.splice(index, 1)[0];
  };
  const drawn = take(drawnKind);
  const meld: MeldRecord | undefined = ponKind === undefined ? undefined :
    { type: 'pon', kind: ponKind, from: 2, tiles: [take(ponKind), take(ponKind), take(ponKind)] };
  const arranged = hands.map(hand => hand.map(take));
  game.seats.forEach((seat, i) => {
    seat.melds = i === 0 && meld ? [meld] : [];
    const hand = arranged[i] ?? [];
    seat.hand = [...hand, ...remaining.splice(0, 13 - seat.melds.length * 3 - hand.length)];
  });
  return { ...game, drawn, calls: Number(meld !== undefined),
    live: remaining.slice(0, -14), dead: remaining.slice(-14) };
}

function submit(game: Exclude<Game, { phase: 'LOBBY' }>, seat: number, action: PlayerAction) {
  const result = applyAction(game, game.seats[seat].id, action);
  if (!result.ok) throw new Error(`${action.type}: ${result.reason}`);
  return result.game;
}

function react(game: Game, options: Partial<Record<number, PlayerAction>> = {}): Game {
  if (game.phase !== 'WAITING_REACTIONS') throw new Error('Expected reaction window');
  let current: Game = game;
  for (const offset of [1, 2, 3]) {
    if (current.phase !== 'WAITING_REACTIONS') throw new Error('Reaction window closed early');
    const seat = (game.target.from + offset) % 4;
    current = submit(current, seat, options[seat] ?? { type: 'PASS', turnId: game.turnId });
  }
  return current;
}

describe('M2 rule transitions', () => {
  it.each([false, true])('settles competing ron claims with headBump=%s', headBump => {
    const game = arrangeTurn([[], waitOnFivePin, [], waitOnFivePin], 13);
    game.rules = { ...game.rules, headBump };
    game.honba = 1;
    for (const seat of [1, 3]) {
      game.seats[seat].points -= 1000;
      game.seats[seat].riichi = true;
      game.deposits += 1;
    }
    const window = submit(game, 0, { type: 'DISCARD', turnId: game.turnId, tile: game.drawn! });
    if (window.phase !== 'WAITING_REACTIONS') throw new Error('Expected reaction window');
    const ron = { type: 'RON', turnId: window.turnId } as const;
    const result = react(window, { 1: ron, 3: ron });
    if (result.phase !== 'HAND_RESULT') throw new Error('Expected ron result');
    expect(result.record.wins.map(win => win.seat)).toEqual(headBump ? [1] : [1, 3]);
    expect(result.record.wins[0].points - (result.seats[1].points - 25000)).toBe(1000);
    expect(result.seats.reduce((sum, seat) => sum + seat.points, 0)).toBe(100_000);
  });

  it('settles a ron on a riichi declaration tile using only previously paid deposits', () => {
    const game = arrangeTurn([[0, 1, 2, 6, 7, 8, 9, 10, 11, 21, 22, 23, 27], waitOnFivePin], 13);
    game.seats[1].riichi = true;
    game.seats[1].points -= 1000;
    game.deposits = 1;
    game.honba = 2;
    const declaration = legalActions(game, game.seats[0].id)
      .find(action => action.type === 'DISCARD' && action.tile === game.drawn && action.riichi);
    expect(declaration).toMatchObject({ riichi: true });
    if (!declaration) throw new Error('Expected riichi declaration');
    const window = submit(game, 0, declaration);
    if (window.phase !== 'WAITING_REACTIONS') throw new Error('Expected reaction window');
    expect(window.seats[0]).toMatchObject({ riichi: false, points: 25000 });
    const result = react(window, { 1: { type: 'RON', turnId: window.turnId } });
    if (result.phase !== 'HAND_RESULT') throw new Error('Expected ron result');
    expect(result.deposits).toBe(0);
    expect(result.seats[0].riichi).toBe(false);
    expect(result.record.wins[0].points - (25000 - result.seats[0].points)).toBe(1000);
    expect(result.seats.reduce((sum, seat) => sum + seat.points, 0)).toBe(100_000);
  });

  it('offers a yaku-less hand ron at the last discard and respects a called discard for furiten', () => {
    const game = arrangeTurn([[], [], waitOnFivePin], 13);
    const tile = game.drawn!;
    const discard = { type: 'DISCARD', turnId: game.turnId, tile } as const;
    const ordinary = submit(game, 0, discard);
    expect(legalActions(ordinary, game.seats[2].id).map(action => action.type))
      .not.toContain('RON');
    expect(react(ordinary)).toMatchObject({ phase: 'WAITING_DISCARD', activeSeat: 1,
      seats: [expect.anything(), expect.anything(), { tempFuriten: true }, expect.anything()] });
    const last = { ...game, live: [], drawnLast: true };
    const window = submit(last, 0, discard);
    if (window.phase !== 'WAITING_REACTIONS') throw new Error('Expected reaction window');
    expect(legalActions(window, game.seats[2].id).map(action => action.type)).toEqual(['RON', 'PASS']);
    expect(react(window, { 2: { type: 'RON', turnId: window.turnId } })).toMatchObject({
      record: { wins: [{ yaku: expect.arrayContaining([{ name: '河底撈魚', han: 1 }]) }] },
    });
    window.seats[2].calledDiscards = [tile + 1];
    expect(legalActions(window, game.seats[2].id).map(action => action.type)).toEqual(['PASS']);
  });

  it('resolves pon ahead of chi and records the called discard', () => {
    const game = arrangeTurn([[], [12, 14, 15, 16], [13, 13]], 13);
    const window = submit(game, 0, { type: 'DISCARD', turnId: game.turnId, tile: game.drawn! });
    if (window.phase !== 'WAITING_REACTIONS') throw new Error('Expected reaction window');
    const chi = { type: 'CHI', kind: 12, turnId: window.turnId } as const;
    const result = react(window, { 1: chi, 2: { type: 'PON', turnId: window.turnId } });
    if (result.phase !== 'WAITING_DISCARD') throw new Error('Expected discard phase');
    expect(result).toMatchObject({ activeSeat: 2, drawn: null });
    expect(result.seats[0].river).toEqual([]);
    expect(result.seats[0].calledDiscards).toEqual([game.drawn]);
    expect(result.seats[2].melds[0]).toMatchObject({ type: 'pon', kind: 13, from: 0 });
    expect(playerView(result, game.seats[2].id)).toMatchObject({ seats: [{ handCount: 11 },
      expect.anything(), expect.anything(), expect.anything()] });
    const afterChi = react(window, { 1: { ...chi, kind: 13 } });
    if (afterChi.phase !== 'WAITING_DISCARD') throw new Error('Expected discard phase');
    expect(afterChi.seats[1].hand.map(tileKind)).toEqual(expect.arrayContaining([12, 16]));
    const discards = legalActions(afterChi, game.seats[1].id).flatMap(action =>
      action.type === 'DISCARD' ? [tileKind(action.tile)] : []);
    expect(discards).toContain(12);
    expect(discards).not.toContain(16);
  });

  it('offers chankan before completing kakan and leaves the original pon intact', () => {
    const game = arrangeTurn([[], waitOnFivePin], 13, 13);
    const before = JSON.stringify(game);
    const window = submit(game, 0, { type: 'KAKAN', kind: 13, turnId: game.turnId });
    if (window.phase !== 'WAITING_REACTIONS') throw new Error('Expected reaction window');
    expect(window.seats[0].melds[0].type).toBe('pon');
    const robbed = react(window, { 1: { type: 'RON', turnId: window.turnId } });
    expect(robbed).toMatchObject({ phase: 'HAND_RESULT', kanCount: 0, record: {
      robbedTile: game.drawn, wins: [{ yaku: expect.arrayContaining([{ name: '槍槓', han: 1 }]) }],
    } });
    const passed = react(window);
    if (passed.phase !== 'WAITING_DISCARD') throw new Error('Expected rinshan draw');
    expect(passed).toMatchObject({ activeSeat: 0, kanCount: 1, drawn: game.dead[0], drawnRinshan: true });
    expect(passed.seats[0].melds[0].type).toBe('kakan');
    expect(passed.seats[1].tempFuriten).toBe(true);
    expect(passed.dead.slice(4)).toEqual(game.dead.slice(4));
    expect(JSON.stringify(game)).toBe(before);
  });

  it('allows the fourth rinshan draw before an abort and forbids a fifth kan', () => {
    const game = arrangeTurn([[13, 13, 13]], 13);
    game.kanCount = 3;
    game.kanPlayers[1] = true;
    const rinshan = submit(game, 0, { type: 'ANKAN', turnId: game.turnId, kind: 13 });
    if (rinshan.phase !== 'WAITING_DISCARD' || rinshan.drawn === null) throw new Error('Expected rinshan');
    expect(rinshan).toMatchObject({ kanCount: 4, drawn: game.dead[3] });
    expect(playerView(rinshan, game.seats[0].id)).toMatchObject({ doraIndicators: game.dead.slice(4, 9) });
    expect(legalActions(rinshan, game.seats[0].id).map(action => action.type)).not.toContain('ANKAN');
    const window = submit(rinshan, 0, { type: 'DISCARD', turnId: rinshan.turnId, tile: rinshan.drawn });
    expect(react(window)).toMatchObject({ phase: 'HAND_RESULT', record: { outcome: 'ABORT', abort: 'SUIKAN' } });
  });
});
