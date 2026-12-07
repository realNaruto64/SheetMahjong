import { describe, expect, it } from 'vitest';
import { doraFromIndicator, score } from '../../src/core/scoring/score.ts';
import type { ScoreResult, WinContext } from '../../src/core/scoring/score.ts';
import type { Decomposition, Kind, Meld } from '../../src/core/hand/types.ts';

// Kind: 0-8 man(1-9), 9-17 pin, 18-26 sou, 27-30 東南西北, 31-33 白發中
const context = (over: Partial<WinContext>): WinContext => ({
  decomposition: { form: 'normal', pair: 0, sets: [] },
  melds: [],
  winKind: 0,
  tsumo: false,
  seatWind: 28,
  roundWind: 27,
  dealer: false,
  riichi: false,
  doubleRiichi: false,
  ippatsu: false,
  lastTile: false,
  rinshan: false,
  chankan: false,
  firstTurnWin: false,
  doraKinds: [],
  uraDoraKinds: [],
  redCount: 0,
  ...over,
});

const normal = (pair: Kind, sets: { type: 'run' | 'triplet'; kind: Kind }[]): Decomposition =>
  ({ form: 'normal', pair, sets });

const chiitoi = (pairs: Kind[]): Decomposition => ({ form: 'chiitoi', pairs });

const scored = (ctx: WinContext): ScoreResult => {
  const result = score(ctx);
  if (!result) throw new Error('役があるはずの手');
  return result;
};

const hasYaku = (result: ScoreResult, name: string, han: number) =>
  expect(result.yaku).toEqual(expect.arrayContaining([{ name, han }]));

describe('doraFromIndicator', () => {
  it('数牌は次の数、9の次は1', () => {
    expect(doraFromIndicator(0)).toBe(1);
    expect(doraFromIndicator(4)).toBe(5);
    expect(doraFromIndicator(8)).toBe(0);
    expect(doraFromIndicator(26)).toBe(18);
  });

  it('風は東南西北循環、三元は白發中循環', () => {
    expect(doraFromIndicator(27)).toBe(28);
    expect(doraFromIndicator(30)).toBe(27);
    expect(doraFromIndicator(31)).toBe(32);
    expect(doraFromIndicator(33)).toBe(31);
  });
});

