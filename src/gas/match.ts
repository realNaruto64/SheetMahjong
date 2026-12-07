import { level2Action } from '../ai/level2.ts';
import { actionOptions } from '../application/action-labels.ts';
import { playerView } from '../application/player-view.ts';
import { BOARD_COLS, BOARD_END, CHOICE_COL, CONFIRM_ROW, FELT,
  OPS_ROW, RECEIPT_COL, RESULTS_ROW, tableValues } from '../application/table-layout.ts';
import { advanceHand, applyAction, createGame, legalActions } from '../core/game/game.ts';
import type { Game } from '../core/game/game.ts';
import { defaultRules } from '../core/rules/config.ts';
import type { RuleConfig } from '../core/rules/config.ts';
import type { PlayerAction } from '../core/actions/actions.ts';
import { privateShuffler } from './match-random.ts';

type Sheet = GoogleAppsScript.Spreadsheet.Sheet;
type PlayerTable = { fileId: string; sheetId: number };
type Room = { admin: string; tables: PlayerTable[] };

/** 正本。管理者だけが開ける管理ファイルの非表示シートに保存する。 */
interface Stored {
  game: Game;
  cpuSeed: number;
  tables?: PlayerTable[];
  shuffleKey?: string;
}

export const HUMAN_ID = 'human';
const TABLE = '卓';
const ADMIN = '管理';
const STATE = '正本';
const LOG = '操作記録';
const NEXT_HAND = '次局へ';
const RESYNC = '再同期';
const OPS_END_ROW = 9;
const REGISTERED_TABLES = 'SHEETMAHJONG_REGISTERED_TABLES';
const PLAYER_PROPERTIES = ['SHEETMAHJONG_PLAYER_FILE', 'SHEETMAHJONG_PLAYER_FILE_2',
  'SHEETMAHJONG_PLAYER_FILE_3', 'SHEETMAHJONG_PLAYER_FILE_4'];
const FORMATS: Record<string, RuleConfig['format']> = { 東風戦: 'east', 半荘戦: 'south' };

function props() {
  return PropertiesService.getScriptProperties();
}

const humanId = (index: number) => index === 0 ? HUMAN_ID : `human${index + 1}`;

function matchTriggers() {
  return ScriptApp.getProjectTriggers().filter(trigger => trigger.getHandlerFunction() === 'sheetMahjongOnEdit');
}

function legacyPlayerFile(): string | null {
  const files = [...new Set(matchTriggers().map(trigger => trigger.getTriggerSourceId()))];
  return files.length === 1 ? files[0] : null;
}

function room(): Room {
  const admin = props().getProperty('SHEETMAHJONG_ADMIN_FILE');
  const registered = props().getProperty(REGISTERED_TABLES);
  if (admin && registered) return { admin, tables: JSON.parse(registered) as PlayerTable[] };
  const fileId = admin ? legacyPlayerFile() : null;
  if (!fileId || !admin || fileId === admin) throw new Error('管理ファイルのメニューから「セットアップ」を実行してください');
  return { admin, tables: [{ fileId, sheetId: sheetOf(fileId, TABLE).getSheetId() }] };
}

function sheetOf(fileId: string, name: string): Sheet {
  const sheet = SpreadsheetApp.openById(fileId).getSheetByName(name);
  if (!sheet) throw new Error(`シート「${name}」がありません。セットアップを実行してください`);
  return sheet;
}

function ensureSheet(book: GoogleAppsScript.Spreadsheet.Spreadsheet, name: string): Sheet {
  return book.getSheetByName(name) ?? book.insertSheet(name);
}

function sameTables(a: PlayerTable[], b: PlayerTable[]): boolean {
  return a.length === b.length && a.every((entry, i) => entry.fileId === b[i].fileId && entry.sheetId === b[i].sheetId);
}

