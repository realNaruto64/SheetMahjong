import { afterEach, expect, it, vi } from 'vitest';
import { installProbe, onProbeEdit, resyncProbe } from '../../src/gas/probe.ts';

afterEach(() => vi.unstubAllGlobals());

it('records both routes once and repairs a failed cross-file render from the committed record', () => {
  const properties = new Map([
    ['SHEETMAHJONG_PROBE_SOURCE', 'source'],
    ['SHEETMAHJONG_PROBE_DESTINATION', 'destination'],
  ]);
  const lock = { waitLock: vi.fn(), releaseLock: vi.fn() };
  let identifier = 0;

  function spreadsheet(id: string) {
    const sheets = new Map<number, ReturnType<typeof insertSheet>>();
    function insertSheet() {
      const sheetId = ++identifier;
      const input = {
        token: '', value: '', formula: '', columns: 1,
        setDataValidation(value: string) { this.token = value; },
        getSheet: () => result,
        getNumRows: () => 1, getNumColumns() { return this.columns; },
        getRow: () => 2, getColumn: () => 2,
        getFormula() { return this.formula; }, getValue() { return this.value; },
      };
      const output = vi.fn();
      const result = {
        input, output, getSheetId: () => sheetId,
        getRange: (a1: string) => a1 === 'B2' ? input :
          { setValue: vi.fn(), setValues: output },
      };
      sheets.set(sheetId, result);
      return result;
    }
    return { insertSheet, sheets, getSheetById: (key: number) => sheets.get(key), getId: () => id };
  }

  const source = spreadsheet('source');
  const destination = spreadsheet('destination');
  vi.stubGlobal('PropertiesService', { getScriptProperties: () => ({
    getProperty: (key: string) => properties.get(key),
    setProperty: (key: string, value: string) => properties.set(key, value),
  }) });
  vi.stubGlobal('LockService', { getScriptLock: () => lock });
  vi.stubGlobal('Utilities', { getUuid: () => String(++identifier) });
  vi.stubGlobal('SpreadsheetApp', {
    openById: (id: string) => id === 'source' ? source : destination,
    flush: vi.fn(),
    newDataValidation: () => ({
      requireValueInList: ([token]: string[]) => ({
        setAllowInvalid: () => ({ build: () => token }),
      }),
    }),
  });
  const create = vi.fn();
  vi.stubGlobal('ScriptApp', {
    getProjectTriggers: () => [],
    newTrigger: () => ({ forSpreadsheet: () => ({ onEdit: () => ({ create }) }) }),
  });

  installProbe();
  expect(create).toHaveBeenCalledOnce();
  const [same, cross] = [...source.sheets.values()];
  const [result] = [...destination.sheets.values()];
  const event = (book: typeof source, input: typeof same.input) => ({
    source: book, range: input, value: input.value,
  }) as unknown as GoogleAppsScript.Events.SheetsOnEdit;

  same.input.value = same.input.token;
  const snapshot = event(source, same.input);
  onProbeEdit(event(destination, same.input));
  same.input.formula = '=1';
  onProbeEdit(snapshot);
  same.input.formula = '';
  same.input.columns = 2;
  const dropdown = same.input.token;
  same.input.token = '';
  onProbeEdit(snapshot);
  expect(same.input.token).toBe(dropdown);
  expect(same.output).toHaveBeenCalledTimes(1);
  same.input.columns = 1;
  onProbeEdit(snapshot);
  onProbeEdit(snapshot);
  expect(same.output).toHaveBeenCalledTimes(2);
  expect(same.output.mock.lastCall?.[0].slice(0, 2)).toEqual([['受付回数', 1], ['共通連番', 1]]);

  cross.input.value = cross.input.token;
  const crossEdit = event(source, cross.input);
  result.output.mockImplementationOnce(() => { throw new Error('write failed'); });
  expect(() => onProbeEdit(crossEdit)).toThrow('write failed');
  onProbeEdit(crossEdit);
  expect(result.output).toHaveBeenCalledTimes(2);
  resyncProbe();
  expect(result.output.mock.lastCall?.[0].slice(0, 2)).toEqual([['受付回数', 1], ['共通連番', 2]]);
  expect(lock.releaseLock).toHaveBeenCalledTimes(lock.waitLock.mock.calls.length);
});