describe('符と支払', () => {
  // 234m 567m 567p 111m + 5s5s、4mでロン。立直のみの40符1翻。
  const riichiHand = (over: Partial<WinContext>): WinContext => context({
    decomposition: normal(22, [
      { type: 'run', kind: 1 },
      { type: 'run', kind: 4 },
      { type: 'run', kind: 13 },
      { type: 'triplet', kind: 0 },
    ]),
    winKind: 3,
    riichi: true,
    ...over,
  });

  it('面前ロンは20+暗刻8+面前加符10=40符、子1300・親2000', () => {
    const child = scored(riichiHand({}));
    expect(child.yaku).toEqual([{ name: '立直', han: 1 }]);
    expect(child).toMatchObject({ han: 1, fu: 40, basePoints: 320, ron: 1300, tsumoFromDealer: 0, tsumoFromNonDealer: 0 });
    const dealer = scored(riichiHand({ dealer: true }));
    expect(dealer).toMatchObject({ han: 1, fu: 40, ron: 2000 });
  });

  it('子ツモは30符2翻で親1000・子500、親ツモは全員1000', () => {
    const child = scored(riichiHand({ tsumo: true }));
    hasYaku(child, '門前清自摸和', 1);
    expect(child).toMatchObject({ han: 2, fu: 30, basePoints: 480, ron: 0, tsumoFromDealer: 1000, tsumoFromNonDealer: 500 });
    const dealer = scored(riichiHand({ tsumo: true, dealer: true }));
    expect(dealer).toMatchObject({ tsumoFromDealer: 0, tsumoFromNonDealer: 1000 });
  });

  it('ダブル立直は立直1翻を置き換えて2翻', () => {
    const result = scored(riichiHand({ doubleRiichi: true }));
    expect(result.yaku).toEqual([{ name: 'ダブル立直', han: 2 }]);
    expect(result).toMatchObject({ han: 2, fu: 40, ron: 2600 });
  });

  it('平和ツモは20符固定で門前清自摸和が付く', () => {
    const result = scored(context({
      decomposition: normal(20, [
        { type: 'run', kind: 4 },
        { type: 'run', kind: 9 },
        { type: 'run', kind: 13 },
        { type: 'run', kind: 15 },
      ]),
      winKind: 6,
      tsumo: true,
      riichi: true,
    }));
    hasYaku(result, '平和', 1);
    hasYaku(result, '門前清自摸和', 1);
    expect(result).toMatchObject({ han: 3, fu: 20, basePoints: 640, tsumoFromDealer: 1300, tsumoFromNonDealer: 700 });
  });

  it('七対子は25符固定', () => {
    const only = scored(context({ decomposition: chiitoi([0, 4, 8, 13, 17, 22, 27]), winKind: 0 }));
    expect(only.yaku).toEqual([{ name: '七対子', han: 2 }]);
    expect(only).toMatchObject({ han: 2, fu: 25, basePoints: 400, ron: 1600 });
    const tsumo = scored(context({ decomposition: chiitoi([0, 4, 8, 13, 17, 22, 27]), winKind: 0, tsumo: true }));
    expect(tsumo).toMatchObject({ han: 3, fu: 25, tsumoFromDealer: 1600, tsumoFromNonDealer: 800 });

    const withRiichiTanyao = scored(context({
      decomposition: chiitoi([1, 3, 7, 13, 16, 19, 22]),
      winKind: 1,
      riichi: true,
    }));
    hasYaku(withRiichiTanyao, '断么九', 1);
    expect(withRiichiTanyao).toMatchObject({ han: 4, fu: 25, ron: 6400 });
  });

  it('喰い平和形のロンは30符に切り上げる', () => {
    const result = scored(context({
      decomposition: normal(16, [
        { type: 'run', kind: 9 },
        { type: 'run', kind: 18 },
        { type: 'run', kind: 3 },
      ]),
      melds: [{ type: 'chi', kind: 0 }],
      winKind: 5,
    }));
    expect(result.yaku).toEqual([{ name: '三色同順', han: 1 }]);
    expect(result).toMatchObject({ han: 1, fu: 30, basePoints: 240, ron: 1000 });
  });

  it('暗槓からの嶺上開花は60符で門前清自摸和が付く', () => {
    const result = scored(context({
      decomposition: normal(4, [
        { type: 'run', kind: 3 },
        { type: 'run', kind: 13 },
        { type: 'run', kind: 22 },
      ]),
      melds: [{ type: 'ankan', kind: 0 }],
      winKind: 4,
      tsumo: true,
      rinshan: true,
    }));
    hasYaku(result, '嶺上開花', 1);
    hasYaku(result, '門前清自摸和', 1);
    expect(result).toMatchObject({ han: 2, fu: 60, basePoints: 960, tsumoFromDealer: 2000, tsumoFromNonDealer: 1000 });
  });

  it('槍槓・河底撈魚は各1翻', () => {
    const chankan = scored(riichiHand({ chankan: true }));
    hasYaku(chankan, '槍槓', 1);
    expect(chankan).toMatchObject({ han: 2, fu: 40, ron: 2600 });
    const houtei = scored(riichiHand({ lastTile: true }));
    hasYaku(houtei, '河底撈魚', 1);
    expect(houtei).toMatchObject({ han: 2, fu: 40, ron: 2600 });
  });

  it('槓の符: 明槓16・暗槓16（中張牌）・加槓16で80符', () => {
    const result = scored(context({
      decomposition: normal(22, [{ type: 'triplet', kind: 33 }]),
      melds: [
        { type: 'minkan', kind: 0 },
        { type: 'ankan', kind: 13 },
        { type: 'kakan', kind: 18 },
      ],
      winKind: 33,
    }));
    hasYaku(result, '三槓子', 2);
    hasYaku(result, '対々和', 2);
    hasYaku(result, '役牌（中）', 1);
    expect(result).toMatchObject({ han: 5, fu: 80, basePoints: 2000, ron: 8000 });
  });
});

