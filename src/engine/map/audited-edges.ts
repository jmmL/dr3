import type { HexCoord } from '@/engine/types';

export type HexEdgePair = readonly [
  readonly [number, number],
  readonly [number, number],
];

/**
 * Produces a canonical undirected key for the shared edge between two adjacent hexes.
 */
export function canonicalEdgeKey(a: HexCoord, b: HexCoord): string {
  const firstFirst = a.col < b.col || (a.col === b.col && a.row <= b.row);
  const p1 = firstFirst ? a : b;
  const p2 = firstFirst ? b : a;
  return `${p1.col},${p1.row}|${p2.col},${p2.row}`;
}

function packEdgeKey(aCol: number, aRow: number, bCol: number, bRow: number): number {
  const firstFirst = aCol < bCol || (aCol === bCol && aRow <= bRow);
  const c1 = firstFirst ? aCol : bCol;
  const r1 = firstFirst ? aRow : bRow;
  const c2 = firstFirst ? bCol : aCol;
  const r2 = firstFirst ? bRow : aRow;
  return (((c1 << 6) | r1) << 12) | ((c2 << 6) | r2);
}

function buildEdgeSet(edges: readonly HexEdgePair[]): ReadonlySet<string> {
  const set = new Set<string>();
  for (const [a, b] of edges) {
    set.add(canonicalEdgeKey({ col: a[0], row: a[1] }, { col: b[0], row: b[1] }));
  }
  return set;
}

function buildEdgeIntSet(edges: readonly HexEdgePair[]): ReadonlySet<number> {
  const set = new Set<number>();
  for (const [a, b] of edges) {
    set.add(packEdgeKey(a[0], a[1], b[0], b[1]));
  }
  return set;
}

/**
 * Visually audited against public/assets/minaria-map.jpg (Rules 19.7.2, 19.8.3, 19.8.4):
 * Every all-sea and all-lake hexside between two non-pure-water hexes where land units
 * may NEVER move, attack, retreat, advance, or exert Zone of Siege across the water.
 */
export const AUDITED_BLOCKED_WATER_EDGES: readonly HexEdgePair[] = [
  // Hothior West Bay (Port Lork harbor / The Boom / Mivior bay)
  [[7, 19], [8, 19]],
  [[7, 19], [8, 20]],
  [[7, 20], [8, 20]],
  [[8, 18], [8, 19]],
  [[8, 18], [9, 18]],
  [[8, 17], [9, 18]],
  [[9, 17], [9, 18]],

  // Hothior–Shucassam Bay (mouth of The Deep)
  [[10, 20], [10, 21]],
  [[10, 20], [11, 20]],
  [[10, 19], [11, 20]],
  [[11, 19], [11, 20]],
  [[11, 19], [12, 20]],
  [[13, 18], [13, 19]],

  // Mivior Coast (Addat, Serpent Bay, Colist)
  [[3, 12], [3, 13]],
  [[4, 14], [4, 15]],
  [[3, 21], [4, 22]],
  [[4, 22], [5, 22]],
  [[4, 21], [5, 22]],

  // Rombune (Skull Isle west, Skull Isle strait, Parros Bay)
  [[3, 27], [4, 26]],
  [[3, 27], [4, 28]],
  [[6, 28], [7, 28]],
  [[6, 28], [6, 29]],
  [[5, 29], [6, 29]],
  [[5, 29], [6, 30]],
  [[5, 30], [6, 30]],
  [[9, 27], [10, 26]],
  [[10, 26], [10, 27]],
  [[10, 27], [11, 26]],
  [[10, 27], [11, 27]],

  // Sea of Zett (SW arm, center Bartertown channel, NE arm)
  [[19, 27], [20, 28]],
  [[20, 27], [20, 28]],
  [[20, 27], [21, 28]],
  [[20, 27], [21, 27]],
  [[21, 26], [21, 27]],
  [[21, 26], [22, 26]],
  [[21, 25], [22, 26]],
  [[21, 25], [22, 24]],
  [[23, 24], [23, 25]],
  [[25, 22], [26, 22]],
  [[25, 23], [26, 22]],
  [[27, 21], [28, 21]],
  [[27, 21], [28, 22]],
  [[27, 22], [28, 22]],
  [[27, 22], [27, 23]],
  [[28, 20], [28, 21]],
  [[28, 21], [29, 20]],
  [[29, 20], [29, 21]],

  // Lake Melting Star (Neuth)
  [[2, 7], [3, 6]],
  [[3, 6], [3, 7]],
  [[3, 6], [4, 6]],
  [[3, 7], [4, 6]],
  [[4, 6], [4, 7]],
  [[5, 5], [6, 6]],
  [[6, 5], [6, 6]],
  [[5, 7], [6, 6]],
  [[6, 6], [6, 7]],
  [[6, 6], [7, 6]],
  [[6, 7], [7, 6]],
  [[7, 6], [7, 7]],

  // Lake Carth (Muetar)
  [[17, 11], [18, 11]],
  [[17, 11], [18, 12]],
  [[18, 10], [18, 11]],
  [[18, 11], [19, 10]],
  [[18, 11], [18, 12]],
  [[18, 11], [19, 12]],
  [[18, 12], [19, 12]],
];

