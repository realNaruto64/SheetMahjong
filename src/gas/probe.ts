type Mode = 'same' | 'cross';

interface Route {
  inputSheet: number;
  outputSheet: number;
  token: string;
  accepted: number;
  last?: { sequence: number; startedAt: number; committedAt: number };
}

interface Probe {
  source: string;
  destination: string;
  routes: Record<Mode, Route>;
  sequence: number;
}

const key = 'SHEETMAHJONG_PROBE_STATE';
const modes: readonly Mode[] = ['same', 'cross'];

function locked(operation: () => void): void {
  const lock = LockService.getScriptLock();
  lock.waitLock(10_000);
  try {
    operation();
  } finally {
    lock.releaseLock();
  }
}

function read(): Probe | null {
  const value = PropertiesService.getScriptProperties().getProperty(key);
  return value ? JSON.parse(value) as Probe : null;
}

function save(probe: Probe): void {
  PropertiesService.getScriptProperties().setProperty(key, JSON.stringify(probe));
}

function sheet(id: string, sheetId: number): GoogleAppsScript.Spreadsheet.Sheet {
  const result = SpreadsheetApp.openById(id).getSheetById(sheetId);
  if (!result) throw new Error('Probe sheet is missing');
  return result;
}

function restoreDropdown(probe: Probe, route: Route): void {
  sheet(probe.source, route.inputSheet).getRange('B2').setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInList([route.token], true).setAllowInvalid(false).build());
}

function render(probe: Probe, mode: Mode): void {
  const route = probe.routes[mode];
  const output = sheet(mode === 'same' ? probe.source : probe.destination, route.outputSheet);
  restoreDropdown(probe, route);
  const last = route.last;
  output.getRange('A4:B8').setValues([
    ['受付回数', route.accepted],
    ['共通連番', last?.sequence ?? ''],
    ['ハンドラー開始 (ms since epoch)', last?.startedAt ?? ''],
    ['記録直前 (ms since epoch)', last?.committedAt ?? ''],
    ['画面反映時刻の目安 (ms since epoch)', Date.now()],
  ]);
}

function ensureTrigger(source: GoogleAppsScript.Spreadsheet.Spreadsheet): void {
  const present = ScriptApp.getProjectTriggers().some(trigger =>
    trigger.getHandlerFunction() === 'sheetMahjongProbeOnEdit' &&
    trigger.getEventType() === ScriptApp.EventType.ON_EDIT &&
    trigger.getTriggerSourceId() === source.getId());
  if (!present) ScriptApp.newTrigger('sheetMahjongProbeOnEdit').forSpreadsheet(source).onEdit().create();
}

export function installProbe(): void {
  locked(() => {
    const props = PropertiesService.getScriptProperties();
    const sourceId = props.getProperty('SHEETMAHJONG_PROBE_SOURCE');
    const destinationId = props.getProperty('SHEETMAHJONG_PROBE_DESTINATION');
    if (!sourceId || !destinationId || sourceId === destinationId) {
      throw new Error('Set two distinct disposable spreadsheet IDs in script properties');
    }
    const source = SpreadsheetApp.openById(sourceId);
    const destination = SpreadsheetApp.openById(destinationId);
    let probe = read();
    if (probe && (probe.source !== sourceId || probe.destination !== destinationId)) {
      throw new Error('This script already has a probe configured for another pair of files');
    }
    if (!probe) {
      const suffix = Utilities.getUuid();
      const same = source.insertSheet(`Probe same ${suffix}`);
      const cross = source.insertSheet(`Probe cross ${suffix}`);
      const result = destination.insertSheet(`Probe result ${suffix}`);
      for (const input of [same, cross]) {
        input.getRange('A1').setValue('通信試験  B2の候補を選ぶと送信');
      }
      probe = {
        source: sourceId, destination: destinationId, sequence: 0,
        routes: {
          same: makeRoute(same.getSheetId(), same.getSheetId()),
          cross: makeRoute(cross.getSheetId(), result.getSheetId()),
        },
      };
      save(probe);
    }
    for (const mode of modes) render(probe, mode);
    SpreadsheetApp.flush();
    ensureTrigger(source);
  });
}

function makeRoute(inputSheet: number, outputSheet: number): Route {
  return { inputSheet, outputSheet, token: `送信 ${Utilities.getUuid()}`, accepted: 0 };
}

export function onProbeEdit(event?: GoogleAppsScript.Events.SheetsOnEdit): void {
  const startedAt = Date.now();
  if (!event) return;
  const range = event.range;
  const row = range.getRow();
  const column = range.getColumn();
  if (row > 2 || column > 2 || row + range.getNumRows() <= 2 || column + range.getNumColumns() <= 2) return;

  locked(() => {
    const probe = read();
    if (!probe || probe.source !== event.source.getId()) return;
    const mode = modes.find(candidate => probe.routes[candidate].inputSheet === range.getSheet().getSheetId());
    if (!mode) return;
    const route = probe.routes[mode];
    if (range.getNumRows() !== 1 || range.getNumColumns() !== 1 || event.value === undefined ||
        event.value !== route.token || range.getFormula() || range.getValue() !== event.value) {
      // A paste over B2 replaces its validation, so put the dropdown back without counting the edit.
      restoreDropdown(probe, route);
      return;
    }
    probe.sequence++;
    route.accepted++;
    route.last = { sequence: probe.sequence, startedAt, committedAt: Date.now() };
    route.token = `送信 ${Utilities.getUuid()}`;
    save(probe);
    render(probe, mode);
    SpreadsheetApp.flush();
  });
}

export function resyncProbe(): void {
  locked(() => {
    const probe = read();
    if (!probe) throw new Error('Install the probe first');
    for (const mode of modes) render(probe, mode);
    SpreadsheetApp.flush();
  });
}
