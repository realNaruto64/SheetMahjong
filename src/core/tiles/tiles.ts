/** Physical IDs 0–135. Four consecutive IDs represent each tile kind. */
export type Tile = number;
export type RedFives = readonly [man: number, pin: number, sou: number];

export const tileKind = (tile: Tile): number => Math.floor(tile / 4);

export function isRedFive(tile: Tile, redFives: RedFives): boolean {
  const kind = tileKind(tile);
  const suit = Math.floor(kind / 9);
  return suit < 3 && kind % 9 === 4 && tile % 4 < redFives[suit];
}

export function makeTiles(): Tile[] {
  return Array.from({ length: 136 }, (_, id) => id);
}
