import type {
  Counter,
  CounterType,
  FactionId,
  GameState,
  HexCoord,
  HexData,
  HexMap,
  PlayerId,
  ReferenceCatalog,
} from '@/engine/types';
import { hexKey } from '@/engine/types';
import { getHex, getNeighborCoords, hasTerrain, isCastleHex } from './hex-grid';
import {
  isAuditedBlockedFleetLandEdge,
  isAuditedBlockedWaterEdge,
  isAuditedMajorRiverEdge,
} from './audited-edges';

export function isPureWaterHex(hex: HexData): boolean {
  const hasWater = hasTerrain(hex, 'sea') || hasTerrain(hex, 'lake');
  if (!hasWater) return false;
  return !hex.terrains.some(
    (t) =>
      t !== 'sea' &&
      t !== 'lake' &&
      t !== 'scenic',
  );
}

export const ISLE_OF_FRIGHT_COORD: HexCoord = { col: 2, row: 24 };

export function hasFriendlyCastawayAtHex(
  state: Pick<GameState, 'counters'>,
  playerId: PlayerId,
  coord: HexCoord,
): boolean {
  return Object.values(state.counters).some(
    (c) =>
      c.location.kind === 'castaway' &&
      c.location.col === coord.col &&
      c.location.row === coord.row &&
      c.ownerPlayerId === playerId,
  );
}

/**
 * Rule 20.3.1: Non-castle ports Bartertown and Freeport are seaports on the printed Minaria map
 * (with anchor icons) even though hexmap.json omits the 'port' terrain tag on their entries.
 */
export function isPortHex(hex: HexData): boolean {
  return hasTerrain(hex, 'port') || hex.name === 'Bartertown' || hex.name === 'Freeport';
}

export function isSeaAccessibleHex(
  hex: HexData,
  state: Pick<GameState, 'castles'> & { readonly counters?: GameState['counters'] },
  playerId: PlayerId,
): boolean {
  if (hex.name === 'Isle of Fright') {
    return Boolean(state.counters && hasFriendlyCastawayAtHex({ counters: state.counters }, playerId, hex));
  }
  if (hasTerrain(hex, 'sea') || hasTerrain(hex, 'seashore')) {
    return true;
  }
  if (isPortHex(hex)) {
    if (!hex.cityId) return true;
    const castle = state.castles[hex.cityId];
    if (!castle) return true;
    // Friendly port (controlled by player, or plundered castle, or unoccupied friendly)
    return castle.plundered || castle.controlledByPlayerId === playerId;
  }
  return false;
}

export function isLandPassableHex(hex: HexData): boolean {
  if (isPureWaterHex(hex)) return false;
  return true;
}

/**
 * Checks Rule 19.4.3 / 19.7.3 / 19.8.4: whether two adjacent coastal/major-river hexes share
 * a common land neighbor (not sea, lake, or major_river).
 */
export function hasCommonDryNeighbor(map: HexMap, a: HexCoord, b: HexCoord): boolean {
  const neighborsA = new Set(getNeighborCoords(map, a.col, a.row).map((c) => hexKey(c.col, c.row)));
  for (const nb of getNeighborCoords(map, b.col, b.row)) {
    const key = hexKey(nb.col, nb.row);
    if (!neighborsA.has(key)) continue;
    const hex = getHex(map, nb.col, nb.row);
    if (!hex) continue;
    if (!hasTerrain(hex, 'sea') && !hasTerrain(hex, 'lake') && !hasTerrain(hex, 'major_river')) {
      return true;
    }
  }
  return false;
}

export function isMajorRiverCrossing(_map: HexMap, from: HexData, to: HexData): boolean {
  return isAuditedMajorRiverEdge(from, to);
}

export function isCoastalHex(hex: HexData): boolean {
  return hasTerrain(hex, 'seashore') || isPortHex(hex);
}

