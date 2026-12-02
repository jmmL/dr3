import type {
  DomainResult,
  GameState,
  HexCoord,
  PendingDecision,
  PlayerId,
  ReferenceCatalog,
} from '@/engine/types';
import { fail, ok, sameHex } from '@/engine/types';
import { getHex, hasTerrain, isAdjacent } from '@/engine/map/hex-grid';

/**
 * Canonical valid example deployment from DR3 Rule 30.2.1.7.
 * All 8 hexes are Zorn mountains/passes and mutually non-adjacent under odd-r coordinates.
 */
export const ZORN_EXAMPLE_DEPLOYMENT: readonly HexCoord[] = [
  { col: 21, row: 7 },
  { col: 20, row: 6 },
  { col: 21, row: 5 },
  { col: 20, row: 4 },
  { col: 18, row: 4 },
  { col: 18, row: 7 },
  { col: 18, row: 0 },
  { col: 19, row: 1 },
];

export function isZornMountainOrPass(catalog: ReferenceCatalog, coord: HexCoord): boolean {
  const hex = getHex(catalog.map, coord.col, coord.row);
  if (!hex) return false;
  if (hex.kingdom !== 'zorn') return false;
  return hasTerrain(hex, 'mountain') || hasTerrain(hex, 'mountain_pass');
}

export function listAllZornNithmereHexes(catalog: ReferenceCatalog): HexCoord[] {
  const result: HexCoord[] = [];
  for (const hex of catalog.map.hexList) {
    if (
      hex.kingdom === 'zorn' &&
      (hasTerrain(hex, 'mountain') || hasTerrain(hex, 'mountain_pass'))
    ) {
      result.push({ col: hex.col, row: hex.row });
    }
  }
  return result;
}

/**
 * Given already-placed Nithmere hexes, return all hexes still legal for the next Nithmere counter
 * per DR3 Rule 30.2.1: mountain or pass in Zorn, max 1 per hex, no two adjacent.
 */
export function listLegalZornPlacementHexes(
  catalog: ReferenceCatalog,
  placedHexes: readonly HexCoord[],
): HexCoord[] {
  return listAllZornNithmereHexes(catalog).filter((candidate) => {
    for (const existing of placedHexes) {
      if (sameHex(candidate, existing) || isAdjacent(candidate, existing)) {
        return false;
      }
    }
    return true;
  });
}

/**
 * Deterministic backtracking solver that finishes a partial Zorn placement
 * (or returns the canonical example when starting from empty).
 */
export function computeRemainingZornHexes(
  catalog: ReferenceCatalog,
  placedHexes: readonly HexCoord[],
  neededCount: number,
): HexCoord[] | null {
  if (neededCount <= 0) {
    return [];
  }
  if (placedHexes.length === 0 && neededCount === ZORN_EXAMPLE_DEPLOYMENT.length) {
    const valid = ZORN_EXAMPLE_DEPLOYMENT.every((h) => isZornMountainOrPass(catalog, h));
    if (valid) {
      return [...ZORN_EXAMPLE_DEPLOYMENT];
    }
  }

  const candidates = listLegalZornPlacementHexes(catalog, placedHexes);
  const chosen: HexCoord[] = [];

  function backtrack(startIdx: number): boolean {
    if (chosen.length === neededCount) {
      return true;
    }
    if (candidates.length - startIdx < neededCount - chosen.length) {
      return false;
    }
    for (let i = startIdx; i < candidates.length; i += 1) {
      const candidate = candidates[i]!;
      const conflict = chosen.some(
        (existing) => sameHex(candidate, existing) || isAdjacent(candidate, existing),
      );
      if (conflict) continue;
      chosen.push(candidate);
      if (backtrack(i + 1)) {
        return true;
      }
      chosen.pop();
    }
    return false;
  }

  return backtrack(0) ? chosen : null;
}