function configuredFiles(adminId: string): string[] {
  const files = PLAYER_PROPERTIES.map(name => props().getProperty(name)?.trim() ?? '');
  const fileIds = files.filter(Boolean);
  if (!fileIds.length || files.slice(0, fileIds.length).includes('')) {
    throw new Error('プレイヤーファイルを1番から順番に設定してください');
  }
  if (fileIds.includes(adminId) || new Set(fileIds).size !== fileIds.length) {
    throw new Error('管理ファイルと各プレイヤーファイルに別々のファイルを設定してください');
  }
  return fileIds;
}

function locked(operation: () => void): void {
  const lock = LockService.getScriptLock();
  lock.waitLock(20_000);
  try {
    operation();
  } finally {
    lock.releaseLock();
  }
}

function load(adminId: string): Stored | null {
  const text = String(sheetOf(adminId, STATE).getRange('A1').getValue());
  return text ? JSON.parse(text) as Stored : null;
}

function save(adminId: string, stored: Stored | null, log: unknown[][]): void {
  const state = sheetOf(adminId, STATE);
  const committed = Number(state.getRange('B1').getValue()) || 0;
  const sheet = sheetOf(adminId, LOG);
  const end = committed + 1 + log.length; // 1行目は見出し
  if (sheet.getMaxRows() < end) sheet.insertRowsAfter(sheet.getMaxRows(), end - sheet.getMaxRows());
  if (log.length > 0) sheet.getRange(committed + 2, 1, log.length, log[0].length).setValues(log);
  // 前回の保存失敗で残った未確定の記録行を消す。
  if (sheet.getLastRow() > end) sheet.getRange(end + 1, 1, sheet.getLastRow() - end, 5).clearContent();
  // 正本と確定済みの記録行数を1回の書き込みで確定する。失敗しても次の保存が同じ行から書き直す。
  state.getRange('A1:B1').setValues([[stored ? JSON.stringify(stored) : '', committed + log.length]]);
  SpreadsheetApp.flush(); // 卓へ配信する前に管理ファイルへの確定を反映させる
}

/** 卓に描く受付番号。対局IDを含め、別の対局や古い画面からの確定を見分ける。 */
function receipt(stored: Stored | null): string {
  if (!stored) return '';
  const { game } = stored;
  if ((stored.tables?.length ?? 1) > 1) {
    if (game.phase === 'LOBBY') return `${game.id}#lobby`;
    if (game.phase === 'WAITING_REACTIONS') return `${game.id}#reaction:${game.turnId}`;
  }
  return `${game.id}#${game.revision}`;
}

function logRow(game: Game, actor: string, label: string, action: unknown): unknown[] {
  return [new Date().toISOString(), game.revision, actor, label, JSON.stringify(action)];
}

/** 人間が選べる候補。核の合法手に、局結果の「次局へ」と常時の「再同期」を足す。 */
export function humanOptions(stored: Stored | null, playerId = HUMAN_ID): { label: string; action: PlayerAction | 'NEXT' | 'RESYNC' }[] {
  const options: { label: string; action: PlayerAction | 'NEXT' | 'RESYNC' }[] = [];
  if (stored) {
    options.push(...actionOptions(playerView(stored.game, playerId), stored.game.rules.redFives));
    if (stored.game.phase === 'HAND_RESULT') options.push({ label: NEXT_HAND, action: 'NEXT' });
  }
  options.push({ label: RESYNC, action: 'RESYNC' });
  return options;
}

