import type {
  Counter,
  FactionId,
  GameState,
  HexCoord,
  PlayerId,
  ReferenceCatalog,
} from '@/engine/types';
import { hexKey } from '@/engine/types';
import { getHex, getNeighborCoords } from './hex-grid';
import { computeTerrainStepCost, explainTerrainStepCost, type StepCostBreakdown } from './terrain';

interface HeapNode {
  readonly key: string;
  readonly col: number;
  readonly row: number;
  readonly cost: number;
  readonly stopped: boolean;
}

/**
 * O(log n) binary min-heap for Dijkstra pathfinding.
 */
class MinHeap {
  private readonly items: HeapNode[] = [];

  get size(): number {
    return this.items.length;
  }

  push(node: HeapNode): void {
    this.items.push(node);
    this.siftUp(this.items.length - 1);
  }

  pop(): HeapNode | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0]!;
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      this.siftDown(0);
    }
    return top;
  }

  private siftUp(index: number): void {
    let i = index;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.items[parent]!.cost <= this.items[i]!.cost) break;
      const tmp = this.items[parent]!;
      this.items[parent] = this.items[i]!;
      this.items[i] = tmp;
      i = parent;
    }
  }

  private siftDown(index: number): void {
    let i = index;
    const n = this.items.length;
    while (true) {
      const left = (i << 1) + 1;
      const right = left + 1;
      let smallest = i;
      if (left < n && this.items[left]!.cost < this.items[smallest]!.cost) {
        smallest = left;
      }
      if (right < n && this.items[right]!.cost < this.items[smallest]!.cost) {
        smallest = right;
      }
      if (smallest === i) break;
      const tmp = this.items[i]!;
      this.items[i] = this.items[smallest]!;
      this.items[smallest] = tmp;
      i = smallest;
    }
  }
}

export interface ReachableDestination {
  readonly col: number;
  readonly row: number;
  readonly cost: number;
  readonly mustStop: boolean;
  readonly path: readonly HexCoord[];
}

export function indexCountersByHex(state: GameState): Map<string, Counter[]> {
  const index = new Map<string, Counter[]>();
  for (const c of Object.values(state.counters)) {
    if (c.location.kind !== 'hex') continue;
    const k = hexKey(c.location.col, c.location.row);
    const list = index.get(k);
    if (list) {
      list.push(c);
    } else {
      index.set(k, [c]);
    }
  }
  return index;
}

export function getCountersAtHex(
  state: GameState,
  col: number,
  row: number,
): Counter[] {
  return Object.values(state.counters).filter(
    (c) => c.location.kind === 'hex' && c.location.col === col && c.location.row === row,
  );
}

/**
 * Checks whether `movingCounters` can legally END movement in `(col, row)` per Rule 24 stacking.
 * - Cannot end on any hex containing enemy combat units.
 * - Different allied non-mercenary kingdoms cannot end movement in the same hex (Rule 24.2.2).
 */
export function canEndMovementAtHex(
  state: GameState,
  playerId: PlayerId,
  movingCounters: readonly Counter[],
  col: number,
  row: number,
  occupancyIndex?: ReadonlyMap<string, readonly Counter[]>,
): { readonly ok: boolean; readonly reason?: string } {
  // Allied stacking restriction (Rule 24.2.2): different non-mercenary kingdoms cannot share a hex
  let myKingdom: FactionId | undefined;
  if (movingCounters.length === 1) {
    const single = movingCounters[0]!;
    if (!single.isMercenary && single.factionId !== 'mercenary') {
      myKingdom = single.factionId;
    }
  } else {
    for (let i = 0; i < movingCounters.length; i += 1) {
      const c = movingCounters[i]!;
      if (c.isMercenary || c.factionId === 'mercenary') continue;
      if (myKingdom === undefined) {
        myKingdom = c.factionId;
      } else if (c.factionId !== myKingdom) {
        return { ok: false, reason: 'Units from different allied kingdoms cannot stack together.' };
      }
    }
  }

  const rawOccupants = occupancyIndex
    ? occupancyIndex.get(hexKey(col, row))
    : getCountersAtHex(state, col, row);
  if (!rawOccupants || rawOccupants.length === 0) {
    return { ok: true };
  }

  let isFleetMove = true;
  for (let i = 0; i < movingCounters.length; i += 1) {
    if (movingCounters[i]!.type !== 'fleet') {
      isFleetMove = false;
      break;
    }
  }

  const singleMovingId = movingCounters.length === 1 ? movingCounters[0]!.id : null;
  const movingIds = singleMovingId === null ? new Set(movingCounters.map((c) => c.id)) : null;

  for (let i = 0; i < rawOccupants.length; i += 1) {
    const occ = rawOccupants[i]!;
    if (singleMovingId !== null ? occ.id === singleMovingId : movingIds!.has(occ.id)) continue;

    if (occ.ownerPlayerId !== null && occ.ownerPlayerId !== playerId) {
      if (occ.type === 'army' || occ.type === 'fleet') {
        if (isFleetMove && occ.type === 'army') {
          return { ok: false, reason: 'Fleets cannot end movement on a seashore occupied by enemy land units.' };
        }
        return { ok: false, reason: 'Cannot enter a hex occupied by enemy combat units.' };
      }
    }

    if (
      myKingdom !== undefined &&
      occ.ownerPlayerId === playerId &&
      !occ.isMercenary &&
      occ.factionId !== 'mercenary' &&
      occ.factionId !== myKingdom &&
      occ.type !== 'ambassador'
    ) {
      return {
        ok: false,
        reason: 'Units from different allied kingdoms cannot end movement in the same hex.',
      };
    }
  }

  return { ok: true };
}

