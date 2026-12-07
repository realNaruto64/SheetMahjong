import type { RedFives, Tile } from '../core/tiles/tiles.ts';
import type { PlayerView } from './player-view.ts';
import { tileText } from './action-labels.ts';

export const BOARD_END = 22;
export const BOARD_COLS = 17;
export const RESULTS_ROW = 24;
export const OPS_ROW = 4;
export const CHOICE_COL = 18;
export const CONFIRM_ROW = 6;
export const RECEIPT_COL = 22;

const SEATS = [
  { label: '自分', info: [20, 7], river: [14, 7], melds: [15, 2] },
  { label: '下家', info: [7, 13], river: [8, 12], melds: [15, 14] },
  { label: '対面', info: [1, 7], river: [2, 7], melds: [2, 14] },
  { label: '上家', info: [7, 2], river: [8, 2], melds: [2, 2] },
] as const;
const WINDS = '東南西北';
const OUTCOMES = { WIN: '和了', EXHAUSTIVE: '流局', ABORT: '途中流局' } as const;
export const FELT = '#17483e';

export function tableValues(view: PlayerView | null, redFives: RedFives) {
  const values = Array.from({ length: BOARD_END }, () => Array<string>(BOARD_COLS).fill(''));
  const backgrounds = values.map(row => row.map(() => FELT));
  const fonts = values.map(row => row.map(() => '#ffffff'));
  const put = (row: number, col: number, value: string) => { values[row - 1][col - 1] = value; };
  const tileAt = (row: number, col: number, tile: Tile, highlight = false) => {
    const label = tileText(tile, redFives);
    put(row, col, label);
    backgrounds[row - 1][col - 1] = highlight ? '#ffdc83' : '#f7f3e5';
    fonts[row - 1][col - 1] = label.startsWith('赤') ? '#9f2828' : '#172820';
  };
  const table = { values, backgrounds, fonts, status: '対局なし', result: '' };
  if (!view || view.phase === 'LOBBY') {
    if (view) {
      const humans = view.participants.filter(player => player.kind === 'human');
      const progress = `準備 ${humans.filter(player => player.ready).length}/${humans.length}`;
      table.status = view.actions.length ? `${progress}　準備完了を選んでください` : `${progress}　他家の準備待ち`;
    }
    return table;
  }

  put(9, 8, `${WINDS[view.roundWind - 27]}${view.handNumber}局`);
  put(9, 10, '本場');
  put(9, 11, String(view.honba));
  put(10, 8, '供託');
  put(10, 9, String(view.deposits));
  put(10, 10, '残り');
  put(10, 11, String(view.liveCount));
  put(11, 8, 'ドラ');
  view.doraIndicators.forEach((tile, index) => tileAt(11 + Math.floor(index / 3), 9 + index % 3, tile));
  view.seats.forEach((seat, offset) => {
    const position = SEATS[offset];
    [position.label, offset === 0 ? '' : seat.name, `${WINDS[seat.wind]}${seat.dealer ? '親' : ''}`,
      String(seat.points), seat.riichi ? '立直' : `${seat.handCount}枚`]
      .forEach((label, index) => {
        const [row, col] = position.info;
        put(row, col + index, label);
        backgrounds[row - 1][col + index - 1] = seat.active ? '#846323' : '#11362f';
      });
    // 通常のツモは最大70回、副露で順番が飛ぶのは最大16回なので、各席に36マスを確保する。
    seat.river.forEach(({ tile, riichi }, index) =>
      tileAt(position.river[0] + Math.floor(index / 6), position.river[1] + index % 6, tile, riichi));
    if (seat.melds.length) put(position.melds[0] - 1, position.melds[1], '副露');
    seat.melds.forEach((meld, index) => meld.tiles.forEach((tile, column) =>
      tileAt(position.melds[0] + index, position.melds[1] + column, tile)));
  });

  put(22, 1, '手牌');
  [...view.hand].sort((a, b) => a - b).forEach((tile, index) => tileAt(22, 3 + index, tile));
  if (view.drawn !== null) tileAt(22, 17, view.drawn, true);

  // 局記録の絶対席を、自分を起点にした画面上の席へ読み替える。
  const self = (view.seats[0].wind + view.rotation) % 4;
  const nameOf = (seat: number) => view.seats[(seat - self + 4) % 4].name;
  if (view.phase === 'WAITING_REACTIONS') {
    table.status = `${nameOf(view.target.from)}${view.target.kan ? 'の加槓' : 'の打牌'}　${tileText(view.target.tile, redFives)}`;
    return table;
  }
  if (view.phase === 'WAITING_DISCARD') {
    const active = view.seats.find(seat => seat.active);
    table.status = view.seats[0].active ? 'あなたの手番' : active ? `${active.name}の手番` : '手番待ち';
    return table;
  }

  const { record } = view;
  table.status = view.phase === 'MATCH_RESULT' ? '対局終了' : OUTCOMES[record.outcome];
  const lines: string[] = [OUTCOMES[record.outcome]];
  for (const win of record.wins) {
    const method = win.tsumo || win.fromSeat === null ? 'ツモ' : `ロン（${nameOf(win.fromSeat)}から）`;
    const yaku = win.yaku.map(({ name, han }) => `${name}${han}翻`).join('、');
    lines.push(`${nameOf(win.seat)}　${method}　${win.han}翻${win.fu}符　${win.points}点`, yaku);
  }
  lines.push('点数移動　' + record.deltas.map((delta, seat) =>
    `${nameOf(seat)} ${delta > 0 ? '+' : ''}${delta}`).join('　'));
  if (view.phase === 'MATCH_RESULT') {
    lines.push('最終結果', ...[0, 1, 2, 3].sort((a, b) => view.final.ranks[a] - view.final.ranks[b]).map(seat =>
      `${view.final.ranks[seat] + 1}位　${nameOf(seat)}　${view.final.scores[seat]}`));
  }
  table.result = lines.join('\n');
  return table;
}