export function isWaterBoundaryBlockedForLand(map: HexMap, from: HexData, to: HexData): boolean {
  if (isAuditedBlockedWaterEdge(from, to)) {
    return true;
  }
  // Rule 19.8.4 fallback: land units moving between two coastal (seashore/port) hexes cross an all-sea
  // hexside unless both hexes share a mutual neighbor that is neither sea, lake, nor major_river.
  if (isCoastalHex(from) && isCoastalHex(to)) {
    if (!hasCommonDryNeighbor(map, from, to)) {
      return true;
    }
  }
  // Rule 19.7.3 fallback: same rule for all-lake hexsides between lakeshore hexes.
  if (hasTerrain(from, 'lakeshore') && hasTerrain(to, 'lakeshore')) {
    if (!hasCommonDryNeighbor(map, from, to)) {
      return true;
    }
  }
  return false;
}

/**
 * Rules 18.5.5, 19.8.2, 25.11.4.2: Fleets cannot cross all-land hexsides.
 */
export function isLandBoundaryBlockedForFleet(_map: HexMap, from: HexData, to: HexData): boolean {
  if (isAuditedBlockedFleetLandEdge(from, to)) {
    return true;
  }
  const fromSeaOrCoast =
    hasTerrain(from, 'sea') || isCoastalHex(from) || from.name === 'Isle of Fright';
  const toSeaOrCoast =
    hasTerrain(to, 'sea') || isCoastalHex(to) || to.name === 'Isle of Fright';
  return !fromSeaOrCoast || !toSeaOrCoast;
}

export function isIntactNonFriendlyCastle(
  hex: HexData,
  state: Pick<GameState, 'castles'>,
  playerId: PlayerId,
): boolean {
  if (!isCastleHex(hex) || !hex.cityId) return false;
  const castle = state.castles[hex.cityId];
  return Boolean(castle && !castle.plundered && castle.controlledByPlayerId !== playerId);
}

/**
 * Unified combat/siege hexside legality check (Rules 17.11, 25.11.4).
 */
export function canUnitCrossHexsideForCombat(
  map: HexMap,
  state: Pick<GameState, 'castles'>,
  unitType: CounterType,
  fromHex: HexData,
  toHex: HexData,
  playerId: PlayerId,
): boolean {
  if (unitType === 'fleet') {
    if (isLandBoundaryBlockedForFleet(map, fromHex, toHex)) return false;
    return isSeaAccessibleHex(toHex, state, playerId) || isCoastalHex(toHex);
  }
  if (unitType === 'army' || unitType === 'monarch') {
    return isLandPassableHex(toHex) && !isWaterBoundaryBlockedForLand(map, fromHex, toHex);
  }
  return false;
}

/**
 * Unified retreat/advance hexside legality check (Rules 18.5.5, 19.13.1, 25.2, 25.13).
 */
export function canUnitRetreatAcrossHexside(
  map: HexMap,
  state: Pick<GameState, 'castles'>,
  unitType: CounterType,
  fromHex: HexData,
  toHex: HexData,
  playerId: PlayerId,
): boolean {
  if (unitType === 'fleet') {
    return isSeaAccessibleHex(toHex, state, playerId) && !isLandBoundaryBlockedForFleet(map, fromHex, toHex);
  }
  if (unitType === 'army' || unitType === 'monarch') {
    return (
      isLandPassableHex(toHex) &&
      !isWaterBoundaryBlockedForLand(map, fromHex, toHex) &&
      !isIntactNonFriendlyCastle(toHex, state, playerId)
    );
  }
  return false;
}

export interface StepCostResult {
  readonly passable: boolean;
  readonly cost: number;
  readonly mustStop: boolean;
  readonly reason?: string;
}

export interface TerrainCostTerm {
  readonly label: string;
  readonly cost: number;
  readonly note?: string;
}