describe('高点法と待ちの解釈', () => {
  it('両面と辺張の両方が成立するツモは、20符2翻の平和ツモを採る', () => {
    // 567m 789m 123p 456p + 3s3s、7mツモ。56mの両面と89mの辺張で解釈が分かれる。
    const result = scored(context({
      decomposition: normal(20, [
        { type: 'run', kind: 4 },
        { type: 'run', kind: 6 },
        { type: 'run', kind: 9 },
        { type: 'run', kind: 12 },
      ]),
      winKind: 6,
      tsumo: true,
    }));
    hasYaku(result, '平和', 1);
    hasYaku(result, '門前清自摸和', 1);
    expect(result).toMatchObject({ han: 2, fu: 20, tsumoFromDealer: 700, tsumoFromNonDealer: 400 });
  });

  it('単騎と両面が成立するロンは平和付きの両面を採る', () => {
    // 345m 456m 123p 123s + 5m5m、5mロン。単騎（1翻40符）より平和（2翻30符）が高い。
    const result = scored(context({
      decomposition: normal(4, [
        { type: 'run', kind: 2 },
        { type: 'run', kind: 3 },
        { type: 'run', kind: 9 },
        { type: 'run', kind: 18 },
      ]),
      winKind: 4,
      riichi: true,
    }));
    hasYaku(result, '平和', 1);
    expect(result).toMatchObject({ han: 2, fu: 30, ron: 2000 });
  });

  it('ロンで完成した刻子は明刻扱い。同じ形のツモは4暗刻となる', () => {
    // 111m 222m 中中中 999p + 3s3s、中での和了。
    const shape = (over: Partial<WinContext>): WinContext => context({
      decomposition: normal(20, [
        { type: 'triplet', kind: 0 },
        { type: 'triplet', kind: 1 },
        { type: 'triplet', kind: 33 },
        { type: 'triplet', kind: 17 },
      ]),
      winKind: 33,
      ...over,
    });
    const ron = scored(shape({}));
    hasYaku(ron, '対々和', 2);
    hasYaku(ron, '三暗刻', 2);
    hasYaku(ron, '役牌（中）', 1);
    expect(ron).toMatchObject({ han: 5, fu: 60, basePoints: 2000, ron: 8000 });
    const tsumo = scored(shape({ tsumo: true }));
    expect(tsumo.yaku).toEqual([{ name: '四暗刻', han: 13 }]);
    expect(tsumo).toMatchObject({ yakumanMultiplier: 1, basePoints: 8000, tsumoFromDealer: 16000, tsumoFromNonDealer: 8000 });
  });
});

