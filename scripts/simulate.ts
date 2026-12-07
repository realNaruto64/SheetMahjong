import { simulate } from '../src/transport/local/simulation.ts';
import type { Game } from '../src/core/game/game.ts';

const count = Number(process.argv[2] ?? 1000);
if (!Number.isSafeInteger(count) || count < 1) throw new Error('Specify a positive match count');

const checkInvariants = (state: Game, seed: number): void => {
  if (state.phase === 'LOBBY') throw new Error(`Unexpected lobby at seed ${seed}`);
  const drawn = state.phase === 'WAITING_DISCARD' ? state.drawn : null;
  const tiles = [...state.live, ...state.dead, ...state.seats.flatMap(seat =>
    [...seat.hand, ...seat.river, ...seat.melds.flatMap(meld => meld.tiles)])];
  if (drawn !== null) tiles.push(drawn);
  if (state.phase === 'WAITING_REACTIONS' && state.target.kan) tiles.push(state.target.tile);
  const meldSize = state.seats.map(seat => seat.melds.length);
  const active = state.phase === 'WAITING_DISCARD' ? state.activeSeat : -1;
  const handCounts = state.seats.map((seat, i) => seat.hand.length
    + (drawn !== null && i === active ? 1 : 0));
  const expected = meldSize.map((melds, i) => 13 - 3 * melds + (i === active ? 1 : 0));
  if (state.phase === 'HAND_RESULT' || state.phase === 'MATCH_RESULT') {
    if (state.record.extraHandSeat !== null) expected[state.record.extraHandSeat] += 1;
    if (state.record.robbedTile !== undefined) tiles.push(state.record.robbedTile);
  }
  if (tiles.length !== 136 || new Set(tiles).size !== 136 ||
      tiles.some(tile => !Number.isInteger(tile) || tile < 0 || tile >= 136) ||
      handCounts.some((hand, i) => hand !== expected[i]) ||
      state.seats.reduce((sum, seat) => sum + seat.points, 0)
        + state.deposits * 1000 !== state.rules.startingPoints * state.seats.length) {
    throw new Error(`Invariant broken at seed ${seed} revision ${state.revision}`);
  }
};

let hands = 0;
let discards = 0;
let wins = 0;
let exhaustive = 0;
let aborts = 0;
const startedAt = Date.now();
for (let seed = 0; seed < count; seed++) {
  const { game, history } = simulate(seed, seed % 2 === 0 ? 'east' : 'south',
    state => checkInvariants(state, seed));
  hands += game.records.length;
  discards += history.filter(step => 'action' in step && step.action.type === 'DISCARD').length;
  for (const record of game.records) {
    if (record.outcome === 'WIN') wins += record.wins.length;
    else if (record.outcome === 'EXHAUSTIVE') exhaustive += 1;
    else aborts += 1;
  }
}
console.log(JSON.stringify({
  matches: count, hands, discards, wins, exhaustive, aborts,
  seconds: Math.round((Date.now() - startedAt) / 100) / 10,
}));
