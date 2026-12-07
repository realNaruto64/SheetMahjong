import type { Decomposition, Kind, Meld } from '../hand/types.ts';

/** 和了状況。doraKinds は表示牌ではなくドラ種（槓ドラ込み・重複可）。 */
export interface WinContext {
  decomposition: Decomposition;
  melds: Meld[];
  winKind: Kind;
  tsumo: boolean;
  seatWind: Kind;
  roundWind: Kind;
  dealer: boolean;
  riichi: boolean;
  doubleRiichi: boolean;
  ippatsu: boolean;
  lastTile: boolean;
  rinshan: boolean;
  chankan: boolean;
  firstTurnWin: boolean;
  doraKinds: Kind[];
  uraDoraKinds: Kind[];
  redCount: number;
}

/** 点数結果。ron は和了者の受け取り総額（ツモ時0）。
 *  ツモ時は各支払者の支払額（親ツモ時 tsumoFromDealer=0）。本場・供託は含まない。 */
export interface ScoreResult {
  yaku: { name: string; han: number }[];
  han: number;
  fu: number;
  yakumanMultiplier: number;
  basePoints: number;
  ron: number;
  tsumoFromDealer: number;
  tsumoFromNonDealer: number;
}

type NormalForm = Extract<Decomposition, { form: 'normal' }>;
type ChiitoiForm = Extract<Decomposition, { form: 'chiitoi' }>;
type KokushiForm = Extract<Decomposition, { form: 'kokushi' }>;

const EAST = 27;
const NORTH = 30;
const HAKU = 31;
const CHUN = 33;
const WINDS: readonly Kind[] = [27, 28, 29, 30];
const DRAGONS: readonly Kind[] = [31, 32, 33];
const WIND_NAMES: readonly string[] = ['東', '南', '西', '北'];
const DRAGON_NAMES: readonly string[] = ['白', '發', '中'];
// 緑一色の構成牌: 2,3,4,6,8索 + 發
const GREEN_KINDS = new Set<Kind>([19, 20, 21, 23, 25, 32]);

interface YakuEntry {
  name: string;
  han: number;
}

const isHonor = (kind: Kind): boolean => kind >= 27;
const isYaochuu = (kind: Kind): boolean => kind >= 27 || kind % 9 === 0 || kind % 9 === 8;
const suitOf = (kind: Kind): number => Math.floor(kind / 9);
const windName = (kind: Kind): string => WIND_NAMES[kind - 27];
const dragonName = (kind: Kind): string => DRAGON_NAMES[kind - 31];

/** ドラ表示牌 → ドラ種。数牌は9→1、風は東南西北循環、三元は白發中循環。 */
export function doraFromIndicator(indicator: Kind): Kind {
  if (indicator < 27) return indicator % 9 === 8 ? indicator - 8 : indicator + 1;
  if (indicator <= NORTH) return indicator === NORTH ? EAST : indicator + 1;
  return indicator === CHUN ? HAKU : indicator + 1;
}

class TileCounts {
  private readonly map = new Map<Kind, number>();

  add(kind: Kind, count: number): void {
    this.map.set(kind, (this.map.get(kind) ?? 0) + count);
  }

  get(kind: Kind): number {
    return this.map.get(kind) ?? 0;
  }

  kinds(): Kind[] {
    return [...this.map.keys()];
  }

  every(predicate: (kind: Kind) => boolean): boolean {
    return this.kinds().every(predicate);
  }

  doraCount(doraKinds: Kind[]): number {
    let total = 0;
    for (const kind of doraKinds) total += this.get(kind);
    return total;
  }
}

class YakumanList {
  readonly entries: YakuEntry[] = [];
  multiplier = 0;

  add(name: string, mult: number): void {
    this.entries.push({ name, han: 13 * mult });
    this.multiplier += mult;
  }
}

function suitInfo(counts: TileCounts): { suits: Set<number>; hasHonor: boolean } {
  const suits = new Set<number>();
  let hasHonor = false;
  for (const kind of counts.kinds()) {
    if (isHonor(kind)) hasHonor = true;
    else suits.add(suitOf(kind));
  }
  return { suits, hasHonor };
}

