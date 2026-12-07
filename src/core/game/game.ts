import type { PlayerAction } from '../actions/actions.ts';
import { isRedFive, tileKind, type Tile } from '../tiles/tiles.ts';
import { defaultRules } from '../rules/config.ts';
import type { RuleConfig } from '../rules/config.ts';
import { deal } from '../wall/wall.ts';
import { shuffle } from '../wall/random.ts';
import type { Shuffler } from '../wall/random.ts';
import { decompose, isComplete, shanten, toCounts, waits } from '../hand/analysis.ts';
import type { Kind, Meld } from '../hand/types.ts';
import { doraFromIndicator, score } from '../scoring/score.ts';
import type { ScoreResult, WinContext } from '../scoring/score.ts';

export interface Participant {
  id: string;
  name: string;
  kind: 'human' | 'cpu';
}

/** 王牌は嶺上牌4枚・表ドラ表示牌5枚・裏ドラ表示牌5枚の順。 */
export const DORA_INDICATOR_BASE = 4;
const URA_INDICATOR_BASE = 9;
/** リーチに必要な最低持ち点と供託点。 */
const RIICHI_POINTS = 1000;
/** リーチ宣言に必要なライブ山の最低枚数。 */
const RIICHI_LIVE_MIN = 4;
/** ノーテン罰符の総額。 */
const NOTEN_PENALTY = 3000;
const HONBA_RON = 300;
const HONBA_TSUMO = 100;

interface GameBase {
  id: string;
  seed: number;
  randomState: number;
  revision: number;
  rules: RuleConfig;
}

export interface Lobby extends GameBase {
  phase: 'LOBBY';
  participants: Participant[];
  ready: string[];
}

/** 副露の確定記録。tiles は鳴いた牌を含み、from は鳴かれた席（暗槓は自分）。 */
export interface MeldRecord {
  type: Meld['type'];
  kind: Kind;
  tiles: Tile[];
  from: number;
}

export interface SeatState extends Participant {
  points: number;
  hand: Tile[];
  river: Tile[];
  /** 副露に移った捨て牌。フリテン判定では河と合わせて参照する。 */
  calledDiscards: Tile[];
  melds: MeldRecord[];
  riichi: boolean;
  /** 自分の1順目（ツモ回数1）で宣言したダブル立直。 */
  riichiDouble: boolean;
  /** 宣言時の自分のツモ回数（一発の判定に使う）。 */
  riichiDraws: number;
  /** 宣言以降に他家も含め何らかの鳴きが入った（一発が消える）。 */
  riichiBroken: boolean;
  /** 立直後の見逃しによる永久フリテン。 */
  permFuriten: boolean;
  /** 同順内の見逃しフリテン（次の自分のツモで解消）。 */
  tempFuriten: boolean;
  riichiTile: Tile | null;
  /** この局の自分のツモ回数（ツモ中の牌を含む）。 */
  draws: number;
}

interface HandBase extends GameBase {
  seats: SeatState[];
  /** dealer = rotation % 4、場風 = 東 + floor(rotation / 4)。 */
  rotation: number;
  honba: number;
  /** 供託のリーチ棒の本数。 */
  deposits: number;
  /** 延長（東風→南入・半荘→西入）に入ったか。延長は1場まで。 */
  extended: boolean;
  live: Tile[];
  dead: Tile[];
  /** 成立済みの槓の数（槓ドラ表示牌は 1 + kanCount 枚）。 */
  kanCount: number;
  kanPlayers: boolean[];
  /** 鳴き・槓の回数（天和地和・ダブル立直・九種九牌の一発判定）。 */
  calls: number;
  records: readonly HandRecord[];
}

export interface TurnState extends HandBase {
  phase: 'WAITING_DISCARD';
  activeSeat: number;
  /** ツモ牌。鳴き後の打牌フェーズでは null。 */
  drawn: Tile | null;
  drawnRinshan: boolean;
  drawnLast: boolean;
  /** 食い替え禁止の牌種（鳴いた直後の打牌にのみ適用）。 */
  forbiddenKinds: readonly Kind[] | null;
  turnId: number;
}

export interface ReactionsState extends HandBase {
  phase: 'WAITING_REACTIONS';
  /** kan = true は加槓の槍槓窓（ロンのみ可）。 */
  target: { tile: Tile; from: number; kan: boolean; lastTile: boolean; riichi: boolean };
  reactions: readonly (PlayerAction | null)[];
  turnId: number;
}

export interface WinRecord {
  seat: number;
  tsumo: boolean;
  fromSeat: number | null;
  yaku: { name: string; han: number }[];
  han: number;
  fu: number;
  yakumanMultiplier: number;
  /** 和了者が受け取った総額（本場・供託を含む）。 */
  points: number;
  hand: Tile[];
  melds: MeldRecord[];
  riichi: boolean;
}

