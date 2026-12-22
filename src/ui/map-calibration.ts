import type { HexCoord } from '@/engine/types';
import { getNeighborCoordsRaw } from '@/engine/map/hex-grid';

const SQRT3 = Math.sqrt(3);

export interface MapCalibration {
  readonly imagePath: string;
  readonly imageWidth: number;
  readonly imageHeight: number;
  /** Horizontal circumradius derived from full 35-hex width of the printed map */
  readonly radiusX: number;
  /** Vertical circumradius derived from full 31-row height of the printed map */
  readonly radiusY: number;
  /** Horizontal shear/rotation per canonical vertical unit (accounts for scan tilt) */
  readonly skewX: number;
  /** Vertical shear/rotation per canonical horizontal unit (accounts for scan tilt) */
  readonly skewY: number;
  /** Center X of hex (0, 0) in image pixels */
  readonly offsetX: number;
  /** Center Y of hex (0, 0) in image pixels */
  readonly offsetY: number;
}

/**
 * Odd-r pointy-top affine calibration for public/assets/minaria-map.jpg (2208x1680).
 * Even rows (A, C, ..., EE) have 35 hexes (cols 0..34); odd rows (B, D, ..., DD) shift right by +0.5 hexWidth (cols 0..33).
 */
export const MINARIA_MAP_CALIBRATION: MapCalibration = {
  imagePath: './assets/minaria-map.jpg',
  imageWidth: 2208,
  imageHeight: 1680,
  radiusX: 34.8925,
  radiusY: 34.8918,
  skewX: 0.1073,
  skewY: -0.0444,
  offsetX: 65.638,
  offsetY: 59.294,
};

function mapCanonicalToPixel(
  u: number,
  v: number,
  cal: MapCalibration,
): { readonly x: number; readonly y: number } {
  return {
    x: cal.offsetX + cal.radiusX * u + cal.skewX * v,
    y: cal.offsetY + cal.skewY * u + cal.radiusY * v,
  };
}

export function mapHexWidth(cal: MapCalibration = MINARIA_MAP_CALIBRATION): number {
  return SQRT3 * cal.radiusX;
}

export function mapRowHeight(cal: MapCalibration = MINARIA_MAP_CALIBRATION): number {
  return 1.5 * cal.radiusY;
}

export function mapHexCenter(
  col: number,
  row: number,
  cal: MapCalibration = MINARIA_MAP_CALIBRATION,
): { readonly x: number; readonly y: number } {
  const oddRowShift = (row & 1) === 1 ? 0.5 : 0;
  return mapCanonicalToPixel((col + oddRowShift) * SQRT3, row * 1.5, cal);
}

export function mapHexVertices(
  col: number,
  row: number,
  cal: MapCalibration = MINARIA_MAP_CALIBRATION,
): Array<{ readonly x: number; readonly y: number }> {
  const oddRowShift = (row & 1) === 1 ? 0.5 : 0;
  const u0 = (col + oddRowShift) * SQRT3;
  const v0 = row * 1.5;
  const verts: Array<{ readonly x: number; readonly y: number }> = [];
  for (let i = 0; i < 6; i += 1) {
    const angle = (Math.PI / 180) * (60 * i - 30);
    verts.push(mapCanonicalToPixel(u0 + Math.cos(angle), v0 + Math.sin(angle), cal));
  }
  return verts;
}

export function mapHexPolygonPoints(
  col: number,
  row: number,
  cal: MapCalibration = MINARIA_MAP_CALIBRATION,
): string {
  return mapHexVertices(col, row, cal)
    .map((v) => `${v.x.toFixed(2)},${v.y.toFixed(2)}`)
    .join(' ');
}

/**
 * Returns the pixel segment shared between two adjacent hexes `a` and `b`, or `null` if non-adjacent.
 */
export function mapHexSharedEdge(
  a: HexCoord,
  b: HexCoord,
  cal: MapCalibration = MINARIA_MAP_CALIBRATION,
): { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number } | null {
  const neighbors = getNeighborCoordsRaw(a.col, a.row);
  const dir = neighbors.findIndex((nb) => nb.col === b.col && nb.row === b.row);
  if (dir === -1) return null;
  const verts = mapHexVertices(a.col, a.row, cal);
  const p1 = verts[dir]!;
  const p2 = verts[(dir + 1) % 6]!;
  return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
}

export function rowIndexToLabel(row: number): string {
  if (row < 26) {
    return String.fromCharCode(65 + row);
  }
  const second = String.fromCharCode(65 + (row - 26));
  return `${second}${second}`;
}

export function formatHexLabel(col: number, row: number): string {
  return `${rowIndexToLabel(row)}${col + 1} (${col},${row})`;
}