describe('標準役', () => {
  it('断么九（喰いタン）: 鳴きでも成立し門前自摸は付かない', () => {
    const result = scored(context({
      decomposition: normal(19, [{ type: 'triplet', kind: 15 }]),
      melds: [
        { type: 'chi', kind: 1 },
        { type: 'chi', kind: 11 },
        { type: 'chi', kind: 21 },
      ],
      winKind: 15,
      tsumo: true,
    }));
    expect(result.yaku).toEqual([{ name: '断么九', han: 1 }]);
    expect(result).toMatchObject({ han: 1, fu: 30, basePoints: 240, tsumoFromDealer: 500, tsumoFromNonDealer: 300 });
  });

  it('三色同順は食い下がり: 門前2翻・鳴き1翻', () => {
    const menzen = scored(context({
      decomposition: normal(16, [
        { type: 'run', kind: 0 },
        { type: 'run', kind: 9 },
        { type: 'run', kind: 18 },
        { type: 'run', kind: 3 },
      ]),
      winKind: 5,
    }));
    expect(menzen.yaku).toEqual([{ name: '平和', han: 1 }, { name: '三色同順', han: 2 }]);
    expect(menzen).toMatchObject({ han: 3, fu: 30, basePoints: 960, ron: 3900 });

    const opened = scored(context({
      decomposition: normal(16, [
        { type: 'run', kind: 9 },
        { type: 'run', kind: 18 },
        { type: 'run', kind: 3 },
      ]),
      melds: [{ type: 'chi', kind: 0 }],
      winKind: 5,
    }));
    expect(opened.yaku).toEqual([{ name: '三色同順', han: 1 }]);
    expect(opened).toMatchObject({ han: 1, fu: 30, ron: 1000 });
  });

  it('一気通貫: 嵌張待ちを含む3翻40符は5200', () => {
    const result = scored(context({
      decomposition: normal(25, [
        { type: 'run', kind: 0 },
        { type: 'run', kind: 3 },
        { type: 'run', kind: 6 },
        { type: 'run', kind: 10 },
      ]),
      winKind: 11,
      riichi: true,
    }));
    hasYaku(result, '一気通貫', 2);
    expect(result).toMatchObject({ han: 3, fu: 40, basePoints: 1280, ron: 5200 });
  });

  it('一盃口と二盃口', () => {
    const iipeiko = scored(context({
      decomposition: normal(4, [
        { type: 'run', kind: 0 },
        { type: 'run', kind: 0 },
        { type: 'run', kind: 13 },
        { type: 'run', kind: 21 },
      ]),
      winKind: 1,
      riichi: true,
    }));
    hasYaku(iipeiko, '一盃口', 1);
    expect(iipeiko).toMatchObject({ han: 2, fu: 40, ron: 2600 });

    const ryanpeiko = scored(context({
      decomposition: normal(22, [
        { type: 'run', kind: 1 },
        { type: 'run', kind: 1 },
        { type: 'run', kind: 13 },
        { type: 'run', kind: 13 },
      ]),
      winKind: 14,
      riichi: true,
    }));
    hasYaku(ryanpeiko, '二盃口', 3);
    hasYaku(ryanpeiko, '断么九', 1);
    expect(ryanpeiko).toMatchObject({ han: 5, fu: 40, basePoints: 2000, ron: 8000 });
  });

  it('小三元は役牌2翻と重複する', () => {
    const result = scored(context({
      decomposition: normal(33, [
        { type: 'triplet', kind: 31 },
        { type: 'triplet', kind: 32 },
        { type: 'run', kind: 1 },
      ]),
      winKind: 3,
    }));
    hasYaku(result, '小三元', 2);
    hasYaku(result, '役牌（白）', 1);
    hasYaku(result, '役牌（發）', 1);
    hasYaku(result, '混一色', 3);
    expect(result).toMatchObject({ han: 7, fu: 50, basePoints: 3000, ron: 12000 });
  });

  it('三色同刻・対々和・三暗刻の複合', () => {
    const result = scored(context({
      decomposition: normal(22, [
        { type: 'triplet', kind: 0 },
        { type: 'triplet', kind: 9 },
        { type: 'triplet', kind: 18 },
        { type: 'triplet', kind: 33 },
      ]),
      winKind: 33,
    }));
    hasYaku(result, '三色同刻', 2);
    hasYaku(result, '三暗刻', 2);
    expect(result).toMatchObject({ han: 7, fu: 60, basePoints: 3000, ron: 12000 });
  });

  it('混老頭は対々和・三暗刻・役牌と複合する（鳴き）', () => {
    const result = scored(context({
      decomposition: normal(26, [
        { type: 'triplet', kind: 0 },
        { type: 'triplet', kind: 8 },
        { type: 'triplet', kind: 27 },
      ]),
      melds: [{ type: 'pon', kind: 33 }],
      winKind: 26,
    }));
    hasYaku(result, '混老頭', 2);
    hasYaku(result, '三暗刻', 2);
    hasYaku(result, '役牌（東）', 1);
    hasYaku(result, '役牌（中）', 1);
    expect(result).toMatchObject({ han: 8, fu: 50, basePoints: 4000, ron: 16000 });
  });

  it('ポンはドラ3枚、自風と場風を兼ねる刻子は2翻', () => {
    const result = scored(context({
      decomposition: normal(22, [{ type: 'run', kind: 0 }, { type: 'run', kind: 3 }, { type: 'run', kind: 9 }]),
      melds: [{ type: 'pon', kind: 27 }],
      winKind: 22,
      seatWind: 27,
      doraKinds: [27],
    }));
    expect(result.yaku).toEqual([{ name: '役牌（東）', han: 2 }, { name: 'ドラ', han: 3 }]);
  });

  it('混全帯么九と純全帯么九', () => {
    const chantai = scored(context({
      decomposition: normal(27, [
        { type: 'run', kind: 0 },
        { type: 'run', kind: 6 },
        { type: 'run', kind: 9 },
        { type: 'triplet', kind: 31 },
      ]),
      winKind: 27,
    }));
    hasYaku(chantai, '混全帯么九', 2);
    hasYaku(chantai, '役牌（白）', 1);
    expect(chantai).toMatchObject({ han: 3, fu: 50, ron: 6400 });

    const junchan = scored(context({
      decomposition: normal(26, [
        { type: 'run', kind: 0 },
        { type: 'run', kind: 6 },
        { type: 'run', kind: 9 },
        { type: 'run', kind: 15 },
      ]),
      winKind: 26,
    }));
    expect(junchan.yaku).toEqual([{ name: '純全帯么九', han: 3 }]);
    expect(junchan).toMatchObject({ han: 3, fu: 40, basePoints: 1280, ron: 5200 });
  });

  it('ドラ・裏ドラ・赤ドラは全て加算され、裏ドラは立直時のみ', () => {
    const base = {
      decomposition: normal(22, [
        { type: 'run', kind: 1 },
        { type: 'run', kind: 4 },
        { type: 'run', kind: 13 },
        { type: 'triplet', kind: 0 },
      ]),
      winKind: 3,
      riichi: true,
      doraKinds: [0] as Kind[],
      uraDoraKinds: [4] as Kind[],
      redCount: 1,
    };
    const result = scored(context(base));
    hasYaku(result, 'ドラ', 3);
    hasYaku(result, '裏ドラ', 1);
    hasYaku(result, '赤ドラ', 1);
    expect(result).toMatchObject({ han: 6, fu: 40, basePoints: 3000, ron: 12000 });
  });
});

