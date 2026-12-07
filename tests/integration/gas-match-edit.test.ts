import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { newMatch, onMatchEdit, resync, setup } from '../../src/gas/match.ts';
import { actionOptions, tileText } from '../../src/application/action-labels.ts';
import { playerView } from '../../src/application/player-view.ts';
import { applyAction } from '../../src/core/game/game.ts';
import type { Game } from '../../src/core/game/game.ts';

/** セル値と式だけを持つ、メモリ上のスプレッドシート。 */
function book(id: string) {
  const sheets = new Map<string, ReturnType<typeof sheet>>();
  let nextSheetId = 0;
  function sheet(name: string) {
    const sheetId = ++nextSheetId;
    const cells = new Map<string, unknown>();
    const formulas = new Map<string, string>();
    const merges = new Set<string>();
    let maxRows = 1000;
    const key = (r: number, c: number) => `${r},${c}`;
    const self = {
      cells, formulas, merges, failWrites: false,
      hideSheet: vi.fn(),
      hideColumns: vi.fn(),
      showColumns: vi.fn(),
      setHiddenGridlines: vi.fn(),
      setFrozenRows: vi.fn(),
      setColumnWidths: vi.fn(),
      setRowHeight: vi.fn(),
      setRowHeights: vi.fn(),
      setRowHeightsForced: vi.fn(),
      getName: () => name,
      getSheetId: () => sheetId,
      getMaxRows: () => maxRows,
      insertRowsAfter: (_: number, count: number) => { maxRows += count; },
      getLastRow: () => Math.max(0, ...[...cells].filter(([, v]) => v !== '').map(([k]) => Number(k.split(',')[0]))),
      getRange(a: number | string, column = 1, rows = 1, columns = 1) {
        let row = a as number;
        if (typeof a === 'string') {
          const [start, end] = a.split(':');
          const parse = (ref: string) => [Number(ref.slice(1)), ref.charCodeAt(0) - 64];
          [row, column] = parse(start);
          if (end) {
            const [r2, c2] = parse(end);
            rows = r2 - row + 1;
            columns = c2 - column + 1;
          }
        }
        const each = <T>(f: (r: number, c: number) => T) =>
          Array.from({ length: rows }, (_, i) => Array.from({ length: columns }, (_, j) => f(row + i, column + j)));
        const range = {
          getSheet: () => self,
          getRow: () => row, getColumn: () => column,
          getNumRows: () => rows, getNumColumns: () => columns,
          getValues: () => each((r, c) => cells.get(key(r, c)) ?? ''),
          getValue: () => cells.get(key(row, column)) ?? '',
          getFormulas: () => each((r, c) => formulas.get(key(r, c)) ?? ''),
          getFormula: () => formulas.get(key(row, column)) ?? '',
          isPartOfMerge: () => merges.has(key(row, column)),
          merge: () => { each((r, c) => merges.add(key(r, c))); return range; },
          breakApart: () => { each((r, c) => merges.delete(key(r, c))); return range; },
          setValues(values: unknown[][]) {
            if (self.failWrites) throw new Error('write failed');
            values.forEach((line, i) => line.forEach((v, j) => {
              cells.set(key(row + i, column + j), v);
              formulas.delete(key(row + i, column + j));
            }));
            return range;
          },
          setValue: (v: unknown) => range.setValues([[v]]),
          clearContent: () => range.setValues(each(() => '')),
          clearDataValidations: () => range,
          clearFormat: () => range,
          setBackground: () => range,
          setBackgrounds: () => range,
          setFontColor: () => range,
          setFontColors: () => range,
          setFontSize: () => range,
          setFontWeight: () => range,
          setHorizontalAlignment: () => range,
          setVerticalAlignment: () => range,
          setWrap: () => range,
          setBorder: () => range,
          setDataValidation: () => range,
        };
        return range;
      },
    };
    sheets.set(name, self);
    return self;
  }
  return { getId: () => id, sheet, sheets, insertSheet: sheet, getSheetByName: (name: string) => sheets.get(name) ?? null };
}

let admin: ReturnType<typeof book>;
let player: ReturnType<typeof book>;
let books: Map<string, ReturnType<typeof book>>;
let properties: Map<string, string>;
let triggers: string[];