export interface HandRecord {
  rotation: number;
  honba: number;
  outcome: 'WIN' | 'EXHAUSTIVE' | 'ABORT';
  abort?: 'KYUSHU' | 'SUUFON' | 'SUCHA_RIICHI' | 'SUIKAN';
  wins: WinRecord[];
  /** 各席のこの局の点数増減（和了・罰符・供託の移動後）。 */
  deltas: number[];
  /** 荒牌時のテンパイ者の手牌（ノーテンは null）。 */
  tenpaiHands: readonly (Tile[] | null)[] | null;
  /** ツモ和了者・九種九牌宣言者など、局終了時に14枚持つ席（該当なしなら null）。 */
  extraHandSeat: number | null;
  /** 槍槓でロンされた加槓牌。成立済みの副露には含まれない。 */
  robbedTile?: Tile;
}

export interface HandResult extends HandBase {
  phase: 'HAND_RESULT';
  record: HandRecord;
}

export interface MatchResult extends HandBase {
  phase: 'MATCH_RESULT';
  record: HandRecord;
  /** 各席の順位（0がトップ）と最終スコア（千点換算、ウマ・オカ込み）。 */
  final: { ranks: number[]; scores: number[] };
}

export type Game = Lobby | TurnState | ReactionsState | HandResult | MatchResult;
export type ActionResult = { ok: true; game: Game } |
  { ok: false; reason: 'ILLEGAL_ACTION' | 'STALE_TURN'; game: Game };

export function createGame(id: string, participants: readonly Participant[], seed: number,
  rules: RuleConfig = defaultRules): Lobby {
  if (!id || participants.length !== 4 || new Set(participants.map(p => p.id)).size !== 4 ||
      participants.some(p => !p.id || !p.name || (p.kind !== 'cpu' && p.kind !== 'human'))) {
    throw new Error('Four distinct participants are required');
  }
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('Invalid seed');
  if ((rules.format !== 'east' && rules.format !== 'south') ||
      !Number.isSafeInteger(rules.startingPoints) || rules.startingPoints < 0 ||
      rules.redFives.length !== 3 ||
      rules.redFives.some(count => !Number.isInteger(count) || count < 0 || count > 4) ||
      !Number.isSafeInteger(rules.returnPoints) || rules.returnPoints < 0 ||
      rules.uma.length !== 4 || rules.uma.some(v => !Number.isSafeInteger(v)) ||
      typeof rules.headBump !== 'boolean') {
    throw new Error('Invalid rule configuration');
  }
  return {
    id, seed, randomState: seed, revision: 0, phase: 'LOBBY',
    rules: { ...rules, redFives: [...rules.redFives], uma: [...rules.uma] },
    participants: participants.map(p => ({ ...p })),
    ready: participants.filter(p => p.kind === 'cpu').map(p => p.id),
  };
}

type HandCarrier = GameBase & { records: readonly HandRecord[] };

function startHand(base: HandCarrier, seats: SeatState[], rotation: number, honba: number,
  deposits: number, extended: boolean, shuffler: Shuffler): TurnState {
  const dealer = rotation % 4;
  const wall = deal(base.randomState, dealer, shuffler);
  return {
    id: base.id, seed: base.seed, rules: base.rules, revision: base.revision,
    randomState: wall.seed, phase: 'WAITING_DISCARD', records: base.records,
    seats: seats.map((seat, i) => ({ ...seat, hand: wall.hands[i], river: [], calledDiscards: [], melds: [],
      riichi: false, riichiDouble: false, riichiDraws: 0, riichiBroken: false,
      permFuriten: false, tempFuriten: false, riichiTile: null,
      draws: i === dealer ? 1 : 0 })),
    rotation, honba, deposits, extended,
    live: wall.live, dead: wall.dead,
    kanCount: 0, kanPlayers: [false, false, false, false], calls: 0,
    activeSeat: dealer, drawn: wall.drawn, drawnRinshan: false, drawnLast: false,
    forbiddenKinds: null, turnId: base.revision,
  };
}

export function startReadyGame(lobby: Lobby, shuffler: Shuffler = shuffle): Game {
  if (!lobby.participants.every(p => lobby.ready.includes(p.id))) return lobby;
  const seating = shuffler(lobby.participants, lobby.randomState);
  const seats = seating.values.map(p => ({
    ...p, points: lobby.rules.startingPoints, hand: [], river: [], calledDiscards: [], melds: [],
    riichi: false, riichiDouble: false, riichiDraws: 0, riichiBroken: false,
    permFuriten: false, tempFuriten: false, riichiTile: null, draws: 0,
  }));
  return startHand({ ...lobby, randomState: seating.seed, revision: lobby.revision + 1, records: [] },
    seats, 0, 0, 0, false, shuffler);
}

// ---------------------------------------------------------------- helpers ---

const meldCount = (seat: SeatState): number => seat.melds.length;
const isMenzen = (seat: SeatState): boolean => seat.melds.every(m => m.type === 'ankan');
const countsOf = (tiles: readonly Tile[]): number[] => toCounts(tiles.map(tileKind));
const poolOf = (state: TurnState): Tile[] =>
  state.drawn !== null ? [...state.seats[state.activeSeat].hand, state.drawn]
    : [...state.seats[state.activeSeat].hand];

function takeTiles(hand: Tile[], kinds: readonly Kind[]): { hand: Tile[]; taken: Tile[] } {
  const rest = [...hand];
  const taken = kinds.map(kind => {
    const index = rest.findIndex(tile => tileKind(tile) === kind);
    return rest.splice(index, 1)[0];
  });
  return { hand: rest, taken };
}

