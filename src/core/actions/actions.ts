import type { Tile } from '../tiles/tiles.ts';

/** 手番内操作は turnId で古い入力を拒否する。CHI/ANKAN/KAKAN の kind は 34種の牌種。 */
export type PlayerAction =
  | { type: 'READY' }
  | { type: 'DISCARD'; turnId: number; tile: Tile; riichi?: boolean }
  | { type: 'TSUMO'; turnId: number }
  | { type: 'ANKAN'; turnId: number; kind: number }
  | { type: 'KAKAN'; turnId: number; kind: number }
  | { type: 'KYUSHU'; turnId: number }
  | { type: 'RON'; turnId: number }
  | { type: 'PON'; turnId: number }
  | { type: 'CHI'; turnId: number; kind: number }
  | { type: 'MINKAN'; turnId: number }
  | { type: 'PASS'; turnId: number };