export interface StepCostBreakdown {
  readonly from: HexCoord;
  readonly to: HexCoord;
  readonly totalCost: number;
  readonly mustStop: boolean;
  readonly homeCountryBonus: boolean;
  readonly usedMinimumMove: boolean;
  readonly terms: readonly TerrainCostTerm[];
}

export interface MapEdgeAuditEntry {
  readonly from: HexCoord;
  readonly to: HexCoord;
}

export interface MapEdgeAuditReport {
  readonly blockedCoastalWaterEdges: readonly MapEdgeAuditEntry[];
  readonly blockedFleetLandEdges: readonly MapEdgeAuditEntry[];
  readonly landWaterBoundaryEdges: readonly MapEdgeAuditEntry[];
  readonly majorRiverEdges: readonly MapEdgeAuditEntry[];
  readonly stats: {
    readonly totalHexes: number;
    readonly totalEdges: number;
    readonly pureWaterHexes: number;
    readonly coastalHexes: number;
    readonly lakeshoreHexes: number;
    readonly majorRiverHexes: number;
    readonly castleHexes: number;
    readonly blockedCoastalWaterCount: number;
    readonly blockedFleetLandCount: number;
    readonly landWaterBoundaryCount: number;
    readonly majorRiverCount: number;
  };
}

/**
 * Computes terrain entry cost, stop flag, and explicit cost term breakdown for moving
 * `from` -> `to` for a single counter (or leader-assisted stack).
 */