/**
 * Checks whether `movingCounters` may PASS THROUGH `(col, row)`.
 */
function canPassThroughHex(
  playerId: PlayerId,
  movingIds: ReadonlySet<string>,
  isLoneLeader: boolean,
  isFleetMove: boolean,
  col: number,
  row: number,
  occupancyIndex: ReadonlyMap<string, readonly Counter[]>,
): boolean {
  const occupants = occupancyIndex.get(hexKey(col, row));
  if (!occupants || occupants.length === 0) return true;

  for (let i = 0; i < occupants.length; i += 1) {
    const occ = occupants[i]!;
    if (movingIds.has(occ.id)) continue;
    if (occ.ownerPlayerId !== null && occ.ownerPlayerId !== playerId) {
      if (isLoneLeader) {
        // Rule 26.5: lone leader may pass through enemy stack (triggers fate roll on move execution)
        continue;
      }
      if (isFleetMove && occ.type === 'army') {
        // Rule 21.3.3: fleets may pass through seashore occupied by enemy land units
        continue;
      }
      if (occ.type === 'army' || occ.type === 'fleet') {
        return false;
      }
    }
  }
  return true;
}

/**
 * Rule 26.3: Checks whether a moving stack qualifies for leader-assisted movement
 * (initial hop or multi-hop continuation while still stacked with the same monarch).
 */
export function canUseLeaderAssistedMovement(movingCounters: readonly Counter[]): Counter | null {
  const monarch = movingCounters.find((c) => c.type === 'monarch');
  if (!monarch || movingCounters.length <= 1) return null;
  const compatible = movingCounters.every((c) =>
    c.type === 'monarch' ? c.id === monarch.id : c.isMercenary || c.factionId === monarch.factionId,
  );
  if (!compatible) return null;

  if (!monarch.hasMoved) {
    return movingCounters.every((c) => !c.hasMoved) ? monarch : null;
  }

  const continuingTogether = movingCounters.every(
    (c) =>
      c.id === monarch.id ||
      (c.usedLeaderBonus && (!c.leaderAssistMonarchId || c.leaderAssistMonarchId === monarch.id)),
  );
  return continuingTogether ? monarch : null;
}

/**
 * Computes all legally reachable destination hexes for a stack of counters starting from their shared hex.
 */