/** 人間の入力が要る所までCPUを進める。人間の選択肢がパスだけなら自動でパスする。 */
export function runUntilHuman(stored: Stored, log: unknown[][]): void {
  for (let guard = 0; guard < 1000; guard++) {
    const game = stored.game;
    if (game.phase !== 'WAITING_DISCARD' && game.phase !== 'WAITING_REACTIONS') return;
    const pending = game.phase === 'WAITING_REACTIONS'
      ? game.seats.filter((_, i) => i !== game.target.from && game.reactions[i] === null) : [];
    const actor = game.phase === 'WAITING_DISCARD' ? game.seats[game.activeSeat]
      : pending.find(seat => seat.kind === 'cpu') ?? pending.find(seat => {
        const legal = legalActions(game, seat.id);
        return legal.length === 1 && legal[0].type === 'PASS';
      });
    if (!actor) return;
    let action: PlayerAction | null;
    if (actor.kind === 'human') {
      if (game.phase === 'WAITING_DISCARD') return;
      action = { type: 'PASS', turnId: game.turnId };
    } else {
      const choice = level2Action(playerView(game, actor.id), stored.cpuSeed);
      stored.cpuSeed = choice.seed;
      action = choice.action;
    }
    if (!action) throw new Error(`${actor.name}の操作がありません`);
    const result = applyAction(game, actor.id, action);
    if (!result.ok) throw new Error(result.reason);
    stored.game = result.game;
    log.push(logRow(result.game, actor.id, actor.kind === 'human' ? '自動パス' : 'CPU', action));
  }
  throw new Error('CPUの手番が終わりません');
}

function status(stored: Stored | null): string {
  if (!stored) return '対局なし';
  return { LOBBY: '準備待ち', WAITING_DISCARD: '打牌待ち', WAITING_REACTIONS: '応答待ち',
    HAND_RESULT: '局結果', MATCH_RESULT: '対局終了' }[stored.game.phase];
}

function renderAdmin(admin: Sheet, stored: Stored | null, error: string, humanCount: number): void {
  admin.getRange('A3:B7').setValues([
    ['状態', status(stored)],
    ['リビジョン', stored ? stored.game.revision : ''],
    ['最終更新', new Date().toISOString()],
    ['最後のエラー', error],
    ['人間の参加席', humanCount],
  ]);
}

function renderPlayer(table: Sheet, stored: Stored | null, playerId: string, message: string, preserveInput: boolean): void {
  const view = stored ? playerView(stored.game, playerId) : null;
  const layout = tableValues(view, stored?.game.rules.redFives ?? defaultRules.redFives);
  formatTable(table);
  table.getRange(1, 1, BOARD_END, BOARD_COLS)
    .setValues(layout.values).setBackgrounds(layout.backgrounds).setFontColors(layout.fonts);
  table.getRange('R2').setValue(layout.status);
  table.getRange(RESULTS_ROW, 2).setValue(layout.result);
  table.setRowHeight(RESULTS_ROW, layout.result ? 20 * (layout.result.split('\n').length + 2) : 24);
  const token = table.getRange(OPS_ROW, RECEIPT_COL);
  // 同じ受付の他家の選択・確定を、先に届いた応答の描画で消さない。
  if (!preserveInput || token.getValue() !== receipt(stored)) {
    const labels = humanOptions(stored, playerId).map(option => option.label);
    table.getRange('R7').setValue(message);
    table.getRange(OPS_ROW, CHOICE_COL).clearContent().setDataValidation(SpreadsheetApp.newDataValidation()
      .requireValueInList(labels, true).setAllowInvalid(false).build());
    table.getRange(CONFIRM_ROW, CHOICE_COL).setValue(false)
      .setDataValidation(SpreadsheetApp.newDataValidation().requireCheckbox().build());
    token.setValue(receipt(stored));
  }
  SpreadsheetApp.flush();
}

/** 配信先ごとに正本から描画し、1席の失敗で他席への配信を止めない。 */
function publish(target: Room, stored: Stored | null, message: string, actor?: number, onlyActor = false): void {
  if (stored?.tables && !sameTables(stored.tables, target.tables)) throw new Error('対局中の卓の登録が一致しません');
  if (stored && !stored.tables && target.tables.length !== 1) throw new Error('旧対局には登録を追加できません');
  const failed: number[] = [];
  target.tables.forEach(({ fileId, sheetId }, index) => {
    if (onlyActor && index !== actor) return;
    try {
      const table = sheetOf(fileId, TABLE);
      if (table.getSheetId() !== sheetId) throw new Error('登録済みの卓が見つかりません');
      renderPlayer(table, stored, humanId(index),
        actor === undefined || actor === index ? message : '', actor !== undefined && actor !== index);
    } catch {
      failed.push(index + 1);
    }
  });
  const admin = sheetOf(target.admin, ADMIN);
  const error = failed.length ? `プレイヤー ${failed.join('、')} への配信に失敗しました。再同期してください` : '';
  renderAdmin(admin, stored, onlyActor && !error ? String(admin.getRange('B6').getValue()) : error, target.tables.length);
}