/**
 * Visually audited against public/assets/minaria-map.jpg (Rules 18.5.5, 19.8.2, 25.11.4.2):
 * All-land hexsides between two adjacent coastal/port hexes where fleets may NEVER cross.
 */
export const AUDITED_BLOCKED_LAND_EDGES_FOR_FLEETS: readonly HexEdgePair[] = [
  // Mivior
  [[3, 13], [4, 13]],
  [[4, 13], [5, 13]],
  [[5, 13], [6, 14]],
  [[5, 15], [6, 14]],
  [[4, 15], [5, 15]],
  [[4, 15], [5, 16]],
  [[5, 15], [5, 16]],
  [[4, 19], [5, 20]],
  [[4, 20], [5, 20]],
  [[4, 20], [4, 21]],
  [[3, 21], [4, 21]],

  // Hothior & Shucassam west
  [[8, 19], [9, 20]],
  [[10, 19], [10, 20]],
  [[10, 19], [11, 19]],
  [[10, 21], [11, 22]],
  [[11, 23], [12, 23]],

  // Rombune (Skull Isle & Parros moat/hills)
  [[5, 26], [5, 27]],
  [[9, 27], [10, 28]],
  [[10, 25], [11, 26]],
  [[10, 28], [11, 28]],
  [[10, 28], [10, 29]],
  [[10, 29], [11, 29]],
  [[10, 29], [11, 28]],
  [[11, 27], [12, 28]],
  [[11, 27], [11, 28]],
  [[11, 28], [12, 28]],
  [[11, 28], [11, 29]],
  [[11, 29], [12, 28]],

  // Sea of Zett & Bartertown
  [[24, 23], [25, 22]],
  [[27, 23], [28, 23]],
  [[28, 22], [28, 23]],
  [[23, 25], [23, 26]],
];

/**
 * Visually audited against public/assets/minaria-map.jpg (Rules 19.4.1–19.4.3):
 * Major-river crossing hexsides along The Deep from Lake Carth to the mouth.
 */
export const AUDITED_MAJOR_RIVER_CROSSING_EDGES: readonly HexEdgePair[] = [
  [[13, 19], [14, 18]],
  [[14, 17], [15, 18]],
  [[14, 18], [15, 18]],
  [[14, 18], [14, 19]],
  [[15, 17], [16, 17]],
  [[15, 17], [16, 18]],
  [[15, 17], [15, 18]],
  [[16, 16], [16, 17]],
  [[16, 17], [17, 16]],
  [[17, 15], [18, 16]],
  [[17, 16], [18, 16]],
  [[17, 16], [17, 17]],
  [[18, 13], [19, 13]],
  [[18, 13], [19, 12]],
  [[18, 15], [19, 15]],
  [[18, 15], [19, 16]],
  [[18, 15], [18, 16]],
  [[19, 13], [20, 14]],
  [[19, 13], [19, 14]],
  [[19, 14], [20, 14]],
  [[19, 14], [19, 15]],
];

export const BLOCKED_WATER_EDGE_SET: ReadonlySet<string> = buildEdgeSet(AUDITED_BLOCKED_WATER_EDGES);
export const BLOCKED_FLEET_LAND_EDGE_SET: ReadonlySet<string> = buildEdgeSet(
  AUDITED_BLOCKED_LAND_EDGES_FOR_FLEETS,
);
export const MAJOR_RIVER_EDGE_SET: ReadonlySet<string> = buildEdgeSet(
  AUDITED_MAJOR_RIVER_CROSSING_EDGES,
);

const BLOCKED_WATER_EDGE_INTS: ReadonlySet<number> = buildEdgeIntSet(AUDITED_BLOCKED_WATER_EDGES);
const BLOCKED_FLEET_LAND_EDGE_INTS: ReadonlySet<number> = buildEdgeIntSet(
  AUDITED_BLOCKED_LAND_EDGES_FOR_FLEETS,
);
const MAJOR_RIVER_EDGE_INTS: ReadonlySet<number> = buildEdgeIntSet(
  AUDITED_MAJOR_RIVER_CROSSING_EDGES,
);

export function isAuditedBlockedWaterEdge(a: HexCoord, b: HexCoord): boolean {
  return BLOCKED_WATER_EDGE_INTS.has(packEdgeKey(a.col, a.row, b.col, b.row));
}

export function isAuditedBlockedFleetLandEdge(a: HexCoord, b: HexCoord): boolean {
  return BLOCKED_FLEET_LAND_EDGE_INTS.has(packEdgeKey(a.col, a.row, b.col, b.row));
}

export function isAuditedMajorRiverEdge(a: HexCoord, b: HexCoord): boolean {
  return MAJOR_RIVER_EDGE_INTS.has(packEdgeKey(a.col, a.row, b.col, b.row));
}