describe('満貫以上', () => {
  // 123m 234m 456m 555m + 中中、5mツモ。混一色+立直+一発+門前自摸で跳満。
  const honitsuTsumo = (doraKinds: Kind[]): WinContext => context({
    decomposition: normal(33, [
      { type: 'run', kind: 0 },
      { type: 'run', kind: 1 },
      { type: 'run', kind: 3 },
      { type: 'triplet', kind: 4 },
    ]),
    winKind: 4,
    tsumo: true,
    riichi: true,
    ippatsu: true,
    doraKinds,
  });

  it('跳満: 6翻は基本点3000、子ツモで6000/3000', () => {
    const result = scored(honitsuTsumo([]));
    hasYaku(result, '混一色', 3);
    hasYaku(result, '一発', 1);
    expect(result).toMatchObject({ han: 6, fu: 30, basePoints: 3000, tsumoFromDealer: 6000, tsumoFromNonDealer: 3000 });
  });

  // 123m 234m 345m 中中中 + 77m、中ロン。混一色（鳴き2）+役牌+ドラ5で8翻。
  const openedHonitsu = (doraKinds: Kind[]): WinContext => context({
    decomposition: normal(6, [
      { type: 'triplet', kind: 33 },
      { type: 'run', kind: 2 },
    ]),
    melds: [{ type: 'chi', kind: 0 }, { type: 'chi', kind: 1 }],
    winKind: 33,
    doraKinds,
  });

  it('倍満: 8翻は16000、混一色の食い下がり2翻も確認', () => {
    const result = scored(openedHonitsu([33, 6]));
    hasYaku(result, '混一色', 2);
    hasYaku(result, '役牌（中）', 1);
    hasYaku(result, 'ドラ', 5);
    expect(result).toMatchObject({ han: 8, fu: 30, basePoints: 4000, ron: 16000 });
  });

  it('三倍満: 11翻は24000', () => {
    const result = scored(openedHonitsu([33, 33, 6]));
    expect(result).toMatchObject({ han: 11, basePoints: 6000, ron: 24000 });
  });

  it('数え役満: 13翻以上は役満扱い（ドラ11翻で14翻）', () => {
    const result = scored(openedHonitsu([33, 33, 33, 6]));
    expect(result).toMatchObject({ han: 14, yakumanMultiplier: 1, basePoints: 8000, ron: 32000 });
  });
});