function formatTable(table: Sheet): void {
  if (table.getRange('R9').isPartOfMerge()) return;
  if (table.getRange('R4').isPartOfMerge()) {
    table.getRange('R1:U8').breakApart().clearContent().clearDataValidations().clearFormat();
    table.setColumnWidths(19, 3, 39);
  }
  if (table.getRange('B4').isPartOfMerge()) {
    // 旧卓の生成範囲だけを空にし、固定行を卓の一部として使い直す。
    table.getRange('A1:T29').breakApart().clearContent().clearDataValidations().clearFormat();
    table.getRange('V4').clearContent();
  }
  const [[oldChoice], [oldConfirm]] = table.getRange('A26:A27').getValues();
  if (oldChoice === '操作' && oldConfirm === '確定') {
    table.getRange('A1:P24').clearFormat();
    table.getRange('E1:P24').clearContent();
    table.getRange('A26:B29').clearContent().clearDataValidations().clearFormat();
  }
  table.setHiddenGridlines(true);
  table.setFrozenRows(0);
  table.showColumns(4);
  table.setColumnWidths(1, BOARD_COLS, 39);
  table.setColumnWidths(CHOICE_COL, 1, 188);
  table.hideColumns(RECEIPT_COL);
  table.setRowHeightsForced(1, BOARD_END, 20);
  table.setRowHeight(BOARD_END, 33);
  table.getRange(1, 1, RESULTS_ROW, BOARD_COLS).setBackground(FELT).setFontColor('#ffffff')
    .setFontSize(10).setVerticalAlignment('middle').setWrap(false);
  table.getRange('R1:R9').setBackground('#11362f').setFontColor('#ffffff').setFontSize(10)
    .setVerticalAlignment('middle');
  table.getRange('R1').setValue('操作').setFontWeight('bold');
  table.getRange('R2:R3').merge().setWrap(true);
  table.getRange('R5').setValue('確定');
  table.getRange('R4:R6').setBackground('#ffdc83').setFontColor('#172820').setFontWeight('bold');
  table.getRange('R5:R6').setHorizontalAlignment('center');
  table.getRange(1, 1, BOARD_END, BOARD_COLS).setHorizontalAlignment('center');
  table.getRange('H9:K12').setFontWeight('bold');
  table.getRange('C22:Q22').setFontSize(12).setFontWeight('bold');
  table.getRange(RESULTS_ROW, 2, 1, BOARD_COLS - 1).merge().setWrap(true).setVerticalAlignment('top');
  for (const grid of ['G2:L7', 'B8:G13', 'L8:Q13', 'G14:L19', 'B2:E5', 'N2:Q5',
    'B15:E18', 'N15:Q18', 'C22:O22', 'Q22']) {
    table.getRange(grid).setBorder(true, true, true, true, true, true, '#286052', SpreadsheetApp.BorderStyle.SOLID);
  }
  table.getRange('R7:R9').merge().setWrap(true);
}

