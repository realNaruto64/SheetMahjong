import { mkdir, copyFile } from 'node:fs/promises';
import { build } from 'esbuild';

const functions = `
function sheetMahjongInstallProbe() {
  SheetMahjong.installProbe();
}
function sheetMahjongProbeOnEdit(event) {
  SheetMahjong.onProbeEdit(event);
}
function sheetMahjongResyncProbe() {
  SheetMahjong.resyncProbe();
}
function onOpen() {
  SpreadsheetApp.getUi().createMenu('SheetMahjong')
    .addItem('セットアップ', 'sheetMahjongSetup')
    .addItem('新規対局', 'sheetMahjongNewMatch')
    .addItem('再同期', 'sheetMahjongResync')
    .addItem('対局中止', 'sheetMahjongAbort')
    .addToUi();
}
function sheetMahjongSetup() {
  SheetMahjong.setup();
}
function sheetMahjongNewMatch() {
  SheetMahjong.newMatch();
}
function sheetMahjongResync() {
  SheetMahjong.resync();
}
function sheetMahjongAbort() {
  SheetMahjong.abortMatch();
}
function sheetMahjongOnEdit(event) {
  SheetMahjong.onMatchEdit(event);
}
`;

await mkdir('dist', { recursive: true });
await build({
  entryPoints: ['src/gas/entry.ts'],
  outfile: 'dist/Code.js',
  platform: 'neutral',
  target: 'es2019',
  bundle: true,
  format: 'iife',
  globalName: 'SheetMahjong',
  footer: { js: functions },
});
await copyFile('appsscript.json', 'dist/appsscript.json');