describe('役満', () => {
  it('四暗刻単騎はダブル役満（親ロン96000）', () => {
    const result = scored(context({
      decomposition: normal(33, [
        { type: 'triplet', kind: 0 },
        { type: 'triplet', kind: 9 },
        { type: 'triplet', kind: 18 },
        { type: 'triplet', kind: 27 },
      ]),
      winKind: 33,
      dealer: true,
    }));
    expect(result.yaku).toEqual([{ name: '四暗刻単騎', han: 26 }]);
    expect(result).toMatchObject({ yakumanMultiplier: 2, basePoints: 16000, ron: 96000 });
  });

  it('シャンポン待ちの四暗刻は1倍', () => {
    const result = scored(context({
      decomposition: normal(33, [
        { type: 'triplet', kind: 0 },
        { type: 'triplet', kind: 9 },
        { type: 'triplet', kind: 18 },
        { type: 'triplet', kind: 27 },
      ]),
      winKind: 27,
      tsumo: true,
    }));
    hasYaku(result, '四暗刻', 13);
    expect(result).toMatchObject({ yakumanMultiplier: 1, basePoints: 8000, tsumoFromDealer: 16000, tsumoFromNonDealer: 8000 });
  });

  it('大三元は役満1倍で通常役を集計しない', () => {
    const result = scored(context({
      decomposition: normal(3, [
        { type: 'triplet', kind: 31 },
        { type: 'triplet', kind: 32 },
        { type: 'triplet', kind: 33 },
        { type: 'run', kind: 0 },
      ]),
      winKind: 2,
    }));
    expect(result.yaku).toEqual([{ name: '大三元', han: 13 }]);
    expect(result).toMatchObject({ yakumanMultiplier: 1, basePoints: 8000, ron: 32000 });
  });

  it('大四喜はダブル役満で字一色と複合（トリプル役満）', () => {
    const result = scored(context({
      decomposition: normal(31, [
        { type: 'triplet', kind: 27 },
        { type: 'triplet', kind: 28 },
        { type: 'triplet', kind: 29 },
        { type: 'triplet', kind: 30 },
      ]),
      winKind: 27,
    }));
    hasYaku(result, '大四喜', 26);
    hasYaku(result, '字一色', 13);
    expect(result.han).toBe(39);
    expect(result).toMatchObject({ yakumanMultiplier: 3, basePoints: 24000, ron: 96000 });
  });

  it('小四喜は役満1倍で通常役を集計しない', () => {
    const result = scored(context({
      decomposition: normal(30, [
        { type: 'triplet', kind: 27 },
        { type: 'triplet', kind: 28 },
        { type: 'triplet', kind: 29 },
        { type: 'run', kind: 0 },
      ]),
      winKind: 1,
    }));
    expect(result.yaku).toEqual([{ name: '小四喜', han: 13 }]);
    expect(result).toMatchObject({ yakumanMultiplier: 1, basePoints: 8000, ron: 32000 });
  });

  it('清老頭・緑一色', () => {
    const chinroutou = scored(context({
      decomposition: normal(17, [
        { type: 'triplet', kind: 8 },
        { type: 'triplet', kind: 18 },
        { type: 'triplet', kind: 26 },
      ]),
      melds: [{ type: 'pon', kind: 0 }],
      winKind: 17,
    }));
    hasYaku(chinroutou, '清老頭', 13);
    expect(chinroutou).toMatchObject({ yakumanMultiplier: 1, ron: 32000 });

    const ryuuiisou = scored(context({
      decomposition: normal(20, [
        { type: 'run', kind: 19 },
        { type: 'run', kind: 19 },
        { type: 'triplet', kind: 23 },
        { type: 'triplet', kind: 25 },
      ]),
      winKind: 23,
    }));
    expect(ryuuiisou.yaku).toEqual([{ name: '緑一色', han: 13 }]);
    expect(ryuuiisou).toMatchObject({ yakumanMultiplier: 1, ron: 32000 });
  });

  it('純正九蓮宝燈はダブル役満', () => {
    // 111m 234m 678m 999m + 5m5m、5m単騎。和了牌を除くと1112345678999m。
    const result = scored(context({
      decomposition: normal(4, [
        { type: 'triplet', kind: 0 },
        { type: 'run', kind: 1 },
        { type: 'run', kind: 5 },
        { type: 'triplet', kind: 8 },
      ]),
      winKind: 4,
    }));
    expect(result.yaku).toEqual([{ name: '純正九蓮宝燈', han: 26 }]);
    expect(result).toMatchObject({ yakumanMultiplier: 2, basePoints: 16000, ron: 64000 });
  });

  it('国士無双と国士無双十三面', () => {
    const plain = scored(context({ decomposition: { form: 'kokushi', pair: 8 }, winKind: 0 }));
    expect(plain.yaku).toEqual([{ name: '国士無双', han: 13 }]);
    expect(plain).toMatchObject({ yakumanMultiplier: 1, basePoints: 8000, ron: 32000 });

    const junsei = scored(context({ decomposition: { form: 'kokushi', pair: 0 }, winKind: 0 }));
    expect(junsei.yaku).toEqual([{ name: '国士無双十三面', han: 26 }]);
    expect(junsei).toMatchObject({ yakumanMultiplier: 2, basePoints: 16000, ron: 64000 });
  });

  it('天和・地和', () => {
    const tenhou = scored(context({
      decomposition: normal(22, [
        { type: 'run', kind: 0 },
        { type: 'run', kind: 3 },
        { type: 'run', kind: 9 },
        { type: 'run', kind: 12 },
      ]),
      winKind: 4,
      tsumo: true,
      firstTurnWin: true,
      dealer: true,
    }));
    expect(tenhou.yaku).toEqual([{ name: '天和', han: 13 }]);
    expect(tenhou).toMatchObject({ yakumanMultiplier: 1, tsumoFromDealer: 0, tsumoFromNonDealer: 16000 });

    const chiihou = scored(context({
      decomposition: normal(22, [
        { type: 'run', kind: 0 },
        { type: 'run', kind: 3 },
        { type: 'run', kind: 9 },
        { type: 'run', kind: 12 },
      ]),
      winKind: 4,
      tsumo: true,
      firstTurnWin: true,
    }));
    expect(chiihou.yaku).toEqual([{ name: '地和', han: 13 }]);
    expect(chiihou).toMatchObject({ tsumoFromDealer: 16000, tsumoFromNonDealer: 8000 });
  });
});

describe('役なし', () => {
  it('鳴き手上がりで役がなく、ドラだけでは和了にならない', () => {
    const noYaku = context({
      decomposition: normal(22, [{ type: 'triplet', kind: 17 }]),
      melds: [
        { type: 'chi', kind: 0 },
        { type: 'chi', kind: 15 },
        { type: 'pon', kind: 18 },
      ],
      winKind: 17,
    });
    expect(score(noYaku)).toBeNull();
    expect(score(context({ ...noYaku, doraKinds: [18, 18, 4, 4] }))).toBeNull();
  });

  it('リーチなし門前の形も役がなければnull', () => {
    const r = score(context({
      decomposition: normal(22, [
        { type: 'run', kind: 1 },
        { type: 'run', kind: 4 },
        { type: 'run', kind: 13 },
        { type: 'triplet', kind: 0 },
      ]),
      winKind: 3,
    }));
    expect(r).toBeNull();
  });
});
