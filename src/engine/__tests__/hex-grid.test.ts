import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import {
  cubeToOffset,
  getHex,
  getNeighborCoords,
  getNeighborHexes,
  hexDistance,
  isAdjacent,
  offsetToCube,
} from '@/engine/map/hex-grid';
import { ZORN_EXAMPLE_DEPLOYMENT } from '@/engine/rules/deployment';
import {
  MINARIA_MAP_CALIBRATION,
  formatHexLabel,
  mapHexCenter,
  mapHexPolygonPoints,
  mapHexVertices,
} from '@/ui/map-calibration';

describe('Odd-r pointy-top hex grid', () => {
  const catalog = loadReferenceCatalog();

  it('round-trips offset <-> cube coordinates for all 1,070 map hexes', () => {
    expect(catalog.map.hexList.length).toBe(1070);
    for (const hex of catalog.map.hexList) {
      const cube = offsetToCube(hex.col, hex.row);
      expect(cube.q + cube.r + cube.s).toBe(0);
      const back = cubeToOffset(cube.q, cube.r);
      expect(back).toEqual({ col: hex.col, row: hex.row });
    }
  });

  it('matches printed Minaria neighbors for odd row (2,1) Aws Noir and even row (4,4)', () => {
    const awsNeighbors = getNeighborCoords(catalog.map, 2, 1);
    expect(awsNeighbors).toHaveLength(6);
    expect(awsNeighbors).toEqual(
      expect.arrayContaining([
        { col: 1, row: 1 },
        { col: 3, row: 1 },
        { col: 2, row: 0 },
        { col: 3, row: 0 },
        { col: 2, row: 2 },
        { col: 3, row: 2 },
      ]),
    );

    // Every neighbor relationship must be symmetric and distance === 1
    for (const n of getNeighborHexes(catalog.map, 4, 4)) {
      expect(isAdjacent({ col: 4, row: 4 }, { col: n.col, row: n.row })).toBe(true);
      expect(hexDistance({ col: 4, row: 4 }, { col: n.col, row: n.row })).toBe(1);
    }
  });

  it('verifies DR3 Rule 30.2.1.7 Zorn example deployment has zero adjacent pairs under odd-r', () => {
    for (let i = 0; i < ZORN_EXAMPLE_DEPLOYMENT.length; i += 1) {
      for (let j = i + 1; j < ZORN_EXAMPLE_DEPLOYMENT.length; j += 1) {
        const a = ZORN_EXAMPLE_DEPLOYMENT[i]!;
        const b = ZORN_EXAMPLE_DEPLOYMENT[j]!;
        expect(isAdjacent(a, b)).toBe(false);
      }
    }
  });

  it('renders regular pointy-top polygon coordinates within image bounds', () => {
    const tl = mapHexCenter(0, 0);
    const br = mapHexCenter(34, 30);
    expect(tl.x).toBeCloseTo(65.638, 2);
    expect(tl.y).toBeCloseTo(59.294, 2);
    // Affine calibration keeps SE corner (34,30) locked to printed minaria-map.jpg hex grid
    expect(br.x).toBeCloseTo(2125.3, 0);
    expect(br.y).toBeCloseTo(1626.8, 0);
    for (const hex of catalog.map.hexList) {
      const center = mapHexCenter(hex.col, hex.row);
      expect(center.x).toBeGreaterThan(0);
      expect(center.y).toBeGreaterThan(0);
      expect(center.x).toBeLessThan(MINARIA_MAP_CALIBRATION.imageWidth);
      expect(center.y).toBeLessThan(MINARIA_MAP_CALIBRATION.imageHeight);
      for (const v of mapHexVertices(hex.col, hex.row)) {
        expect(v.x).toBeGreaterThan(0);
        expect(v.y).toBeGreaterThan(0);
        expect(v.x).toBeLessThan(MINARIA_MAP_CALIBRATION.imageWidth);
        expect(v.y).toBeLessThan(MINARIA_MAP_CALIBRATION.imageHeight);
      }
    }
    // Odd row shifts right by +0.5 hexWidth relative to even row
    expect(mapHexCenter(0, 1).x).toBeGreaterThan(mapHexCenter(0, 0).x);
    expect(mapHexPolygonPoints(9, 17).split(' ')).toHaveLength(6);
    expect(formatHexLabel(0, 0)).toBe('A1 (0,0)');
    expect(formatHexLabel(34, 30)).toBe('EE35 (34,30)');
    expect(getHex(catalog.map, 9, 17)?.name).toBe('Port Lork');
  });
});