export function findReachableHexes(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  movingCounters: readonly Counter[],
): Map<string, ReachableDestination> {
  const results = new Map<string, ReachableDestination>();
  if (movingCounters.length === 0) return results;

  const first = movingCounters[0]!;
  if (first.location.kind !== 'hex') return results;
  const startCol = first.location.col;
  const startRow = first.location.row;

  // Verify all counters are in the same hex
  for (const c of movingCounters) {
    if (c.location.kind !== 'hex' || c.location.col !== startCol || c.location.row !== startRow) {
      return results;
    }
  }

  // Leader-assisted movement allowance (Rule 26.3): stack with monarch uses monarch's MP & abilities
  const leaderMonarch = canUseLeaderAssistedMovement(movingCounters);
  const allowLeaderBonus = leaderMonarch !== null;
  const leaderHomeFactionId =
    allowLeaderBonus && leaderMonarch.factionId !== 'mercenary'
      ? leaderMonarch.factionId
      : undefined;

  const budget = allowLeaderBonus
    ? leaderMonarch.movementRemaining
    : Math.min(...movingCounters.map((c) => c.movementRemaining));
  const freshMove = movingCounters.every((c) => !c.hasMoved);

  if (budget <= 0 && !freshMove) return results;

  const startKey = hexKey(startCol, startRow);
  const occupancyIndex = indexCountersByHex(state);
  const movingIds = new Set(movingCounters.map((c) => c.id));
  const isLoneLeader = movingCounters.length === 1 && movingCounters[0]!.type === 'monarch';
  const isFleetMove = movingCounters.every((c) => c.type === 'fleet');
  const stepProfiles: Counter[] = [];
  if (movingCounters.length === 1) {
    stepProfiles.push(movingCounters[0]!);
  } else {
    const seenProfiles = new Set<string>();
    for (const c of movingCounters) {
      const profileKey = `${c.type}|${c.factionId}|${c.isMercenary ? 1 : 0}|${c.abilities.join(',')}`;
      if (!seenProfiles.has(profileKey)) {
        seenProfiles.add(profileKey);
        stepProfiles.push(c);
      }
    }
  }

  const bestCost = new Map<string, number>([[startKey, 0]]);
  const parentMap = new Map<string, string>();
  const heap = new MinHeap();
  heap.push({ key: startKey, col: startCol, row: startRow, cost: 0, stopped: false });

  while (heap.size > 0) {
    const current = heap.pop()!;
    const known = bestCost.get(current.key);
    if (known !== undefined && current.cost > known) continue;

    if (current.key !== startKey) {
      const canEnd = canEndMovementAtHex(
        state,
        playerId,
        movingCounters,
        current.col,
        current.row,
        occupancyIndex,
      );
      if (canEnd.ok) {
        const path: HexCoord[] = [];
        let cursor: string | undefined = current.key;
        while (cursor && cursor !== startKey) {
          const [cs, rs] = cursor.split(',');
          path.push({ col: Number(cs), row: Number(rs) });
          cursor = parentMap.get(cursor);
        }
        path.reverse();
        results.set(current.key, {
          col: current.col,
          row: current.row,
          cost: current.cost,
          mustStop: current.stopped,
          path,
        });
      }
    }

    if (current.stopped) continue;

    const fromHex = getHex(catalog.map, current.col, current.row);
    if (!fromHex) continue;

    for (const nextCoord of getNeighborCoords(catalog.map, current.col, current.row)) {
      const nextHex = getHex(catalog.map, nextCoord.col, nextCoord.row);
      if (!nextHex) continue;

      if (
        !canPassThroughHex(
          playerId,
          movingIds,
          isLoneLeader,
          isFleetMove,
          nextCoord.col,
          nextCoord.row,
          occupancyIndex,
        )
      ) {
        continue;
      }

      // Compute worst-case step cost across deduplicated unit profiles
      let stepCost = 0;
      let stepMustStop = false;
      let passable = true;

      for (let i = 0; i < stepProfiles.length; i += 1) {
        const res = computeTerrainStepCost(
          catalog,
          state,
          stepProfiles[i]!,
          fromHex,
          nextHex,
          playerId,
          current.key === startKey && freshMove,
          allowLeaderBonus ? leaderMonarch.abilities : undefined,
          leaderHomeFactionId,
        );
        if (!res.passable) {
          passable = false;
          break;
        }
        if (res.cost > stepCost) stepCost = res.cost;
        if (res.mustStop) stepMustStop = true;
      }
      if (!passable) continue;

      const totalCost = current.cost + stepCost;
      // Rule 18.1.4: Minimum movement of 1 hex if unit hasn't moved yet this turn
      const allowedByMinimum = current.key === startKey && freshMove && totalCost > budget;
      if (totalCost > budget && !allowedByMinimum) continue;

      const effectiveCost = allowedByMinimum ? budget : totalCost;
      const effectiveStop = stepMustStop || allowedByMinimum;

      const nextKey = hexKey(nextCoord.col, nextCoord.row);
      const prevBest = bestCost.get(nextKey);
      if (prevBest === undefined || effectiveCost < prevBest) {
        bestCost.set(nextKey, effectiveCost);
        parentMap.set(nextKey, current.key);
        heap.push({
          key: nextKey,
          col: nextCoord.col,
          row: nextCoord.row,
          cost: effectiveCost,
          stopped: effectiveStop,
        });
      }
    }
  }

  return results;
}

export interface MovementRouteBreakdown {
  readonly usesLeaderBonus: boolean;
  readonly leaderName: string | null;
  readonly baseMp: number;
  readonly budget: number;
  readonly totalCost: number;
  readonly remainingAfter: number;
  readonly mustStop: boolean;
  readonly usedMinimumMove: boolean;
  readonly steps: readonly StepCostBreakdown[];
  readonly borderViolations: readonly FactionId[];
}