export function explainTerrainStepCost(
  catalog: ReferenceCatalog,
  state: Pick<GameState, 'counters' | 'castles'>,
  counter: Counter,
  from: HexData,
  to: HexData,
  playerId: PlayerId,
  atStartOfMove: boolean,
  leaderAbilities?: readonly string[],
  leaderHomeFactionId?: FactionId,
): StepCostResult & { readonly breakdown?: StepCostBreakdown } {
  const fromCoord: HexCoord = { col: from.col, row: from.row };
  const toCoord: HexCoord = { col: to.col, row: to.row };

  // Fleets (Rule 21 & 27.8)
  if (counter.type === 'fleet') {
    if (to.name === 'Isle of Fright' && !hasFriendlyCastawayAtHex(state, playerId, to)) {
      return {
        passable: false,
        cost: Infinity,
        mustStop: false,
        reason: 'Fleets may only enter Isle of Fright to rescue a friendly castaway.',
      };
    }
    if (!isSeaAccessibleHex(to, state, playerId)) {
      return { passable: false, cost: Infinity, mustStop: false, reason: 'Fleets can only move through sea, seashore, or friendly ports.' };
    }
    if (isLandBoundaryBlockedForFleet(catalog.map, from, to)) {
      return { passable: false, cost: Infinity, mustStop: false, reason: 'Fleets cannot cross all-land hexsides.' };
    }
    return {
      passable: true,
      cost: 1,
      mustStop: false,
      breakdown: {
        from: fromCoord,
        to: toCoord,
        totalCost: 1,
        mustStop: false,
        homeCountryBonus: false,
        usedMinimumMove: false,
        terms: [
          {
            label:
              to.name === 'Isle of Fright'
                ? 'Isle of Fright (Rescue)'
                : isPortHex(to)
                  ? 'Friendly Port'
                  : 'Sea / Seashore',
            cost: 1,
          },
        ],
      },
    };
  }

  // Land units (monarch / army)
  if (!isLandPassableHex(to)) {
    return { passable: false, cost: Infinity, mustStop: false, reason: 'Land units cannot enter open water.' };
  }
  if (isWaterBoundaryBlockedForLand(catalog.map, from, to)) {
    return { passable: false, cost: Infinity, mustStop: false, reason: 'Land units cannot cross all-sea or all-lake hexsides.' };
  }

  // Intact enemy/neutral castles cannot be entered by non-owning units (Rule 17.5.3 / 19.13.1)
  if (isCastleHex(to) && to.cityId) {
    const castle = state.castles[to.cityId];
    if (castle && !castle.plundered && castle.controlledByPlayerId !== playerId) {
      return {
        passable: false,
        cost: Infinity,
        mustStop: false,
        reason: `Cannot enter intact non-friendly castle ${castle.name} without a siege.`,
      };
    }
  }

  // Major river crossing (Rule 19.4.1-19.4.3): must start movement phase in river hex & pay +2 penalty cumulatively
  let majorRiverPenalty = 0;
  if (isMajorRiverCrossing(catalog.map, from, to)) {
    if (!atStartOfMove) {
      return {
        passable: false,
        cost: Infinity,
        mustStop: false,
        reason: 'Crossing a major river requires starting the movement phase in that hex.',
      };
    }
    majorRiverPenalty = 2;
  }

  // Home kingdom terrain bonus (Rule 6.3 & 26.3.2): monarchs, regulars, and leader-escorted units
  // gain forest_walking & mountaineer in the monarch's home country.
  const ownHomeCountry =
    !counter.isMercenary &&
    counter.factionId !== 'mercenary' &&
    to.kingdom === (counter.factionId as FactionId);
  const inheritedLeaderHomeCountry =
    leaderHomeFactionId !== undefined && to.kingdom === leaderHomeFactionId;
  const inHomeCountry = ownHomeCountry || inheritedLeaderHomeCountry;
  const homeCountryNote =
    inheritedLeaderHomeCountry && !ownHomeCountry
      ? 'Leader home country (Rule 26.3.2)'
      : 'Home country (Rule 6.3)';

  const abilities = new Set<string>(leaderAbilities ?? counter.abilities);
  const hasForestWalk = inHomeCountry || abilities.has('forest_walking');
  const hasMountaineer = inHomeCountry || abilities.has('mountaineer');

  // Cumulative terrain costs (Rule 19.17)
  let totalCost = 0;
  let mustStop = false;
  const terms: TerrainCostTerm[] = [];

  if (hasTerrain(to, 'forest')) {
    const c = hasForestWalk ? 1 : 2;
    totalCost += c;
    terms.push({
      label: 'Forest',
      cost: c,
      ...(inHomeCountry
        ? { note: homeCountryNote }
        : abilities.has('forest_walking')
          ? { note: 'Forest Walking' }
          : {}),
    });
  }
  if (hasTerrain(to, 'hill')) {
    const c = hasMountaineer ? 1 : 2;
    totalCost += c;
    terms.push({
      label: 'Hill',
      cost: c,
      ...(inHomeCountry
        ? { note: homeCountryNote }
        : abilities.has('mountaineer')
          ? { note: 'Mountaineer' }
          : {}),
    });
  }
  if (hasTerrain(to, 'mountain')) {
    totalCost += 3;
    if (!hasMountaineer) {
      mustStop = true;
    }
    terms.push({
      label: 'Mountain',
      cost: 3,
      note: hasMountaineer
        ? ownHomeCountry
          ? 'Home country (no stop)'
          : inheritedLeaderHomeCountry
            ? 'Leader home country (no stop)'
            : 'Mountaineer (no stop)'
        : 'Must stop',
    });
  }
  if (hasTerrain(to, 'mountain_pass')) {
    totalCost += 2;
    terms.push({ label: 'Mountain Pass', cost: 2 });
  }
  if (hasTerrain(to, 'swamp')) {
    totalCost += 2;
    terms.push({ label: 'Swamp', cost: 2 });
  }
  if (hasTerrain(to, 'minor_river')) {
    totalCost += 2;
    terms.push({ label: 'Minor River', cost: 2 });
  }

  if (majorRiverPenalty > 0) {
    terms.push({ label: 'Major River Crossing', cost: majorRiverPenalty, note: 'Rule 19.4' });
  }

  if (totalCost === 0) {
    if (majorRiverPenalty > 0) {
      totalCost = majorRiverPenalty;
    } else {
      totalCost = 1;
      terms.push({ label: 'Clear / Open', cost: 1 });
    }
  } else {
    totalCost += majorRiverPenalty;
  }

  return {
    passable: true,
    cost: totalCost,
    mustStop,
    breakdown: {
      from: fromCoord,
      to: toCoord,
      totalCost,
      mustStop,
      homeCountryBonus: inHomeCountry && (hasTerrain(to, 'forest') || hasTerrain(to, 'hill') || hasTerrain(to, 'mountain')),
      usedMinimumMove: false,
      terms,
    },
  };
}