function addSituationYaku(ctx: WinContext, entries: YakuEntry[], yakuman: YakumanList): void {
  if (ctx.riichi) {
    entries.push(ctx.doubleRiichi ? { name: 'ダブル立直', han: 2 } : { name: '立直', han: 1 });
  }
  if (ctx.ippatsu) entries.push({ name: '一発', han: 1 });
  if (ctx.firstTurnWin) yakuman.add(ctx.dealer ? '天和' : '地和', 1);
  if (ctx.rinshan && ctx.tsumo) entries.push({ name: '嶺上開花', han: 1 });
  if (ctx.chankan && !ctx.tsumo) entries.push({ name: '槍槓', han: 1 });
  if (ctx.lastTile) entries.push({ name: ctx.tsumo ? '海底摸月' : '河底撈魚', han: 1 });
}

function addDoraYaku(ctx: WinContext, counts: TileCounts, entries: YakuEntry[]): void {
  const dora = counts.doraCount(ctx.doraKinds);
  if (dora > 0) entries.push({ name: 'ドラ', han: dora });
  // 裏ドラは立直の和了時のみ
  const ura = ctx.riichi ? counts.doraCount(ctx.uraDoraKinds) : 0;
  if (ura > 0) entries.push({ name: '裏ドラ', han: ura });
  if (ctx.redCount > 0) entries.push({ name: '赤ドラ', han: ctx.redCount });
}

/** 役・翻・符・点数を計算する。役なし（ドラのみ）は null。
 *  和了牌の位置の解釈が複数ある場合は最高点を採用する（高点法）。 */
export function score(ctx: WinContext): ScoreResult | null {
  const d = ctx.decomposition;
  if (d.form === 'kokushi') return scoreKokushi(ctx, d);
  if (d.form === 'chiitoi') return scoreChiitoi(ctx, d);
  return scoreNormal(ctx, d);
}

type Wait = 'tanki' | 'shanpon' | 'ryanmen' | 'kanchan' | 'penchan';

/** 和了牌を取り除いた位置から待ち形を読む。両面・嵌張・辺張・単騎・双碰。 */
function waitReadings(d: NormalForm, win: Kind): Wait[] {
  const out: Wait[] = [];
  const push = (wait: Wait) => {
    if (!out.includes(wait)) out.push(wait);
  };
  if (d.pair === win) push('tanki');
  for (const set of d.sets) {
    if (set.type === 'triplet' && set.kind === win) push('shanpon');
    if (set.type === 'run' && set.kind <= win && win <= set.kind + 2) {
      const offset = win - set.kind;
      if (offset === 1) push('kanchan');
      else if (offset === 0) push(win % 9 === 6 ? 'penchan' : 'ryanmen');
      else push(win % 9 === 2 ? 'penchan' : 'ryanmen');
    }
  }
  return out;
}

function scoreNormal(ctx: WinContext, d: NormalForm): ScoreResult | null {
  let best: ScoreResult | null = null;
  for (const wait of waitReadings(d, ctx.winKind)) {
    const result = scoreNormalWait(ctx, d, wait);
    if (result && isBetter(result, best)) best = result;
  }
  return best;
}

function isBetter(a: ScoreResult, b: ScoreResult | null): boolean {
  if (!b) return true;
  if (a.basePoints !== b.basePoints) return a.basePoints > b.basePoints;
  if (a.han !== b.han) return a.han > b.han;
  return a.fu > b.fu;
}