/** 管理ファイル（このスクリプトのコンテナ）で実行する。プレイヤーファイルIDはスクリプトプロパティから読む。 */
export function setup(): void {
  locked(() => {
    const adminBook = SpreadsheetApp.getActiveSpreadsheet();
    const adminId = adminBook.getId();
    const fileIds = configuredFiles(adminId);
    const stored = adminBook.getSheetByName(STATE) ? load(adminId) : null;
    if (stored) {
      const current = room().tables;
      if (fileIds.length !== current.length || fileIds.some((file, i) => file !== current[i].fileId) ||
        (stored.tables && !sameTables(stored.tables, current))) {
        throw new Error('プレイヤーファイルを変更する前に現在の対局を中止してください');
      }
      if (current.some(({ fileId, sheetId }) => sheetOf(fileId, TABLE).getSheetId() !== sheetId)) {
        throw new Error('変更された卓を登録する前に現在の対局を中止してください');
      }
    }
    const books = fileIds.map(fileId => SpreadsheetApp.openById(fileId));
    const tables = books.map(book => ({ fileId: book.getId(), sheetId: ensureSheet(book, TABLE).getSheetId() }));
    const admin = ensureSheet(adminBook, ADMIN);
    admin.getRange('A1:B2').setValues([['SheetMahjong 管理', ''], ['対局形式', admin.getRange('B2').getValue() || '東風戦']]);
    admin.getRange('B2').setDataValidation(SpreadsheetApp.newDataValidation()
      .requireValueInList(Object.keys(FORMATS), true).setAllowInvalid(false).build());
    const state = ensureSheet(adminBook, STATE);
    state.hideSheet();
    const log = ensureSheet(adminBook, LOG);
    if (log.getLastRow() === 0) log.appendRow(['時刻', 'リビジョン', '操作者', '種別', '操作']);
    const installed = new Set(matchTriggers().map(trigger => trigger.getTriggerSourceId()));
    for (const book of books) {
      if (!installed.has(book.getId())) ScriptApp.newTrigger('sheetMahjongOnEdit').forSpreadsheet(book).onEdit().create();
    }
    props().setProperties({ SHEETMAHJONG_ADMIN_FILE: adminId, [REGISTERED_TABLES]: JSON.stringify(tables) });
    publish({ admin: adminId, tables }, stored, '');
  });
}

export function newMatch(): void {
  locked(() => {
    const target = room();
    const { admin, tables } = target;
    const fileIds = configuredFiles(admin);
    if (fileIds.length !== tables.length || fileIds.some((file, i) => file !== tables[i].fileId)) {
      throw new Error('プレイヤーファイルの変更を反映するにはセットアップを実行してください');
    }
    const format = FORMATS[String(sheetOf(admin, ADMIN).getRange('B2').getValue())] ?? 'east';
    const players = Array.from({ length: 4 }, (_, i) => i < tables.length
      ? { id: humanId(i), name: tables.length === 1 ? 'あなた' : `P${i + 1}`, kind: 'human' as const }
      : { id: `cpu${i}`, name: `CPU ${i}`, kind: 'cpu' as const });
    const game = createGame(Utilities.getUuid(), players, 0, { ...defaultRules, format });
    const shuffleKey = Utilities.getUuid() + Utilities.getUuid();
    const stored: Stored = { game, tables, shuffleKey, cpuSeed: Math.floor(Math.random() * 0x100000000) };
    save(admin, stored, [logRow(game, 'admin', '新規対局', { format, humans: tables.length })]);
    publish(target, stored, '');
  });
}

export function resync(): void {
  locked(() => {
    const target = room();
    const stored = load(target.admin);
    save(target.admin, stored, []); // 正本の確定済み行数より後ろに残った未確定の記録を消す
    publish(target, stored, '再同期しました');
  });
}

export function abortMatch(): void {
  locked(() => {
    const target = room();
    const stored = load(target.admin);
    save(target.admin, null, stored ? [logRow(stored.game, 'admin', '対局中止', null)] : []);
    publish(target, null, '');
  });
}