function callInterrupts(seats: SeatState[]): SeatState[] {
  return seats.map(seat => ({ ...seat, riichiBroken: seat.riichi }));
}

function discardedKinds(seat: SeatState): Set<Kind> {
  return new Set([...seat.river, ...seat.calledDiscards].map(tileKind));
}

/** 和了状況を作り、最高点の分解を採用する。役なしは null。 */
function winScore(state: HandBase, seatIndex: number, winTile: Tile,
  flags: { tsumo: boolean; chankan: boolean; rinshan: boolean; lastTile: boolean }):
  { score: ScoreResult; concealed: Tile[] } | null {
  const seat = state.seats[seatIndex];
  const dealer = state.rotation % 4;
  const concealed = [...seat.hand, winTile];
  const shapes = decompose(countsOf(concealed), meldCount(seat));
  if (shapes.length === 0) return null;
  const melds: Meld[] = seat.melds.map(m => ({ type: m.type, kind: m.kind }));
  const seatWind = 27 + (seatIndex - dealer + 4) % 4;
  const roundWind = 27 + Math.floor(state.rotation / 4);
  const doraKinds: Kind[] = [];
  const uraDoraKinds: Kind[] = [];
  for (let i = 0; i <= state.kanCount; i++) {
    doraKinds.push(doraFromIndicator(tileKind(state.dead[DORA_INDICATOR_BASE + i])));
    if (seat.riichi) uraDoraKinds.push(doraFromIndicator(tileKind(state.dead[URA_INDICATOR_BASE + i])));
  }
  const allTiles = [...concealed, ...seat.melds.flatMap(m => m.tiles)];
  const redCount = allTiles.filter(tile => isRedFive(tile, state.rules.redFives)).length;
  const ippatsu = seat.riichi && !seat.riichiBroken
    && seat.draws - seat.riichiDraws <= (flags.tsumo ? 1 : 0);
  const firstTurnWin = flags.tsumo && state.calls === 0 && seat.draws === 1;
  let best: ScoreResult | null = null;
  for (const decomposition of shapes) {
    const ctx: WinContext = {
      decomposition, melds, winKind: tileKind(winTile), tsumo: flags.tsumo,
      seatWind, roundWind, dealer: seatIndex === dealer,
      riichi: seat.riichi, doubleRiichi: seat.riichiDouble, ippatsu,
      lastTile: flags.lastTile, rinshan: flags.rinshan, chankan: flags.chankan,
      firstTurnWin, doraKinds, uraDoraKinds, redCount,
    };
    const result = score(ctx);
    if (result && (best === null || result.basePoints > best.basePoints
      || (result.basePoints === best.basePoints && (result.han > best.han
        || (result.han === best.han && result.fu > best.fu))))) {
      best = result;
    }
  }
  return best === null ? null : { score: best, concealed };
}

/** 他家の打牌・加槓に対してロンが成立するか（役・フリテン込み）。 */
function ronScore(state: ReactionsState, seatIndex: number) {
  const { tile, kan, lastTile } = state.target;
  return winScore(state, seatIndex, tile,
    { tsumo: false, chankan: kan, rinshan: false, lastTile });
}

function ronEligible(state: ReactionsState, seatIndex: number): boolean {
  const seat = state.seats[seatIndex];
  if (seat.permFuriten || seat.tempFuriten) return false;
  if (ronScore(state, seatIndex) === null) return false;
  const ownDiscards = discardedKinds(seat);
  return waits(countsOf(seat.hand), meldCount(seat)).every(kind => !ownDiscards.has(kind));
}

// ----------------------------------------------------------- legal actions ---

export function legalActions(game: Game, playerId: string): PlayerAction[] {
  if (game.phase === 'LOBBY') {
    return game.participants.some(p => p.id === playerId) && !game.ready.includes(playerId)
      ? [{ type: 'READY' }] : [];
  }
  if (game.phase === 'WAITING_DISCARD') {
    const seat = game.seats[game.activeSeat];
    if (seat.id !== playerId) return [];
    return turnActions(game);
  }
  if (game.phase === 'WAITING_REACTIONS') {
    const seatIndex = game.seats.findIndex(seat => seat.id === playerId);
    if (seatIndex < 0 || seatIndex === game.target.from || game.reactions[seatIndex]) return [];
    return reactionOptions(game, seatIndex);
  }
  return [];
}