function scoreNormalWait(ctx: WinContext, d: NormalForm, wait: Wait): ScoreResult | null {
  const win = ctx.winKind;
  // 暗槓のみが門前を保つ（加槓はポンを含む）
  const menzen = ctx.melds.every(m => m.type === 'ankan');

  const triplets: { kind: Kind; concealed: boolean }[] = [];
  const kans: { kind: Kind; concealed: boolean }[] = [];
  const concealedRuns: Kind[] = [];
  const allRuns: Kind[] = [];
  const counts = new TileCounts();

  counts.add(d.pair, 2);
  const addRun = (kind: Kind) => {
    counts.add(kind, 1);
    counts.add(kind + 1, 1);
    counts.add(kind + 2, 1);
  };
  for (const set of d.sets) {
    if (set.type === 'run') {
      concealedRuns.push(set.kind);
      allRuns.push(set.kind);
      addRun(set.kind);
    } else {
      // ロンで和了牌が完成させた刻子は明刻
      const wonNow = wait === 'shanpon' && set.kind === win;
      triplets.push({ kind: set.kind, concealed: !(wonNow && !ctx.tsumo) });
      counts.add(set.kind, 3);
    }
  }
  for (const meld of ctx.melds) {
    if (meld.type === 'chi') {
      allRuns.push(meld.kind);
      addRun(meld.kind);
    } else {
      const concealed = meld.type === 'ankan';
      triplets.push({ kind: meld.kind, concealed });
      if (meld.type !== 'pon') kans.push({ kind: meld.kind, concealed });
      counts.add(meld.kind, meld.type === 'pon' ? 3 : 4);
    }
  }
  const tripletKinds = triplets.map(t => t.kind);
  const ankouCount = triplets.filter(t => t.concealed).length;
  const { suits, hasHonor } = suitInfo(counts);
  const allKinds = counts.kinds();
  const noHonor = !hasHonor;
  const allYao = allKinds.every(isYaochuu);

  const entries: YakuEntry[] = [];
  const yakuman = new YakumanList();
  addSituationYaku(ctx, entries, yakuman);

  const windTriplets = WINDS.filter(k => tripletKinds.includes(k));
  const dragonTriplets = DRAGONS.filter(k => tripletKinds.includes(k));
  if (dragonTriplets.length === 3) yakuman.add('大三元', 1);
  if (windTriplets.length === 4) {
    yakuman.add('大四喜', 2);
  } else if (windTriplets.length === 3 && WINDS.includes(d.pair)) {
    yakuman.add('小四喜', 1);
  }
  if (ankouCount === 4) yakuman.add(wait === 'tanki' ? '四暗刻単騎' : '四暗刻', wait === 'tanki' ? 2 : 1);
  if (kans.length === 4) yakuman.add('四槓子', 1);
  if (allKinds.every(isHonor)) yakuman.add('字一色', 1);
  if (allKinds.every(k => GREEN_KINDS.has(k))) yakuman.add('緑一色', 1);
  if (allRuns.length === 0 && allYao && noHonor) yakuman.add('清老頭', 1);
  let hasChuuren = false;
  if (ctx.melds.length === 0 && noHonor && suits.size === 1) {
    const suit = [...suits][0];
    const c = Array.from({ length: 9 }, (_, i) => counts.get(suit * 9 + i));
    if (c[0] >= 3 && c[8] >= 3 && c.slice(1, 8).every(n => n >= 1)) {
      const held = [...c];
      held[win % 9] -= 1;
      const junsei = suitOf(win) === suit
        && held[0] === 3 && held[8] === 3 && held.slice(1, 8).every(n => n === 1);
      yakuman.add(junsei ? '純正九蓮宝燈' : '九蓮宝燈', junsei ? 2 : 1);
      hasChuuren = true;
    }
  }

  const hasSuuankou = ankouCount === 4;
  const hasTsuuiisou = allKinds.every(isHonor);
  const hasRyuuiisou = allKinds.every(k => GREEN_KINDS.has(k));
  const hasChinroutou = allRuns.length === 0 && allYao && noHonor;

  const pairYakuhai = DRAGONS.includes(d.pair) || d.pair === ctx.seatWind || d.pair === ctx.roundWind;
  const pinfu = menzen && triplets.length === 0 && kans.length === 0 && concealedRuns.length === 4
    && !pairYakuhai && wait === 'ryanmen';
  if (pinfu) entries.push({ name: '平和', han: 1 });
  if (ctx.tsumo && menzen) entries.push({ name: '門前清自摸和', han: 1 });

  if (counts.every(k => !isYaochuu(k))) entries.push({ name: '断么九', han: 1 });

  if (!hasRyuuiisou && !hasChuuren) {
    if (suits.size === 1 && noHonor) entries.push({ name: '清一色', han: menzen ? 6 : 5 });
    else if (suits.size === 1) entries.push({ name: '混一色', han: menzen ? 3 : 2 });
  }

  if (menzen) {
    const runCount = new Map<Kind, number>();
    for (const run of concealedRuns) runCount.set(run, (runCount.get(run) ?? 0) + 1);
    let runPairs = 0;
    for (const n of runCount.values()) runPairs += Math.floor(n / 2);
    if (runPairs >= 2) entries.push({ name: '二盃口', han: 3 });
    else if (runPairs === 1) entries.push({ name: '一盃口', han: 1 });
  }
  for (let n = 0; n <= 6; n++) {
    if (allRuns.includes(n) && allRuns.includes(n + 9) && allRuns.includes(n + 18)) {
      entries.push({ name: '三色同順', han: menzen ? 2 : 1 });
      break;
    }
  }
  for (let suit = 0; suit < 3; suit++) {
    if (allRuns.includes(suit * 9) && allRuns.includes(suit * 9 + 3) && allRuns.includes(suit * 9 + 6)) {
      entries.push({ name: '一気通貫', han: menzen ? 2 : 1 });
      break;
    }
  }

  if (allRuns.length === 0 && !hasSuuankou && !hasTsuuiisou && !hasChinroutou) {
    entries.push({ name: '対々和', han: 2 });
  }
  if (ankouCount >= 3 && !hasSuuankou) entries.push({ name: '三暗刻', han: 2 });
  for (let n = 0; n <= 8; n++) {
    if (tripletKinds.includes(n) && tripletKinds.includes(n + 9) && tripletKinds.includes(n + 18)) {
      entries.push({ name: '三色同刻', han: 2 });
      break;
    }
  }
  if (kans.length === 3) entries.push({ name: '三槓子', han: 2 });

  if (dragonTriplets.length === 3) {
    // 大三元は役牌（三元）を含む
  } else {
    for (const t of triplets) {
      if (DRAGONS.includes(t.kind)) {
        entries.push({ name: `役牌（${dragonName(t.kind)}）`, han: 1 });
      }
    }
    if (dragonTriplets.length === 2 && DRAGONS.includes(d.pair)) {
      entries.push({ name: '小三元', han: 2 });
    }
  }
  if (windTriplets.length === 4) {
    // 大四喜は役牌（風）を含む
  } else {
    for (const { kind } of triplets) {
      const han = Number(kind === ctx.roundWind) + Number(kind === ctx.seatWind);
      if (han > 0) entries.push({ name: `役牌（${windName(kind)}）`, han });
    }
  }

  const runTouchesYao = (kind: Kind) => kind % 9 === 0 || kind % 9 === 6;
  if (allRuns.length > 0 && allRuns.every(runTouchesYao)
    && triplets.every(t => isYaochuu(t.kind)) && isYaochuu(d.pair)) {
    if (noHonor) entries.push({ name: '純全帯么九', han: menzen ? 3 : 2 });
    else entries.push({ name: '混全帯么九', han: menzen ? 2 : 1 });
  } else if (allRuns.length === 0 && allYao && !hasTsuuiisou && !hasChinroutou) {
    entries.push({ name: '混老頭', han: 2 });
  }

  addDoraYaku(ctx, counts, entries);

  const hasYaku = yakuman.entries.length > 0
    || entries.some(e => e.name !== 'ドラ' && e.name !== '裏ドラ' && e.name !== '赤ドラ');
  if (!hasYaku) return null;

  let fu = 20;
  for (const set of d.sets) {
    if (set.type !== 'triplet') continue;
    const open = wait === 'shanpon' && set.kind === win && !ctx.tsumo;
    const yao = isYaochuu(set.kind);
    fu += open ? (yao ? 4 : 2) : (yao ? 8 : 4);
  }
  for (const meld of ctx.melds) {
    const yao = isYaochuu(meld.kind);
    if (meld.type === 'pon') fu += yao ? 4 : 2;
    else if (meld.type === 'minkan' || meld.type === 'kakan') fu += yao ? 16 : 8;
    else if (meld.type === 'ankan') fu += yao ? 32 : 16;
  }
  if (DRAGONS.includes(d.pair)) fu += 2;
  if (d.pair === ctx.roundWind) fu += 2;
  if (d.pair === ctx.seatWind) fu += 2;
  if (wait === 'tanki' || wait === 'kanchan' || wait === 'penchan') fu += 2;
  if (ctx.tsumo && !pinfu) fu += 2;
  if (!ctx.tsumo && menzen) fu += 10;
  // ツモ和了以外の20符は30符に切り上げる（喰い平和形のロン30符）
  if (!ctx.tsumo && fu < 30) fu = 30;
  fu = pinfu && ctx.tsumo ? 20 : Math.ceil(fu / 10) * 10;

  return finalize(ctx, entries, yakuman, fu);
}