/**
 * Produces an explicit step-by-step cost, bonus, stop-flag, and neutral-border breakdown
 * for a reachable movement route (compatible with both GameState and PlayerView).
 */
export function explainMovementRoute(
  state: Pick<GameState, 'counters' | 'castles'> & {
    readonly factions: Readonly<
      Record<
        string,
        {
          readonly status: string;
          readonly deactivationGracePlayerIds?: readonly PlayerId[];
        }
      >
    >;
  },
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  movingCounters: readonly Counter[],
  destination: ReachableDestination,
): MovementRouteBreakdown | null {
  if (movingCounters.length === 0) return null;
  const first = movingCounters[0]!;
  if (first.location.kind !== 'hex') return null;
  const startKingdom = getHex(catalog.map, first.location.col, first.location.row)?.kingdom ?? null;

  const leaderMonarch = canUseLeaderAssistedMovement(movingCounters);
  const allowLeaderBonus = leaderMonarch !== null;
  const leaderHomeFactionId =
    allowLeaderBonus && leaderMonarch.factionId !== 'mercenary'
      ? leaderMonarch.factionId
      : undefined;

  const nonMonarchs = movingCounters.filter((c) => c.type !== 'monarch');
  const baseMp =
    nonMonarchs.length > 0
      ? Math.min(...nonMonarchs.map((c) => c.movementRemaining))
      : Math.min(...movingCounters.map((c) => c.movementRemaining));
  const budget = allowLeaderBonus
    ? leaderMonarch.movementRemaining
    : Math.min(...movingCounters.map((c) => c.movementRemaining));
  const freshMove = movingCounters.every((c) => !c.hasMoved);

  const steps: StepCostBreakdown[] = [];
  const borderViolations: FactionId[] = [];
  const seenViolations = new Set<FactionId>();

  let curCoord: HexCoord = { col: first.location.col, row: first.location.row };
  let usedMinimumMove = false;

  for (let i = 0; i < destination.path.length; i += 1) {
    const nextCoord = destination.path[i]!;
    const fromHex = getHex(catalog.map, curCoord.col, curCoord.row);
    const toHex = getHex(catalog.map, nextCoord.col, nextCoord.row);
    if (!fromHex || !toHex) break;

    let worstBreakdown: StepCostBreakdown | null = null;
    for (const c of movingCounters) {
      const res = explainTerrainStepCost(
        catalog,
        state,
        c,
        fromHex,
        toHex,
        playerId,
        i === 0 && freshMove,
        allowLeaderBonus ? leaderMonarch.abilities : undefined,
        leaderHomeFactionId,
      );
      if (!res.passable || !res.breakdown) continue;
      if (
        !worstBreakdown ||
        res.breakdown.totalCost > worstBreakdown.totalCost ||
        (res.breakdown.totalCost === worstBreakdown.totalCost && res.breakdown.mustStop && !worstBreakdown.mustStop)
      ) {
        worstBreakdown = res.breakdown;
      }
    }

    if (worstBreakdown) {
      const minMoveTriggered = i === 0 && freshMove && worstBreakdown.totalCost > budget;
      if (minMoveTriggered) usedMinimumMove = true;
      steps.push(
        minMoveTriggered
          ? {
              ...worstBreakdown,
              totalCost: budget,
              mustStop: true,
              usedMinimumMove: true,
              terms: [
                ...worstBreakdown.terms,
                { label: 'Minimum 1-Hex Move (Rule 18.1.4)', cost: 0, note: `Clamped to ${budget} MP` },
              ],
            }
          : worstBreakdown,
      );
    }

    if (toHex.kingdom) {
      const f = state.factions[toHex.kingdom];
      const inGrace =
        toHex.kingdom === startKingdom &&
        Boolean(f?.deactivationGracePlayerIds?.includes(playerId));
      if (
        !inGrace &&
        f &&
        (f.status === 'neutral' || f.status === 'confused') &&
        !seenViolations.has(toHex.kingdom)
      ) {
        seenViolations.add(toHex.kingdom);
        borderViolations.push(toHex.kingdom);
      }
    }

    curCoord = nextCoord;
  }

  return {
    usesLeaderBonus: allowLeaderBonus,
    leaderName: allowLeaderBonus ? leaderMonarch.name : null,
    baseMp,
    budget,
    totalCost: destination.cost,
    remainingAfter: destination.mustStop ? 0 : Math.max(0, budget - destination.cost),
    mustStop: destination.mustStop,
    usedMinimumMove,
    steps,
    borderViolations,
  };
}