function turnActions(state: TurnState): PlayerAction[] {
  const seat = state.seats[state.activeSeat];
  const pool = poolOf(state);
  const counts = countsOf(pool);
  const out: PlayerAction[] = [];
  if (seat.riichi) {
    // 立直後はツモ切りのみ（暗槓は waits 同一なら別途可）
    if (state.drawn !== null) out.push({ type: 'DISCARD', turnId: state.turnId, tile: state.drawn });
  } else {
    const forbidden = new Set(state.forbiddenKinds ?? []);
    const canRiichi = isMenzen(seat) && seat.points >= RIICHI_POINTS
      && state.live.length >= RIICHI_LIVE_MIN;
    const riverKinds = discardedKinds(seat);
    for (const tile of pool) {
      if (forbidden.has(tileKind(tile))) continue;
      let riichi = false;
      if (canRiichi) {
        counts[tileKind(tile)]--;
        if (shanten(counts, meldCount(seat)) === 0) {
          // 打牌後テンパイかつ、その待ちが自分の河にない（フリテンリーチ禁止）
          const waitsKinds = waits(counts, meldCount(seat));
          riichi = waitsKinds.every(kind => !riverKinds.has(kind));
        }
        counts[tileKind(tile)]++;
      }
      // リーチできる牌も、リーチせずに打つ（ダマ）選択肢を残す。
      out.push({ type: 'DISCARD', turnId: state.turnId, tile });
      if (riichi) out.push({ type: 'DISCARD', turnId: state.turnId, tile, riichi: true });
    }
  }
  if (state.drawn !== null) {
    // ツモ和了
    const winTile = state.drawn;
    if (winScore(state, state.activeSeat, winTile,
        { tsumo: true, chankan: false, rinshan: state.drawnRinshan, lastTile: state.drawnLast }) !== null) {
      out.push({ type: 'TSUMO', turnId: state.turnId });
    }
  }
  // 暗槓・加槓（立直後は待ちが変わらない場合のみ）
  const restCounts = countsOf(seat.hand);
  const waitsBefore = seat.riichi ? waits(restCounts, meldCount(seat)) : null;
  const kanKinds = new Set<number>();
  if (state.drawn !== null && canKan(state)) {
    for (let kind = 0; kind < 34; kind++) {
      if (counts[kind] === 4 ||
          (counts[kind] >= 1 && seat.melds.some(m => m.type === 'pon' && m.kind === kind))) {
        kanKinds.add(kind);
      }
    }
  }
  for (const kind of kanKinds) {
    const poolKindCount = counts[kind];
    const isAnkan = poolKindCount === 4;
    if (seat.riichi) {
      if (!isAnkan || state.drawn === null || tileKind(state.drawn) !== kind) continue;
      const after = [...counts];
      after[kind] -= 4;
      const waitsAfter = waits(after, meldCount(seat) + 1);
      if (waitsBefore === null || waitsAfter.length !== waitsBefore.length
        || waitsAfter.some(k => !waitsBefore.includes(k))) continue;
    }
    out.push(isAnkan
      ? { type: 'ANKAN', turnId: state.turnId, kind }
      : { type: 'KAKAN', turnId: state.turnId, kind });
  }
  // 九種九牌（1順目・鳴き前に限る）
  if (state.drawn !== null && seat.draws === 1 && state.calls === 0) {
    const yaochuu = counts.filter((count, kind) => count > 0 && (kind >= 27 || kind % 9 === 0 || kind % 9 === 8)).length;
    if (yaochuu >= 9) out.push({ type: 'KYUSHU', turnId: state.turnId });
  }
  return out;
}

function canKan(state: HandBase): boolean {
  return state.kanCount < 4 && state.live.length > 0;
}

function fourKanDraw(state: HandBase): boolean {
  return state.kanCount === 4 && state.kanPlayers.filter(Boolean).length > 1;
}

function chiForbidden(low: Kind, called: Kind): Kind[] {
  const swapped = called === low ? low + 3 : called === low + 2 ? low - 1 : called;
  return Math.floor(swapped / 9) === Math.floor(low / 9) ? [called, swapped] : [called];
}

function reactionOptions(state: ReactionsState, seatIndex: number): PlayerAction[] {
  const seat = state.seats[seatIndex];
  const kind = tileKind(state.target.tile);
  const out: PlayerAction[] = [];
  if (ronEligible(state, seatIndex)) {
    out.push({ type: 'RON', turnId: state.turnId });
  }
  if (!state.target.kan && state.live.length > 0 && !fourKanDraw(state) && !seat.riichi) {
    const counts = countsOf(seat.hand);
    if (counts[kind] >= 2 && seat.hand.some(tile => tileKind(tile) !== kind)) {
      out.push({ type: 'PON', turnId: state.turnId });
    }
    if (counts[kind] >= 3 && canKan(state)) out.push({ type: 'MINKAN', turnId: state.turnId });
    if (kind < 27 && seatIndex === (state.target.from + 1) % 4) {
      for (let low = kind - 2; low <= kind; low++) {
        if (low < 0 || Math.floor(low / 9) !== Math.floor(kind / 9) || low % 9 > 6) continue;
        const needed = [low, low + 1, low + 2].filter(k => k !== kind);
        if (!needed.every(k => counts[k] >= 1)) continue;
        const forbidden = chiForbidden(low, kind);
        if (takeTiles(seat.hand, needed).hand.some(tile => !forbidden.includes(tileKind(tile)))) {
          out.push({ type: 'CHI', turnId: state.turnId, kind: low });
        }
      }
    }
  }
  out.push({ type: 'PASS', turnId: state.turnId });
  return out;
}

// ------------------------------------------------------------ apply action ---

function matches(candidate: PlayerAction, action: PlayerAction): boolean {
  if (candidate.type !== action.type) return false;
  if ('turnId' in candidate && !('turnId' in action)) return false;
  if (candidate.type === 'DISCARD' && action.type === 'DISCARD') {
    return candidate.tile === action.tile
      && (action.riichi === undefined || action.riichi === false
        || (action.riichi === true && candidate.riichi === true));
  }
  return !('kind' in candidate) || ('kind' in action && candidate.kind === action.kind);
}