/**
 * Computes terrain entry cost & stop flag for moving from `from` -> `to` for a single counter
 * (or leader-assisted stack where `effectiveAbilities` reflect the moving unit/leader).
 */
export function computeTerrainStepCost(
  catalog: ReferenceCatalog,
  state: Pick<GameState, 'counters' | 'castles'>,
  counter: Counter,
  from: HexData,
  to: HexData,
  playerId: PlayerId,
  atStartOfMove: boolean,
  leaderAbilities?: readonly string[],
  leaderHomeFactionId?: FactionId,
): StepCostResult {
  if (counter.type === 'fleet') {
    if (to.name === 'Isle of Fright' && !hasFriendlyCastawayAtHex(state, playerId, to)) {
      return {
        passable: false,
        cost: Infinity,
        mustStop: false,
        reason: 'Fleets may only enter Isle of Fright to rescue a friendly castaway.',
      };
    }
    if (!isSeaAccessibleHex(to, state, playerId)) {
      return {
        passable: false,
        cost: Infinity,
        mustStop: false,
        reason: 'Fleets can only move through sea, seashore, or friendly ports.',
      };
    }
    if (isLandBoundaryBlockedForFleet(catalog.map, from, to)) {
      return {
        passable: false,
        cost: Infinity,
        mustStop: false,
        reason: 'Fleets cannot cross all-land hexsides.',
      };
    }
    return { passable: true, cost: 1, mustStop: false };
  }

  if (!isLandPassableHex(to)) {
    return { passable: false, cost: Infinity, mustStop: false, reason: 'Land units cannot enter open water.' };
  }
  if (isWaterBoundaryBlockedForLand(catalog.map, from, to)) {
    return {
      passable: false,
      cost: Infinity,
      mustStop: false,
      reason: 'Land units cannot cross all-sea or all-lake hexsides.',
    };
  }

  if (isCastleHex(to) && to.cityId) {
    const castle = state.castles[to.cityId];
    if (castle && !castle.plundered && castle.controlledByPlayerId !== playerId) {
      return {
        passable: false,
        cost: Infinity,
        mustStop: false,
        reason: `Cannot enter intact non-friendly castle ${castle.name} without a siege.`,
      };
    }
  }

  let majorRiverPenalty = 0;
  if (isMajorRiverCrossing(catalog.map, from, to)) {
    if (!atStartOfMove) {
      return {
        passable: false,
        cost: Infinity,
        mustStop: false,
        reason: 'Crossing a major river requires starting the movement phase in that hex.',
      };
    }
    majorRiverPenalty = 2;
  }

  const ownHomeCountry =
    !counter.isMercenary &&
    counter.factionId !== 'mercenary' &&
    to.kingdom === (counter.factionId as FactionId);
  const inheritedLeaderHomeCountry =
    leaderHomeFactionId !== undefined && to.kingdom === leaderHomeFactionId;
  const inHomeCountry = ownHomeCountry || inheritedLeaderHomeCountry;

  const abilities = leaderAbilities ?? counter.abilities;
  const hasForestWalk = inHomeCountry || abilities.includes('forest_walking');
  const hasMountaineer = inHomeCountry || abilities.includes('mountaineer');

  let totalCost = 0;
  let mustStop = false;

  if (hasTerrain(to, 'forest')) {
    totalCost += hasForestWalk ? 1 : 2;
  }
  if (hasTerrain(to, 'hill')) {
    totalCost += hasMountaineer ? 1 : 2;
  }
  if (hasTerrain(to, 'mountain')) {
    totalCost += 3;
    if (!hasMountaineer) {
      mustStop = true;
    }
  }
  if (hasTerrain(to, 'mountain_pass')) {
    totalCost += 2;
  }
  if (hasTerrain(to, 'swamp')) {
    totalCost += 2;
  }
  if (hasTerrain(to, 'minor_river')) {
    totalCost += 2;
  }

  if (totalCost === 0) {
    totalCost = majorRiverPenalty > 0 ? majorRiverPenalty : 1;
  } else {
    totalCost += majorRiverPenalty;
  }

  return { passable: true, cost: totalCost, mustStop };
}

