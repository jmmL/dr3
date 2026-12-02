import type {
  Counter,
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

export function isSeaAccessibleHex(
  hex: HexData,
  state: GameState,
  playerId: PlayerId,
): boolean {
  if (hasTerrain(hex, 'sea') || hasTerrain(hex, 'seashore')) {
    return true;
  }
  if (hasTerrain(hex, 'port')) {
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

export function isMajorRiverCrossing(map: HexMap, from: HexData, to: HexData): boolean {
  if (!hasTerrain(from, 'major_river') || !hasTerrain(to, 'major_river')) {
    return false;
  }
  return !hasCommonDryNeighbor(map, from, to);
}

export function isWaterBoundaryBlockedForLand(map: HexMap, from: HexData, to: HexData): boolean {
  if (hasTerrain(from, 'seashore') && hasTerrain(to, 'seashore')) {
    if (!hasCommonDryNeighbor(map, from, to)) {
      // Allow moving along a peninsula/island coast if neither hex is separated by open water;
      // Rule 19.8.4: if no mutual dry neighbor, check whether any mutual neighbor is non-sea land
      const nA = new Set(getNeighborCoords(map, from.col, from.row).map((c) => hexKey(c.col, c.row)));
      let hasAnyLandBridge = false;
      for (const nb of getNeighborCoords(map, to.col, to.row)) {
        if (!nA.has(hexKey(nb.col, nb.row))) continue;
        const h = getHex(map, nb.col, nb.row);
        if (h && !isPureWaterHex(h)) {
          hasAnyLandBridge = true;
          break;
        }
      }
      if (!hasAnyLandBridge) return true;
    }
  }
  if (hasTerrain(from, 'lakeshore') && hasTerrain(to, 'lakeshore')) {
    if (!hasCommonDryNeighbor(map, from, to)) {
      const nA = new Set(getNeighborCoords(map, from.col, from.row).map((c) => hexKey(c.col, c.row)));
      let hasAnyLandBridge = false;
      for (const nb of getNeighborCoords(map, to.col, to.row)) {
        if (!nA.has(hexKey(nb.col, nb.row))) continue;
        const h = getHex(map, nb.col, nb.row);
        if (h && !isPureWaterHex(h)) {
          hasAnyLandBridge = true;
          break;
        }
      }
      if (!hasAnyLandBridge) return true;
    }
  }
  return false;
}

export interface StepCostResult {
  readonly passable: boolean;
  readonly cost: number;
  readonly mustStop: boolean;
  readonly reason?: string;
}

/**
 * Computes terrain entry cost & stop flag for moving from `from` -> `to` for a single counter
 * (or leader-assisted stack where `effectiveAbilities` reflect the moving unit/leader).
 */
export function computeTerrainStepCost(
  catalog: ReferenceCatalog,
  state: GameState,
  counter: Counter,
  from: HexData,
  to: HexData,
  playerId: PlayerId,
  atStartOfMove: boolean,
  leaderAbilities?: readonly string[],
): StepCostResult {
  // Fleets (Rule 21)
  if (counter.type === 'fleet') {
    if (!isSeaAccessibleHex(to, state, playerId)) {
      return { passable: false, cost: Infinity, mustStop: false, reason: 'Fleets can only move through sea, seashore, or friendly ports.' };
    }
    if (to.name === 'Isle of Fright') {
      const hasCastaway = Object.values(state.counters).some(
        (c) => c.location.kind === 'castaway' && c.location.col === to.col && c.location.row === to.row,
      );
      if (!hasCastaway) {
        return { passable: false, cost: Infinity, mustStop: false, reason: 'Fleets may only enter Isle of Fright to rescue a castaway.' };
      }
    }
    return { passable: true, cost: 1, mustStop: false };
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

  // Major river crossing (Rule 19.4.1-19.4.3)
  if (isMajorRiverCrossing(catalog.map, from, to)) {
    if (!atStartOfMove) {
      return {
        passable: false,
        cost: Infinity,
        mustStop: false,
        reason: 'Crossing a major river requires starting the movement phase in that hex.',
      };
    }
    return { passable: true, cost: 2, mustStop: false };
  }

  // Home kingdom terrain bonus (Rule 6.3): monarchs & regulars have both forest_walking & mountaineer in home country
  const inHomeCountry =
    !counter.isMercenary &&
    counter.factionId !== 'mercenary' &&
    to.kingdom === (counter.factionId as FactionId);

  const abilities = new Set<string>(leaderAbilities ?? counter.abilities);
  const hasForestWalk = inHomeCountry || abilities.has('forest_walking');
  const hasMountaineer = inHomeCountry || abilities.has('mountaineer');

  // Cumulative terrain costs (Rule 19.17)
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
    totalCost = 1;
  }

  return { passable: true, cost: totalCost, mustStop };
}