export function applyAction(game: Game, playerId: string, action: PlayerAction, shuffler: Shuffler = shuffle): ActionResult {
  if (game.phase === 'LOBBY') {
    if (action.type !== 'READY'
      || !game.participants.some(p => p.id === playerId) || game.ready.includes(playerId)) {
      return { ok: false, game, reason: 'ILLEGAL_ACTION' };
    }
    const ready: Lobby = { ...game, revision: game.revision + 1, ready: [...game.ready, playerId] };
    return { ok: true, game: startReadyGame(ready, shuffler) };
  }
  const seatIndex = game.seats.findIndex(seat => seat.id === playerId);
  if (seatIndex < 0) return { ok: false, game, reason: 'ILLEGAL_ACTION' };
  const turnId = game.phase === 'WAITING_DISCARD' || game.phase === 'WAITING_REACTIONS'
    ? game.turnId : null;
  if (turnId !== null && 'turnId' in action && action.turnId !== turnId) {
    return { ok: false, game, reason: 'STALE_TURN' };
  }
  if (!legalActions(game, playerId).some(candidate => matches(candidate, action))) {
    return { ok: false, game, reason: 'ILLEGAL_ACTION' };
  }
  const revision = game.revision + 1;
  if (game.phase === 'WAITING_DISCARD') {
    return { ok: true, game: applyTurnAction({ ...game, revision }, seatIndex, action) };
  }
  if (game.phase === 'WAITING_REACTIONS') {
    return { ok: true, game: applyReaction({ ...game, revision }, seatIndex, action) };
  }
  return { ok: false, game, reason: 'ILLEGAL_ACTION' };
}

// ------------------------------------------------------- turn action (self) ---

function applyTurnAction(state: TurnState, seatIndex: number, action: PlayerAction): Game {
  if (action.type === 'TSUMO') return resolveTsumo(state, seatIndex);
  if (action.type === 'ANKAN') return applyAnkan(state, seatIndex, action.kind);
  if (action.type === 'KAKAN') return applyKakan(state, seatIndex, action.kind);
  if (action.type === 'KYUSHU') {
    // 宣言時のツモ牌は手牌に含めたまま局を終える（牌の所在を保全する）
    const seats = state.seats.map(seat => ({ ...seat }));
    const declarer = seats[seatIndex];
    declarer.hand = state.drawn !== null ? [...declarer.hand, state.drawn] : declarer.hand;
    const kyushu: HandBase = { ...state, seats };
    return handOver(kyushu, { rotation: state.rotation, honba: state.honba,
      outcome: 'ABORT', abort: 'KYUSHU', wins: [], deltas: [0, 0, 0, 0],
      tenpaiHands: null, extraHandSeat: seatIndex });
  }
  if (action.type === 'DISCARD') return applyDiscard(state, seatIndex, action);
  return state;
}

function applyDiscard(state: TurnState, seatIndex: number,
  action: { tile: Tile; riichi?: boolean }): Game {
  const seats = state.seats.map(seat => ({ ...seat }));
  const seat = seats[seatIndex];
  const pool = state.drawn !== null ? [...seat.hand, state.drawn] : [...seat.hand];
  const discarded = pool.splice(pool.indexOf(action.tile), 1)[0];
  seat.hand = pool;
  seat.river = [...seat.river, discarded];
  // 立直者が和了れるツモを見送った場合は永久フリテン
  if (seat.riichi && state.drawn !== null && !action.riichi) {
    if (winScore(state, seatIndex, state.drawn,
        { tsumo: true, chankan: false, rinshan: state.drawnRinshan, lastTile: state.drawnLast }) !== null) {
      seat.permFuriten = true;
    }
  }
  return {
    ...state, seats,
    phase: 'WAITING_REACTIONS',
    target: { tile: discarded, from: seatIndex, kan: false, lastTile: state.drawnLast,
      riichi: action.riichi === true },
    reactions: [null, null, null, null],
    turnId: state.revision,
  };
}

function applyAnkan(state: TurnState, seatIndex: number, kind: Kind): Game {
  const seats = callInterrupts(state.seats);
  const seat = seats[seatIndex];
  const pool = poolOf(state);
  const tiles = pool.filter(tile => tileKind(tile) === kind);
  const rest = pool.filter(tile => tileKind(tile) !== kind);
  seat.hand = rest;
  seat.melds = [...seat.melds, { type: 'ankan', kind, tiles, from: seatIndex }];
  return rinshanTurn({ ...state, seats, calls: state.calls + 1 }, seatIndex);
}

function applyKakan(state: TurnState, seatIndex: number, kind: Kind): Game {
  const seats = state.seats.map(seat => ({ ...seat }));
  const seat = seats[seatIndex];
  const pool = poolOf(state);
  const tile = pool.find(t => tileKind(t) === kind)!;
  seat.hand = pool.filter(t => t !== tile);
  return {
    ...state, seats,
    phase: 'WAITING_REACTIONS',
    target: { tile, from: seatIndex, kan: true, lastTile: false, riichi: false },
    reactions: [null, null, null, null],
    turnId: state.revision,
  };
}

