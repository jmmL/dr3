import type { HexCoord, HexData, HexMap, TerrainFeature } from '@/engine/types';
import { hexKey } from '@/engine/types';

export interface CubeCoord {
  readonly q: number;
  readonly r: number;
  readonly s: number;
}

/**
 * Convert odd-r offset coordinates (col, row) to cube coordinates.
 * Minaria map layout: pointy-top hexagons where odd rows (row % 2 === 1) shift right by +0.5 hex width.
 */
export function offsetToCube(col: number, row: number): CubeCoord {
  const q = col - ((row - (row & 1)) >> 1);
  const r = row;
  const s = -q - r;
  return { q, r, s };
}

export function cubeToOffset(q: number, r: number): HexCoord {
  const col = q + ((r - (r & 1)) >> 1);
  const row = r;
  return { col, row };
}

export function cubeDistance(a: CubeCoord, b: CubeCoord): number {
  return Math.max(Math.abs(a.q - b.q), Math.abs(a.r - b.r), Math.abs(a.s - b.s));
}

export function hexDistance(a: HexCoord, b: HexCoord): number {
  return cubeDistance(offsetToCube(a.col, a.row), offsetToCube(b.col, b.row));
}

export function isAdjacent(a: HexCoord, b: HexCoord): boolean {
  return hexDistance(a, b) === 1;
}

const EVEN_ROW_DELTAS: readonly (readonly [number, number])[] = [
  [1, 0], // E
  [0, 1], // SE
  [-1, 1], // SW
  [-1, 0], // W
  [-1, -1], // NW
  [0, -1], // NE
];

const ODD_ROW_DELTAS: readonly (readonly [number, number])[] = [
  [1, 0], // E
  [1, 1], // SE
  [0, 1], // SW
  [-1, 0], // W
  [0, -1], // NW
  [1, -1], // NE
];

export function getNeighborCoordsRaw(col: number, row: number): HexCoord[] {
  const deltas = (row & 1) === 1 ? ODD_ROW_DELTAS : EVEN_ROW_DELTAS;
  return deltas.map(([dc, dr]) => ({ col: col + dc, row: row + dr }));
}

export function getHex(map: HexMap, col: number, row: number): HexData | undefined {
  return map.hexes.get(hexKey(col, row));
}

export function isValidHex(map: HexMap, col: number, row: number): boolean {
  return map.hexes.has(hexKey(col, row));
}

export function getNeighborCoords(map: HexMap, col: number, row: number): HexCoord[] {
  return getNeighborCoordsRaw(col, row).filter((coord) =>
    map.hexes.has(hexKey(coord.col, coord.row)),
  );
}

export function getNeighborHexes(map: HexMap, col: number, row: number): HexData[] {
  const result: HexData[] = [];
  for (const coord of getNeighborCoordsRaw(col, row)) {
    const hex = map.hexes.get(hexKey(coord.col, coord.row));
    if (hex) {
      result.push(hex);
    }
  }
  return result;
}

export function hasTerrain(hex: HexData, feature: TerrainFeature): boolean {
  return hex.terrains.includes(feature);
}

export function isCastleHex(hex: HexData): boolean {
  return (
    hex.intrinsicDefense !== undefined &&
    hex.intrinsicDefense > 0 &&
    (hasTerrain(hex, 'castle') || hasTerrain(hex, 'port'))
  );
}