beforeEach(() => {
  admin = book('admin');
  player = book('player');
  for (const name of ['管理', '正本', '操作記録']) admin.sheet(name);
  admin.sheets.get('管理')!.getRange('B2').setValue('東風戦');
  admin.sheets.get('操作記録')!.getRange('A1').setValue('時刻');
  player.sheet('卓');
  books = new Map([['admin', admin], ['player', player]]);
  properties = new Map([['SHEETMAHJONG_PLAYER_FILE', 'player'], ['SHEETMAHJONG_ADMIN_FILE', 'admin']]);
  triggers = ['player'];
  let uuid = 0;
  vi.stubGlobal('PropertiesService', { getScriptProperties: () => ({
    getProperty: (k: string) => properties.get(k) ?? null,
    setProperties: (values: Record<string, string>) => Object.entries(values).forEach(([k, v]) => properties.set(k, v)),
  }) });
  vi.stubGlobal('LockService', { getScriptLock: () => ({ waitLock: vi.fn(), releaseLock: vi.fn() }) });
  vi.stubGlobal('Utilities', {
    getUuid: () => `match-${++uuid}`,
    computeHmacSha256Signature: (value: string, key: string) => [...createHmac('sha256', key).update(value).digest()],
  });
  vi.stubGlobal('ScriptApp', {
    getProjectTriggers: () => triggers.map(id => ({
      getHandlerFunction: () => 'sheetMahjongOnEdit', getTriggerSourceId: () => id,
    })),
    newTrigger: () => ({ forSpreadsheet: (spreadsheet: ReturnType<typeof book>) => ({
      onEdit: () => ({ create: () => triggers.push(spreadsheet.getId()) }),
    }) }),
  });
  const builder = { requireValueInList: () => builder, requireCheckbox: () => builder, setAllowInvalid: () => builder, build: () => ({}) };
  vi.stubGlobal('SpreadsheetApp', {
    openById: (id: string) => {
      const spreadsheet = books.get(id);
      if (!spreadsheet) throw new Error('unknown spreadsheet');
      return spreadsheet;
    },
    getActiveSpreadsheet: () => admin,
    newDataValidation: () => builder,
    BorderStyle: { SOLID: 'SOLID' },
    flush: vi.fn(),
  });
});
afterEach(() => vi.unstubAllGlobals());

const table = (spreadsheet = player) => spreadsheet.sheets.get('卓')!;
const state = () => admin.sheets.get('正本')!.getRange('A1:B1').getValues()[0];
const confirm = (spreadsheet = player) => {
  const range = table(spreadsheet).getRange('R6');
  range.setValue(true);
  onMatchEdit({ source: spreadsheet, range, value: 'TRUE' } as unknown as GoogleAppsScript.Events.SheetsOnEdit);
};
const choose = (label: string, spreadsheet = player) => table(spreadsheet).getRange('R4').setValue(label);
const revision = () => JSON.parse(String(state()[0])).game.revision as number;
const gameState = () => JSON.parse(String(state()[0])).game as Game;

function roomWithFourPlayers() {
  const players = [player, ...[2, 3, 4].map(number => {
    const fileId = `player${number}`;
    const spreadsheet = book(fileId);
    books.set(fileId, spreadsheet);
    properties.set(`SHEETMAHJONG_PLAYER_FILE_${number}`, fileId);
    return spreadsheet;
  })];
  setup();
  setup();
  newMatch();
  return players;
}

it('starts the match from the chosen label and commits the log row count with the state', () => {
  newMatch();
  expect(state()[1]).toBe(1);
  choose('準備完了');
  const range = table().getRange('R4');
  onMatchEdit({ source: player, range, value: '準備完了' } as unknown as GoogleAppsScript.Events.SheetsOnEdit);
  expect(revision()).toBe(0);
  confirm();
  expect(revision()).toBeGreaterThan(0);
  expect(table().getRange('R6').getValue()).toBe(false);
  expect(table().getRange('V4').getValue()).toBe(`match-1#${revision()}`);
  const committed = Number(state()[1]);
  expect(admin.sheets.get('操作記録')!.getLastRow()).toBe(committed + 1);
});

it('ignores a confirmation whose checkbox was reset by a newer render', () => {
  newMatch();
  choose('準備完了');
  const range = table().getRange('R6');
  range.setValue(true);
  newMatch(); // 確定がロックを待つ間に管理者が新しい対局を作った
  choose('準備完了');
  onMatchEdit({ source: player, range, value: 'TRUE' } as unknown as GoogleAppsScript.Events.SheetsOnEdit);
  expect(revision()).toBe(0);
});

it('rejects formulas in the operation cells and receipts from another match', () => {
  newMatch();
  choose('準備完了');
  table().formulas.set('4,18', '="準備完了"');
  confirm();
  expect(revision()).toBe(0);
  expect(table().getRange('R7').getValue()).toBe('操作欄に式は使えません');

  choose('準備完了');
  table().getRange('V4').setValue('other#0');
  confirm();
  expect(revision()).toBe(0);
});

it('keeps the committed state when writing the log fails', () => {
  newMatch();
  const before = state();
  choose('準備完了');
  admin.sheets.get('操作記録')!.failWrites = true;
  expect(() => confirm()).toThrow('write failed');
  expect(state()).toEqual(before);
});