/** 槓成立後の嶺上ツモ。王牌は14枚を維持する。 */
function rinshanTurn(base: HandBase, seatIndex: number): TurnState {
  const dead = [...base.dead];
  const live = [...base.live];
  const rinshan = dead[base.kanCount];
  dead[base.kanCount] = live.pop()!;
  const seats = base.seats.map(seat => ({ ...seat }));
  seats[seatIndex].draws += 1;
  seats[seatIndex].tempFuriten = false;
  return {
    ...base, seats, live, dead, phase: 'WAITING_DISCARD',
    kanCount: base.kanCount + 1,
    kanPlayers: base.kanPlayers.map((flag, i) => i === seatIndex || flag),
    activeSeat: seatIndex, drawn: rinshan, drawnRinshan: true, drawnLast: false,
    forbiddenKinds: null, turnId: base.revision,
  };
}

function resolveTsumo(state: TurnState, seatIndex: number): Game {
  const winTile = state.drawn!;
  const win = winScore(state, seatIndex, winTile,
    { tsumo: true, chankan: false, rinshan: state.drawnRinshan, lastTile: state.drawnLast });
  if (!win) throw new Error('役のないツモ和了は適用できない');
  const dealer = state.rotation % 4;
  const seats = state.seats.map(seat => ({ ...seat }));
  const deltas = [0, 0, 0, 0];
  let received = 0;
  for (let i = 0; i < 4; i++) {
    if (i === seatIndex) continue;
    const payer = i === dealer ? win.score.tsumoFromDealer : win.score.tsumoFromNonDealer;
    const pay = payer + state.honba * HONBA_TSUMO;
    seats[i].points -= pay;
    deltas[i] -= pay;
    received += pay;
  }
  received += state.deposits * RIICHI_POINTS;
  seats[seatIndex].points += received;
  deltas[seatIndex] += received;
  // ツモ和了の14枚目は和了者の手牌として局終了時まで公開する
  seats[seatIndex].hand = win.concealed;
  const record: HandRecord = {
    rotation: state.rotation, honba: state.honba, outcome: 'WIN',
    wins: [{
      seat: seatIndex, tsumo: true, fromSeat: null, yaku: win.score.yaku,
      han: win.score.han, fu: win.score.fu, yakumanMultiplier: win.score.yakumanMultiplier,
      points: received, hand: win.concealed, melds: seats[seatIndex].melds,
      riichi: seats[seatIndex].riichi,
    }],
    deltas, tenpaiHands: null, extraHandSeat: seatIndex,
  };
  return handOver({ ...state, seats, deposits: 0 }, record);
}

// ---------------------------------------------------------- reaction window ---

function applyReaction(state: ReactionsState, seatIndex: number, action: PlayerAction): Game {
  const reactions = [...state.reactions];
  reactions[seatIndex] = action;
  const settled = { ...state, reactions };
  const all = state.seats.every((_, i) => i === state.target.from || reactions[i]);
  return all ? resolveReactions(settled) : settled;
}

function resolveReactions(state: ReactionsState): Game {
  const ronSeats: number[] = [];
  const passSeats: number[] = [];
  for (let i = 0; i < 4; i++) {
    if (i === state.target.from) continue;
    if (state.reactions[i]?.type === 'RON') ronSeats.push(i);
    else if (isComplete(countsOf([...state.seats[i].hand, state.target.tile]), meldCount(state.seats[i]))) {
      passSeats.push(i);
    }
  }
  if (ronSeats.length > 0) return resolveRon(state, ronSeats);
  // 和了を見送った席はフリテン（立直者は永久）
  const seats = state.seats.map(seat => ({ ...seat }));
  for (const i of passSeats) {
    if (seats[i].riichi) seats[i].permFuriten = true;
    else seats[i].tempFuriten = true;
  }
  const { from, tile, riichi } = state.target;
  if (riichi) {
    const seat = seats[from];
    seat.riichi = true;
    seat.riichiDouble = seat.draws === 1 && state.calls === 0;
    seat.riichiDraws = seat.draws;
    seat.riichiTile = tile;
    seat.points -= RIICHI_POINTS;
  }
  const marked = { ...state, seats, deposits: state.deposits + Number(riichi) };
  if (state.target.kan) return afterKakanPasses(marked);
  const claim = findClaim(marked, ['PON', 'MINKAN']) ?? findClaim(marked, ['CHI']);
  if (claim) return resolveClaim(marked, claim.seat, claim.action);
  return discardSettled(marked);
}

function findClaim(state: ReactionsState, types: readonly PlayerAction['type'][]):
  { seat: number; action: PlayerAction } | undefined {
  for (let offset = 1; offset < 4; offset++) {
    const i = (state.target.from + offset) % 4;
    const reaction = state.reactions[i];
    if (reaction && types.includes(reaction.type)) return { seat: i, action: reaction };
  }
  return undefined;
}

function afterKakanPasses(state: ReactionsState): Game {
  const { from, tile } = state.target;
  const seats = callInterrupts(state.seats);
  const seat = seats[from];
  seat.melds = seat.melds.map(meld => meld.type === 'pon' && meld.kind === tileKind(tile)
    ? { ...meld, type: 'kakan', tiles: [...meld.tiles, tile] } : meld);
  return rinshanTurn({ ...state, seats, calls: state.calls + 1 }, from);
}

