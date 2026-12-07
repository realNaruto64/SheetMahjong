import { DORA_INDICATOR_BASE, legalActions } from '../core/game/game.ts';
import type { Game, HandRecord, MeldRecord } from '../core/game/game.ts';

const publicMelds = (melds: readonly MeldRecord[]) =>
  melds.map(({ type, kind, tiles, from }) => ({ type, kind, tiles: [...tiles], from }));

function publicResult({ rotation, honba, outcome, abort, wins, deltas, tenpaiHands }: HandRecord) {
  return {
    rotation, honba, outcome, abort, deltas: [...deltas],
    tenpaiHands: tenpaiHands?.map(hand => hand && [...hand]) ?? null,
    wins: wins.map(({ seat, tsumo, fromSeat, yaku, han, fu, yakumanMultiplier, points, hand, melds, riichi }) => ({
      seat, tsumo, fromSeat, yaku: yaku.map(({ name, han }) => ({ name, han })),
      han, fu, yakumanMultiplier, points, hand: [...hand], melds: publicMelds(melds), riichi,
    })),
  };
}

export function playerView(game: Game, playerId: string) {
  const base = {
    gameId: game.id, revision: game.revision,
    actions: legalActions(game, playerId),
  };
  if (game.phase === 'LOBBY') {
    if (!game.participants.some(p => p.id === playerId)) throw new Error('Unknown participant');
    return { ...base, phase: game.phase, participants: game.participants.map(({ id, name, kind }) => ({
      id, name, kind, ready: game.ready.includes(id),
    })) };
  }

  const self = game.seats.findIndex(seat => seat.id === playerId);
  if (self < 0) throw new Error('Unknown participant');
  const active = game.phase === 'WAITING_DISCARD' && game.activeSeat === self;
  const seats = Array.from({ length: 4 }, (_, offset) => {
    const index = (self + offset) % 4;
    const seat = game.seats[index];
    const isActive = game.phase === 'WAITING_DISCARD' && game.activeSeat === index;
    return {
      id: seat.id, name: seat.name, points: seat.points, riichi: seat.riichi,
      melds: publicMelds(seat.melds),
      river: seat.river.map(tile => ({ tile, riichi: tile === seat.riichiTile })),
      handCount: seat.hand.length + Number(isActive && game.drawn !== null),
      wind: (index - game.rotation % 4 + 4) % 4,
      dealer: index === game.rotation % 4,
      active: isActive,
    };
  });
  const handInfo = {
    round: Math.floor(game.rotation / 4) + 1,
    handNumber: game.rotation % 4 + 1,
    roundWind: 27 + Math.floor(game.rotation / 4),
    rotation: game.rotation,
    honba: game.honba,
    deposits: game.deposits,
    liveCount: game.live.length,
    doraIndicator: game.dead[DORA_INDICATOR_BASE],
    doraIndicators: game.dead.slice(DORA_INDICATOR_BASE, DORA_INDICATOR_BASE + 1 + game.kanCount),
    results: game.records.map(publicResult),
  };
  const own = {
    hand: [...game.seats[self].hand],
    melds: publicMelds(game.seats[self].melds),
    drawn: game.phase === 'WAITING_DISCARD' && active ? game.drawn : null,
  };
  if (game.phase === 'HAND_RESULT') {
    return { ...base, phase: game.phase, seats, ...handInfo, ...own,
      record: publicResult(game.record) };
  }
  if (game.phase === 'MATCH_RESULT') {
    return { ...base, phase: game.phase, seats, ...handInfo, ...own,
      record: publicResult(game.record), final: { ranks: [...game.final.ranks], scores: [...game.final.scores] } };
  }
  if (game.phase === 'WAITING_REACTIONS') {
    const { tile, from, kan, riichi } = game.target;
    return { ...base, phase: game.phase, seats, ...handInfo, ...own,
      target: { tile, from, kan, riichi } };
  }
  return { ...base, phase: game.phase, seats, ...handInfo, ...own };
}

export type PlayerView = ReturnType<typeof playerView>;
export type { HandRecord };