function scoreChiitoi(ctx: WinContext, d: ChiitoiForm): ScoreResult {
  const counts = new TileCounts();
  for (const pair of d.pairs) counts.add(pair, 2);
  const kinds = counts.kinds();
  const { suits, hasHonor } = suitInfo(counts);

  const entries: YakuEntry[] = [];
  const yakuman = new YakumanList();
  addSituationYaku(ctx, entries, yakuman);
  entries.push({ name: '七対子', han: 2 });
  if (ctx.tsumo) entries.push({ name: '門前清自摸和', han: 1 });
  if (counts.every(k => !isYaochuu(k))) entries.push({ name: '断么九', han: 1 });
  if (counts.every(isHonor)) yakuman.add('字一色', 1);
  const allGreen = counts.every(k => GREEN_KINDS.has(k));
  if (allGreen) yakuman.add('緑一色', 1);
  if (counts.every(isYaochuu) && !counts.every(isHonor)) {
    entries.push({ name: '混老頭', han: 2 });
  }
  if (!allGreen) {
    if (suits.size === 1 && !hasHonor) entries.push({ name: '清一色', han: 6 });
    else if (suits.size === 1) entries.push({ name: '混一色', han: 3 });
  }
  addDoraYaku(ctx, counts, entries);
  return finalize(ctx, entries, yakuman, 25);
}