/** プレイヤーファイルのインストール型onEdit。確定チェックボックスだけを操作として扱う。 */
export function onMatchEdit(event?: GoogleAppsScript.Events.SheetsOnEdit): void {
  if (!event) return;
  const range = event.range;
  if (range.getSheet().getName() !== TABLE) return;
  const row = range.getRow();
  const column = range.getColumn();
  const lastColumn = column + range.getNumColumns() - 1;
  const lastRow = row + range.getNumRows() - 1;
  const touchesOps = row <= OPS_END_ROW && lastRow >= OPS_ROW && column <= CHOICE_COL && lastColumn >= CHOICE_COL;
  const touchesReceipt = row <= OPS_ROW && lastRow >= OPS_ROW && column <= RECEIPT_COL && lastColumn >= RECEIPT_COL;
  if (!touchesOps && !touchesReceipt) return;
  const source = { fileId: event.source.getId(), sheetId: range.getSheet().getSheetId() };
  const indexIn = (target: Room) => target.tables.findIndex(table => table.fileId === source.fileId && table.sheetId === source.sheetId);
  const initialRoom = room();
  if (indexIn(initialRoom) < 0) return;
  const singleCell = row === lastRow && column === lastColumn && !range.getFormula();
  // 選択だけでは進行しない。確定時に現在の合法手と照合する。
  if (singleCell && row === OPS_ROW && column === CHOICE_COL) return;
  const confirmed = singleCell && row === CONFIRM_ROW && column === CHOICE_COL && event.value === 'TRUE';
  const observed = confirmed ? range.getSheet().getRange(OPS_ROW, RECEIPT_COL).getValue() : null;

  locked(() => {
    const target = room();
    const index = indexIn(target);
    if (index < 0 || !sameTables(initialRoom.tables, target.tables)) return;
    const playerId = humanId(index);
    const stored = load(target.admin);
    if (stored?.tables && !sameTables(stored.tables, target.tables)) return;
    const reply = (message: string) => publish(target, stored, message, index, true);
    if (!confirmed) {
      reply('');
      return;
    }
    const ops = range.getSheet().getRange(OPS_ROW, CHOICE_COL, OPS_END_ROW - OPS_ROW + 1, RECEIPT_COL - CHOICE_COL + 1);
    const values = ops.getValues();
    const [choice] = values;
    const label = choice[0];
    const checked = values[CONFIRM_ROW - OPS_ROW][0];
    const shown = choice[RECEIPT_COL - CHOICE_COL];
    // 待っている間に描き直された確定（チェックが外れている）は、別の画面への操作なので捨てる。
    if (checked !== true || shown !== observed) return;
    const formulas = ops.getFormulas();
    if (formulas.some(([formula]) => formula) || formulas[0][RECEIPT_COL - CHOICE_COL]) {
      reply('操作欄に式は使えません');
      return;
    }
    if (label === RESYNC) {
      reply('再同期しました');
      return;
    }
    if (!stored || String(shown) !== receipt(stored)) {
      reply('画面が古いため操作を取り消しました。もう一度選んでください');
      return;
    }
    const option = humanOptions(stored, playerId).find(candidate => candidate.label === label);
    if (!option || option.action === 'RESYNC') {
      reply('操作候補から選び直してください');
      return;
    }
    const log: unknown[][] = [];
    const shuffler = stored.shuffleKey ? privateShuffler(stored.shuffleKey) : undefined;
    const next = { ...stored };
    try {
      if (option.action === 'NEXT') {
        if (stored.game.phase !== 'HAND_RESULT') throw new Error('局結果ではありません');
        next.game = advanceHand(stored.game, shuffler);
      } else {
        const result = applyAction(stored.game, playerId, option.action, shuffler);
        if (!result.ok) throw new Error(result.reason);
        next.game = result.game;
      }
      log.push(logRow(next.game, playerId, option.label, option.action));
      runUntilHuman(next, log);
    } catch (error) {
      reply('処理できませんでした。管理者に連絡してください');
      sheetOf(target.admin, ADMIN).getRange('B6').setValue(String(error));
      return;
    }
    save(target.admin, next, log);
    publish(target, next, `${option.label} を受け付けました`, index);
  });
}
