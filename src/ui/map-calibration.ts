const SQRT3 = Math.sqrt(3);

export interface MapCalibration {
  readonly imagePath: string;
  readonly imageWidth: number;
  readonly imageHeight: number;
  /** Horizontal circumradius derived from full 35-hex width of minaria-map-hires.jpg */
  readonly radiusX: number;
  /** Vertical circumradius derived from full 31-row height of minaria-map-hires.jpg */
  readonly radiusY: number;
  /** Center X of hex (0, 0) in image pixels */
  readonly offsetX: number;
  /** Center Y of hex (0, 0) in image pixels */
  readonly offsetY: number;
}

/**
 * Odd-r pointy-top calibration for public/assets/minaria-map-hires.jpg (1841x1403).
 * Even rows (A, C, ..., EE) have 35 hexes (cols 0..34); odd rows (B, D, ..., DD) shift right by +0.5 hexWidth (cols 0..33).
 */
export const MINARIA_MAP_CALIBRATION: MapCalibration = {
  imagePath: './assets/minaria-map-hires.jpg',
  imageWidth: 1841,
  imageHeight: 1403,
  radiusX: 29.49,
  radiusY: 29.55,
  offsetX: 46.5,
  offsetY: 36.5,
};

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
  return {
    x: cal.offsetX + (col + oddRowShift) * mapHexWidth(cal),
    y: cal.offsetY + row * mapRowHeight(cal),
  };
}

export function mapHexPolygonPoints(
  col: number,
  row: number,
  cal: MapCalibration = MINARIA_MAP_CALIBRATION,
): string {
  const center = mapHexCenter(col, row, cal);
  const points: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const angle = (Math.PI / 180) * (60 * i - 30);
    const x = center.x + cal.radiusX * Math.cos(angle);
    const y = center.y + cal.radiusY * Math.sin(angle);
    points.push(`${x.toFixed(2)},${y.toFixed(2)}`);
  }
  return points.join(' ');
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