function resolveClaim(state: ReactionsState, seatIndex: number,
  action: PlayerAction): Game {
  const seats = callInterrupts(state.seats);
  const seat = seats[seatIndex];
  const kind = tileKind(state.target.tile);
  const from = state.target.from;
  seats[from].river = seats[from].river.filter(tile => tile !== state.target.tile);
  seats[from].calledDiscards = [...seats[from].calledDiscards, state.target.tile];
  let forbidden: Kind[] = [];
  if (action.type === 'PON' || action.type === 'MINKAN') {
    const need = action.type === 'PON' ? 2 : 3;
    const picked = takeTiles(seat.hand, Array.from({ length: need }, () => kind));
    seat.hand = picked.hand;
    seat.melds = [...seat.melds, {
      type: action.type === 'PON' ? 'pon' : 'minkan',
      kind, tiles: [...picked.taken, state.target.tile], from,
    }];
    forbidden = [kind];
  } else if (action.type === 'CHI') {
    const low = action.kind;
    const needed = [low, low + 1, low + 2].filter(k => k !== kind);
    const picked = takeTiles(seat.hand, needed);
    seat.hand = picked.hand;
    seat.melds = [...seat.melds, {
      type: 'chi', kind: low, tiles: [...picked.taken, state.target.tile], from,
    }];
    forbidden = chiForbidden(low, kind);
  } else {
    return state;
  }
  const base: HandBase = { ...state, seats, calls: state.calls + 1 };
  if (action.type === 'MINKAN') {
    return rinshanTurn(base, seatIndex);
  }
  return {
    ...base, phase: 'WAITING_DISCARD', activeSeat: seatIndex,
    drawn: null, drawnRinshan: false, drawnLast: false,
    forbiddenKinds: forbidden, turnId: base.revision,
  };
}

function resolveRon(state: ReactionsState, ronSeats: readonly number[]): Game {
  const from = state.target.from;
  const order = [1, 2, 3].map(offset => (from + offset) % 4);
  let winners = order.filter(seat => ronSeats.includes(seat));
  if (state.rules.headBump) winners = winners.slice(0, 1);
  const seats = state.seats.map(seat => ({ ...seat }));
  const deltas = [0, 0, 0, 0];
  const records: WinRecord[] = [];
  for (const seatIndex of winners) {
    const win = ronScore(state, seatIndex);
    if (!win) throw new Error('役のないロンは適用できない');
    const pay = win.score.ron;
    seats[from].points -= pay;
    deltas[from] -= pay;
    seats[seatIndex].points += pay;
    deltas[seatIndex] += pay;
    records.push({
      seat: seatIndex, tsumo: false, fromSeat: from, yaku: win.score.yaku,
      han: win.score.han, fu: win.score.fu, yakumanMultiplier: win.score.yakumanMultiplier,
      points: pay, hand: win.concealed, melds: seats[seatIndex].melds,
      riichi: seats[seatIndex].riichi,
    });
  }
  // 供託と本場は放銃者から最も近い和了者が受け取る
  const closest = winners[0];
  const honbaPoints = state.honba * HONBA_RON;
  const extras = state.deposits * RIICHI_POINTS + honbaPoints;
  seats[from].points -= honbaPoints;
  deltas[from] -= honbaPoints;
  seats[closest].points += extras;
  deltas[closest] += extras;
  records[0].points += extras;
  const record: HandRecord = {
    rotation: state.rotation, honba: state.honba, outcome: 'WIN', wins: records,
    deltas, tenpaiHands: null, extraHandSeat: null,
    ...(state.target.kan ? { robbedTile: state.target.tile } : {}),
  };
  return handOver({ ...state, seats, deposits: 0 }, record);
}

function abortRecord(state: HandBase, abort: NonNullable<HandRecord['abort']>): HandRecord {
  return { rotation: state.rotation, honba: state.honba, outcome: 'ABORT', abort,
    wins: [], deltas: [0, 0, 0, 0], tenpaiHands: null, extraHandSeat: null };
}

/** 打牌が他家に取られなかった後の処理（各種流局判定と次のツモ）。 */
function discardSettled(state: ReactionsState): Game {
  const from = state.target.from;
  if (fourKanDraw(state)) return handOver(state, abortRecord(state, 'SUIKAN'));
  const firstDiscards = state.seats.every(seat => seat.river.length === 1);
  if (firstDiscards && state.calls === 0) {
    const kind = tileKind(state.target.tile);
    if (kind >= 27 && kind <= 30
      && state.seats.every(seat => tileKind(seat.river[0]) === kind)) {
      return handOver(state, abortRecord(state, 'SUUFON'));
    }
  }
  if (state.seats.every(seat => seat.riichi)) {
    return handOver(state, abortRecord(state, 'SUCHA_RIICHI'));
  }
  if (state.live.length === 0) return resolveExhaustive(state);
  const seats = state.seats.map(seat => ({ ...seat }));
  const next = (from + 1) % 4;
  const drawn = state.live[0];
  seats[next].draws += 1;
  seats[next].tempFuriten = false;
  return {
    ...state, seats, phase: 'WAITING_DISCARD',
    live: state.live.slice(1), activeSeat: next, drawn,
    drawnRinshan: false, drawnLast: state.live.length === 1,
    forbiddenKinds: null, turnId: state.revision,
  };
}