it('accepts resync even when no match exists', () => {
  choose('再同期');
  confirm();
  expect(table().getRange('R7').getValue()).toBe('再同期しました');
});

it('moves an existing table during setup and keeps the match and unrelated cells', () => {
  newMatch();
  const before = state();
  const sheet = table();
  sheet.merges.clear();
  sheet.getRange('R4:U4').merge();
  sheet.getRange('U5').setValue(true);
  sheet.getRange('A1').setValue('旧状態');
  sheet.getRange('B4:H4').merge().setValue('旧操作');
  sheet.getRange('I4').setValue(true);
  sheet.getRange('I6').setValue('旧レイアウトの河');
  sheet.getRange('A26:A27').setValues([['操作'], ['確定']]);
  sheet.getRange('B27').setValue(true);
  sheet.getRange('W1').setValue('メモ');
  setup();
  expect(state()).toEqual(before);
  expect(sheet.getRange('I6').getValue()).toBe('');
  expect(sheet.getRange('B27').getValue()).toBe('');
  expect(sheet.getRange('W1').getValue()).toBe('メモ');
  expect(sheet.getRange('B4').isPartOfMerge()).toBe(false);
  expect(sheet.getRange('R4').isPartOfMerge()).toBe(false);
  expect(sheet.getRange('R9').isPartOfMerge()).toBe(true);
  expect(sheet.getRange('U5').getValue()).toBe('');
  expect(sheet.getRange('A1').getValue()).toBe('');
  expect(sheet.getRange('R6').getValue()).toBe(false);
  expect(sheet.getRange('V4').getValue()).toBe('match-1#0');
  expect(sheet.showColumns).toHaveBeenCalledWith(4);
  expect(sheet.setFrozenRows).toHaveBeenCalledWith(0);
});

it('drops uncommitted log rows on resync after the state write failed', () => {
  newMatch();
  choose('準備完了');
  admin.sheets.get('正本')!.failWrites = true;
  expect(() => confirm()).toThrow('write failed');
  const log = admin.sheets.get('操作記録')!;
  expect(log.getLastRow()).toBeGreaterThan(Number(state()[1]) + 1);
  admin.sheets.get('正本')!.failWrites = false;
  resync();
  expect(log.getLastRow()).toBe(Number(state()[1]) + 1);
  expect(revision()).toBe(0);
});

it('plays a full four-human match through registered files and shows only each viewer’s hand', () => {
  const players = roomWithFourPlayers();
  expect(triggers).toEqual(players.map(book => book.getId()));
  for (const book of players) {
    choose('準備完了', book);
    table(book).getRange('R6').setValue(true);
  }
  for (const book of players.slice(0, 3)) {
    confirm(book);
    expect(gameState().phase).toBe('LOBBY');
    expect(table(players[3]).getRange('R6').getValue()).toBe(true);
  }
  confirm(players[3]);
  const dealt = gameState();
  if (dealt.phase !== 'WAITING_DISCARD') throw new Error('Expected first draw');
  const secret = JSON.parse(String(state()[0])).shuffleKey as string;
  const fileOf = (name: string) => players[Number(name.slice(1)) - 1];
  for (const [index, seat] of dealt.seats.entries()) {
    const screen = table(fileOf(seat.name));
    const expected = [...seat.hand].sort((a, b) => a - b).map(tile => tileText(tile, dealt.rules.redFives));
    expect(screen.getRange('C22:O22').getValues()[0]).toEqual(expected);
    expect(screen.getRange('Q22').getValue()).toBe(index === dealt.activeSeat ? tileText(dealt.drawn!, dealt.rules.redFives) : '');
    expect([...screen.cells.values()].some(value => String(value).includes(secret))).toBe(false);
  }
  const active = dealt.seats[dealt.activeSeat];
  const discard = actionOptions(playerView(dealt, active.id), dealt.rules.redFives).find(o => o.action.type === 'DISCARD')!;
  const other = fileOf(dealt.seats[(dealt.activeSeat + 1) % 4].name);
  choose(discard.label, other);
  confirm(other);
  expect(revision()).toBe(dealt.revision);

  let steps = 0;
  for (let game = gameState(); game.phase !== 'MATCH_RESULT'; game = gameState()) {
    if (game.phase === 'LOBBY') throw new Error('Unexpected lobby');
    const actor = game.phase === 'WAITING_DISCARD' ? game.seats[game.activeSeat] : game.phase === 'WAITING_REACTIONS'
      ? game.seats.find((_, i) => i !== game.target.from && game.reactions[i] === null)! : game.seats[0];
    const label = game.phase === 'HAND_RESULT' ? '次局へ' : actionOptions(playerView(game, actor.id), game.rules.redFives)[0].label;
    choose(label, fileOf(actor.name));
    confirm(fileOf(actor.name));
    expect(revision()).toBeGreaterThan(game.revision);
    expect(++steps).toBeLessThan(1500);
  }
  for (const book of players) expect(table(book).getRange('B24').getValue()).toContain('最終結果');
});

