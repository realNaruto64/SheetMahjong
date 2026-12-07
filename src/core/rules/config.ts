import type { RedFives } from '../tiles/tiles.ts';

export interface RuleConfig {
  readonly format: 'east' | 'south';
  readonly redFives: RedFives;
  readonly startingPoints: number;
  /** 返し点（精算の基準点・延長の閾値）。 */
  readonly returnPoints: number;
  /** 順位別ウマ（千点換算、起家から並べて1位→4位）。 */
  readonly uma: readonly [number, number, number, number];
  /** 複数ロン時に放銃者から最も近い1人だけを和了させる頭ハネ。 */
  readonly headBump: boolean;
}

export const defaultRules: RuleConfig = {
  format: 'east',
  redFives: [1, 1, 1],
  startingPoints: 25_000,
  returnPoints: 30_000,
  uma: [20, 10, -10, -20],
  headBump: false,
};