/**
 * Scans every undirected hexside across Minaria to produce an auditable list of
 * blocked coastal/lake water edges, land/open-water boundaries, and major-river crossings.
 */
export function computeMapEdgeAudit(map: HexMap): MapEdgeAuditReport {
  const blockedCoastalWaterEdges: MapEdgeAuditEntry[] = [];
  const blockedFleetLandEdges: MapEdgeAuditEntry[] = [];
  const landWaterBoundaryEdges: MapEdgeAuditEntry[] = [];
  const majorRiverEdges: MapEdgeAuditEntry[] = [];

  let totalEdges = 0;
  let pureWaterHexes = 0;
  let coastalHexes = 0;
  let lakeshoreHexes = 0;
  let majorRiverHexes = 0;
  let castleHexes = 0;

  for (const hexA of map.hexList) {
    if (isPureWaterHex(hexA)) pureWaterHexes += 1;
    if (isCoastalHex(hexA)) coastalHexes += 1;
    if (hasTerrain(hexA, 'lakeshore')) lakeshoreHexes += 1;
    if (hasTerrain(hexA, 'major_river')) majorRiverHexes += 1;
    if (isCastleHex(hexA)) castleHexes += 1;

    const keyA = hexKey(hexA.col, hexA.row);
    for (const nb of getNeighborCoords(map, hexA.col, hexA.row)) {
      const keyB = hexKey(nb.col, nb.row);
      if (keyA >= keyB) continue;
      const hexB = getHex(map, nb.col, nb.row);
      if (!hexB) continue;

      totalEdges += 1;
      const entry: MapEdgeAuditEntry = {
        from: { col: hexA.col, row: hexA.row },
        to: { col: hexB.col, row: hexB.row },
      };

      const isBlockedCoastal = isWaterBoundaryBlockedForLand(map, hexA, hexB);
      const isBlockedFleetLand =
        isCoastalHex(hexA) && isCoastalHex(hexB) && isAuditedBlockedFleetLandEdge(hexA, hexB);
      const isLandWater = isPureWaterHex(hexA) !== isPureWaterHex(hexB);

      if (isBlockedCoastal) {
        blockedCoastalWaterEdges.push(entry);
      } else if (isLandWater) {
        landWaterBoundaryEdges.push(entry);
      } else if (isMajorRiverCrossing(map, hexA, hexB)) {
        majorRiverEdges.push(entry);
      }

      if (isBlockedFleetLand) {
        blockedFleetLandEdges.push(entry);
      }
    }
  }

  return {
    blockedCoastalWaterEdges,
    blockedFleetLandEdges,
    landWaterBoundaryEdges,
    majorRiverEdges,
    stats: {
      totalHexes: map.hexList.length,
      totalEdges,
      pureWaterHexes,
      coastalHexes,
      lakeshoreHexes,
      majorRiverHexes,
      castleHexes,
      blockedCoastalWaterCount: blockedCoastalWaterEdges.length,
      blockedFleetLandCount: blockedFleetLandEdges.length,
      landWaterBoundaryCount: landWaterBoundaryEdges.length,
      majorRiverCount: majorRiverEdges.length,
    },
  };
}