it('keeps another pending confirmation and resolves pon ahead of chi in the same window', () => {
  const players = roomWithFourPlayers();
  for (const book of players) { choose('準備完了', book); confirm(book); }
  const stored = JSON.parse(String(state()[0]));
  const game = gameState();
  if (game.phase !== 'WAITING_DISCARD') throw new Error('Expected turn');
  game.activeSeat = 0;
  game.drawn = 52;
  game.seats.forEach((seat, index) => { seat.hand = [[], [48, 56, 60, 64], [53, 54, 8], []][index]; });
  const discarded = applyAction(game, game.seats[0].id, { type: 'DISCARD', turnId: game.turnId, tile: 52 });
  if (!discarded.ok || discarded.game.phase !== 'WAITING_REACTIONS') throw new Error('Expected reactions');
  stored.game = discarded.game;
  admin.sheets.get('正本')!.getRange('A1').setValue(JSON.stringify(stored));
  resync();
  const chiPlayer = players[Number(game.seats[1].name.slice(1)) - 1];
  const ponPlayer = players[Number(game.seats[2].name.slice(1)) - 1];
  choose('チー 4-5-6筒', chiPlayer);
  choose('ポン 5筒', ponPlayer);
  const ponTable = table(ponPlayer);
  const token = ponTable.getRange('V4').getValue();
  ponTable.getRange('R6').setValue(true);
  confirm(chiPlayer);
  expect(gameState().phase).toBe('WAITING_REACTIONS');
  expect(ponTable.getRange('V4').getValue()).toBe(token);
  expect(ponTable.getRange('R4:R6').getValues()).toEqual([['ポン 5筒'], ['確定'], [true]]);
  confirm(ponPlayer);
  expect(gameState()).toMatchObject({ phase: 'WAITING_DISCARD', activeSeat: 2 });
  const after = gameState();
  if (after.phase !== 'WAITING_DISCARD') throw new Error('Expected discard');
  expect(after.seats[2].melds[0]).toMatchObject({ type: 'pon', kind: 13 });
  choose('ポン 5筒', ponPlayer);
  ponTable.getRange('V4').setValue(token);
  confirm(ponPlayer);
  expect(revision()).toBe(after.revision);
});

it('isolates delivery failures and resyncs without applying another action', () => {
  const players = roomWithFourPlayers();
  const failed = table(players[2]);
  failed.failWrites = true;
  choose('準備完了', player);
  confirm(player);
  expect(gameState()).toMatchObject({ phase: 'LOBBY', ready: ['human'] });
  expect(admin.sheets.get('管理')!.getRange('B6').getValue()).toContain('プレイヤー 3');
  expect(table(players[3]).getRange('R2').getValue()).toContain('1/4');
  failed.failWrites = false;
  const before = state();
  choose('再同期', players[2]);
  confirm(players[2]);
  expect(state()).toEqual(before);
  expect(failed.getRange('R2').getValue()).toContain('1/4');
  expect(failed.getRange('R7').getValue()).toBe('再同期しました');
});

it('rejects another tab, another file, and reassigning a seat in an existing match', () => {
  roomWithFourPlayers();
  const before = state();
  const foreign = book('unregistered');
  const foreignTable = foreign.sheet('卓');
  const replacement = book('player');
  replacement.sheet('旧タブ');
  const replacementTable = replacement.sheet('卓');
  const registered = table();
  choose('準備完了');
  for (const [source, sheet] of [[foreign, foreignTable], [player, player.sheet('別タブ')], [player, replacementTable]] as const) {
    sheet.getRange('R4').setValue('準備完了');
    sheet.getRange('R6').setValue(true);
    onMatchEdit({ source, range: sheet.getRange('R6'), value: 'TRUE' } as unknown as GoogleAppsScript.Events.SheetsOnEdit);
  }
  expect(state()).toEqual(before);
  expect(registered.getRange('R4').getValue()).toBe('準備完了');
  properties.set('SHEETMAHJONG_PLAYER_FILE_3', 'player4');
  expect(() => setup()).toThrow('別々のファイル');
  properties.set('SHEETMAHJONG_PLAYER_FILE_3', 'unregistered');
  expect(() => setup()).toThrow('現在の対局を中止');
  expect(state()).toEqual(before);
});