function resolveExhaustive(state: ReactionsState): Game {
  const seats = state.seats.map(seat => ({ ...seat }));
  const deltas = [0, 0, 0, 0];
  const tenpaiHands: (Tile[] | null)[] = [];
  const tenpaiFlags = seats.map(seat =>
    shanten(countsOf(seat.hand), meldCount(seat)) === 0);
  const tenpaiCount = tenpaiFlags.filter(Boolean).length;
  if (tenpaiCount > 0 && tenpaiCount < 4) {
    const gain = NOTEN_PENALTY / tenpaiCount;
    const loss = NOTEN_PENALTY / (4 - tenpaiCount);
    for (let i = 0; i < 4; i++) {
      const amount = tenpaiFlags[i] ? gain : -loss;
      seats[i].points += amount;
      deltas[i] += amount;
    }
  }
  for (let i = 0; i < 4; i++) tenpaiHands.push(tenpaiFlags[i] ? [...seats[i].hand] : null);
  const record: HandRecord = {
    rotation: state.rotation, honba: state.honba, outcome: 'EXHAUSTIVE',
    wins: [], deltas, tenpaiHands, extraHandSeat: null,
  };
  return handOver({ ...state, seats }, record);
}

function handOver(state: HandBase, record: HandRecord): HandResult {
  const { id, seed, randomState, revision, rules, seats, rotation, honba, deposits,
    extended, live, dead, kanCount, kanPlayers, calls, records } = state;
  const settled = { ...record, deltas: record.deltas.map((delta, i) =>
    delta - (seats[i].riichi ? RIICHI_POINTS : 0)) };
  return { id, seed, randomState, revision, rules, seats, rotation, honba, deposits,
    extended, live, dead, kanCount, kanPlayers, calls,
    records: [...records, settled], record: settled, phase: 'HAND_RESULT' };
}

// ------------------------------------------------------------ match ending ---

/** 局結果から次局へ進める。対局終了（飛び・終了条件・延長打ち切り）なら MATCH_RESULT。 */
export function advanceHand(game: HandResult, shuffler: Shuffler = shuffle): Game {
  if (game.phase !== 'HAND_RESULT') return game;
  const record = game.record;
  const dealer = game.rotation % 4;
  const dealerPoints = game.seats[dealer].points;
  const dealerTenpai = record.outcome === 'EXHAUSTIVE'
    && record.tenpaiHands != null && record.tenpaiHands[dealer] != null;
  const renchan = record.outcome === 'WIN' ? record.wins.some(win => win.seat === dealer)
    : record.outcome === 'ABORT' ? true : dealerTenpai;
  const scheduledHands = game.rules.format === 'east' ? 4 : 8;
  const currentMax = scheduledHands + (game.extended ? 4 : 0);
  const points = game.seats.map(seat => seat.points);
  const topPoints = Math.max(...points);
  const soleTop = points.every((_, i) => i === dealer || points[i] < dealerPoints);
  const isOorasu = game.rotation === currentMax - 1;
  let matchEnd = points.some(p => p < 0);
  if (!matchEnd && game.extended) {
    // 延長中は誰かが返し点に届いた局、または延長1場の終了で終了
    matchEnd = topPoints >= game.rules.returnPoints || isOorasu;
  } else if (!matchEnd) {
    if (renchan && isOorasu && soleTop && record.outcome !== 'ABORT') matchEnd = true;
    else if (!renchan && game.rotation + 1 >= scheduledHands
      && topPoints >= game.rules.returnPoints) matchEnd = true;
  }
  if (matchEnd) return matchResult(game);
  const extended = !game.extended && !renchan && game.rotation + 1 >= scheduledHands
    && topPoints < game.rules.returnPoints;
  // 本場: 連荘・流局で+1、子の和了で0
  const honba = renchan || record.outcome !== 'WIN' ? game.honba + 1 : 0;
  return startHand({ ...game, revision: game.revision + 1 }, game.seats,
    renchan ? game.rotation : game.rotation + 1, honba, game.deposits, extended, shuffler);
}

function matchResult(game: HandResult): MatchResult {
  const points = game.seats.map(seat => seat.points);
  const order = [0, 1, 2, 3].sort((a, b) => points[b] - points[a] || a - b);
  const ranks = [0, 0, 0, 0];
  for (let rank = 0; rank < 4; rank++) ranks[order[rank]] = rank;
  points[order[0]] += game.deposits * RIICHI_POINTS;
  const oka = (game.rules.returnPoints - game.rules.startingPoints) * 4 / 1000;
  const scores = points.map((point, seat) =>
    (point - game.rules.returnPoints) / 1000
    + game.rules.uma[ranks[seat]] + (ranks[seat] === 0 ? oka : 0));
  return { ...game, phase: 'MATCH_RESULT', revision: game.revision + 1, deposits: 0,
    seats: game.seats.map((seat, i) => ({ ...seat, points: points[i] })),
    final: { ranks, scores } };
}