export function placeZornUnit(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  coord: HexCoord,
): DomainResult<GameState> {
  const decision = state.pendingDecisions[0];
  if (!decision || decision.kind !== 'zorn_deployment') {
    return fail('No Zorn deployment decision is currently active.', '30.2.1');
  }
  if (decision.playerId !== playerId) {
    return fail('Only the Zorn player may place Nithmere units.', '30.2.1');
  }
  if (!isZornMountainOrPass(catalog, coord)) {
    return fail(
      'Nithmere units must be placed on a mountain or mountain pass hex inside Zorn.',
      '30.2.1',
    );
  }
  for (const existing of decision.placedHexes) {
    if (sameHex(existing, coord)) {
      return fail('Only one Nithmere unit may be placed per hex.', '30.2.1');
    }
    if (isAdjacent(existing, coord)) {
      return fail('No two Nithmere units may be placed in adjacent hexes.', '30.2.1');
    }
  }

  const nextCounterId = decision.counterIds[decision.placedHexes.length];
  if (!nextCounterId) {
    return fail('All Nithmere units have already been placed.', '30.2.1');
  }
  const counter = state.counters[nextCounterId];
  if (!counter) {
    throw new Error(`Missing counter ${nextCounterId}`);
  }

  const nextPlaced = [...decision.placedHexes, coord];
  const remainingCount = decision.counterIds.length - nextPlaced.length;

  // Prevent dead-end placement where remaining Nithmere units could never fit non-adjacently
  if (remainingCount > 0) {
    const solvable = computeRemainingZornHexes(catalog, nextPlaced, remainingCount);
    if (!solvable) {
      return fail(
        'That hex leaves too few non-adjacent Zorn mountain/pass hexes for the remaining Nithmere units.',
        '30.2.1',
      );
    }
  }

  const updatedCounter = {
    ...counter,
    location: {
      kind: 'hex' as const,
      col: coord.col,
      row: coord.row,
      insideCastle: false,
    },
  };

  let nextPending: PendingDecision[];
  if (remainingCount === 0) {
    nextPending = state.pendingDecisions.slice(1);
  } else {
    nextPending = [
      {
        ...decision,
        placedHexes: nextPlaced,
      },
      ...state.pendingDecisions.slice(1),
    ];
  }

  const nextPhase = nextPending.length === 0 ? 'playing' : state.phase;
  const logEntry = {
    id: state.nextLogId,
    round: state.round,
    playerId,
    stage: 'setup' as const,
    message:
      remainingCount === 0
        ? `Zorn deployed final Nithmere unit at (${coord.col}, ${coord.row}). Setup complete; Round 1 begins.`
        : `Zorn deployed Nithmere unit (${nextPlaced.length}/${decision.counterIds.length}) at (${coord.col}, ${coord.row}).`,
    ruleRef: '30.2.1',
  };

  return ok({
    ...state,
    revision: state.revision + 1,
    phase: nextPhase,
    counters: {
      ...state.counters,
      [nextCounterId]: updatedCounter,
    },
    pendingDecisions: nextPending,
    log: [...state.log, logEntry],
    nextLogId: state.nextLogId + 1,
  });
}

export function autoPlaceZornUnits(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
): DomainResult<GameState> {
  const decision = state.pendingDecisions[0];
  if (!decision || decision.kind !== 'zorn_deployment') {
    return fail('No Zorn deployment decision is currently active.', '30.2.1');
  }
  if (decision.playerId !== playerId) {
    return fail('Only the Zorn player may place Nithmere units.', '30.2.1');
  }

  const remainingCount = decision.counterIds.length - decision.placedHexes.length;
  const hexesToPlace = computeRemainingZornHexes(catalog, decision.placedHexes, remainingCount);
  if (!hexesToPlace) {
    return fail('No valid non-adjacent Nithmere deployment exists from current state.', '30.2.1');
  }

  let current = state;
  for (const hex of hexesToPlace) {
    const result = placeZornUnit(current, catalog, playerId, hex);
    if (!result.ok) {
      return result;
    }
    current = result.value;
  }

  return ok(current);
}