function scoreKokushi(ctx: WinContext, d: KokushiForm): ScoreResult {
  // 和了牌が雀頭なら十三面待ち
  const junsei = ctx.winKind === d.pair;
  const yakuman = new YakumanList();
  addSituationYaku(ctx, [], yakuman);
  yakuman.add(junsei ? '国士無双十三面' : '国士無双', junsei ? 2 : 1);
  return finalize(ctx, [], yakuman, 0);
}

function finalize(ctx: WinContext, entries: YakuEntry[], yakuman: YakumanList, fu: number): ScoreResult {
  const yaku = yakuman.multiplier > 0 ? yakuman.entries : entries;
  const han = yaku.reduce((sum, y) => sum + y.han, 0);
  let base: number;
  let yakumanMultiplier = yakuman.multiplier;
  if (yakumanMultiplier > 0) {
    base = 8000 * yakumanMultiplier;
  } else if (han >= 13) {
    // 数え役満は翻数によらず役満1倍（ダブル役満は RULES.md の4種のみ）
    yakumanMultiplier = 1;
    base = 8000 * yakumanMultiplier;
  } else if (han >= 11) {
    base = 6000;
  } else if (han >= 8) {
    base = 4000;
  } else if (han >= 6) {
    base = 3000;
  } else if (han >= 5) {
    base = 2000;
  } else {
    base = Math.min(fu * 2 ** (han + 2), 2000);
  }

  const roundUp100 = (points: number) => Math.ceil(points / 100) * 100;
  let ron = 0;
  let tsumoFromDealer = 0;
  let tsumoFromNonDealer = 0;
  if (ctx.tsumo) {
    if (ctx.dealer) {
      tsumoFromNonDealer = roundUp100(base * 2);
    } else {
      tsumoFromDealer = roundUp100(base * 2);
      tsumoFromNonDealer = roundUp100(base);
    }
  } else {
    ron = roundUp100(base * (ctx.dealer ? 6 : 4));
  }
  return { yaku, han, fu, yakumanMultiplier, basePoints: base, ron, tsumoFromDealer, tsumoFromNonDealer };
}
