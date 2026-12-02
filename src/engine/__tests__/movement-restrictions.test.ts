import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { createInitialGameState } from '@/engine/rules/setup';
import { applyAction } from '@/engine/reduce';
import { assertStateInvariants, validateActionTransition } from '@/engine/invariants';
import {
  AUDITED_BLOCKED_LAND_EDGES_FOR_FLEETS,
  AUDITED_BLOCKED_WATER_EDGES,
  AUDITED_MAJOR_RIVER_CROSSING_EDGES,
  canonicalEdgeKey,
} from '@/engine/map/audited-edges';
import { getHex, getNeighborCoords, hexDistance } from '@/engine/map/hex-grid';
import {
  explainTerrainStepCost,
  isLandBoundaryBlockedForFleet,
  isLandPassableHex,
  isMajorRiverCrossing,
  isPortHex,
  isSeaAccessibleHex,
  isWaterBoundaryBlockedForLand,
} from '@/engine/map/terrain';
import { findReachableHexes } from '@/engine/map/pathfinding';
import { evaluateSiegeRequirements } from '@/engine/rules/siege';
import { hexKey, type Counter, type GameState, type HexCoord } from '@/engine/types';

describe('Audited Movement, River, Coastal & Cross-Boundary Restrictions', () => {
  const catalog = loadReferenceCatalog();

  function setupHothiorVsMivior(seed = 'mv-restrict'): GameState {
    const res = createInitialGameState(
      {
        seed,
        players: [
          { id: 'p0', name: 'Hothior', isCpu: false, homeFactionId: 'hothior' },
          { id: 'p1', name: 'Mivior', isCpu: true, homeFactionId: 'mivior' },
        ],
      },
      catalog,
    );
    if (!res.ok) throw new Error(res.reason);
    return {
      ...res.value,
      roundOrder: ['p0', 'p1'],
      turnOrderIndex: 0,
      stage: 'movement',
      turnState: { ...res.value.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
    };
  }

  function makeSyntheticCounter(base: Counter, col: number, row: number): Counter {
    return {
      ...base,
      location: { kind: 'hex', col, row, insideCastle: false },
      hasMoved: false,
      movementRemaining: base.movementAllowance,
    };
  }

  function bfsLandShortestPath(start: HexCoord, goal: HexCoord): number {
    const queue: Array<{ coord: HexCoord; dist: number }> = [{ coord: start, dist: 0 }];
    const visited = new Set<string>([hexKey(start.col, start.row)]);
    while (queue.length > 0) {
      const { coord, dist } = queue.shift()!;
      if (coord.col === goal.col && coord.row === goal.row) return dist;
      const fromHex = getHex(catalog.map, coord.col, coord.row)!;
      for (const nb of getNeighborCoords(catalog.map, coord.col, coord.row)) {
        const k = hexKey(nb.col, nb.row);
        if (visited.has(k)) continue;
        const nbHex = getHex(catalog.map, nb.col, nb.row)!;
        if (!isLandPassableHex(nbHex)) continue;
        if (isWaterBoundaryBlockedForLand(catalog.map, fromHex, nbHex)) continue;
        visited.add(k);
        queue.push({ coord: nb, dist: dist + 1 });
      }
    }
    return -1;
  }

  function bfsLandReachableComponent(start: HexCoord): Set<string> {
    const queue: HexCoord[] = [start];
    const visited = new Set<string>([hexKey(start.col, start.row)]);
    while (queue.length > 0) {
      const coord = queue.shift()!;
      const fromHex = getHex(catalog.map, coord.col, coord.row)!;
      for (const nb of getNeighborCoords(catalog.map, coord.col, coord.row)) {
        const k = hexKey(nb.col, nb.row);
        if (visited.has(k)) continue;
        const nbHex = getHex(catalog.map, nb.col, nb.row)!;
        if (!isLandPassableHex(nbHex)) continue;
        if (isWaterBoundaryBlockedForLand(catalog.map, fromHex, nbHex)) continue;
        visited.add(k);
        queue.push(nb);
      }
    }
    return visited;
  }

  function bfsFleetReachableComponent(state: GameState, start: HexCoord): Set<string> {
    const queue: HexCoord[] = [start];
    const visited = new Set<string>([hexKey(start.col, start.row)]);
    while (queue.length > 0) {
      const coord = queue.shift()!;
      const fromHex = getHex(catalog.map, coord.col, coord.row)!;
      for (const nb of getNeighborCoords(catalog.map, coord.col, coord.row)) {
        const k = hexKey(nb.col, nb.row);
        if (visited.has(k)) continue;
        const nbHex = getHex(catalog.map, nb.col, nb.row)!;
        if (!isSeaAccessibleHex(nbHex, state, 'p0')) continue;
        if (isLandBoundaryBlockedForFleet(catalog.map, fromHex, nbHex)) continue;
        visited.add(k);
        queue.push(nb);
      }
    }
    return visited;
  }

  it('validates audited edge tables: valid hexes, strict adjacency, uniqueness, and pairwise disjointness', () => {
    const allSets: Set<string>[] = [];
    for (const table of [
      AUDITED_BLOCKED_WATER_EDGES,
      AUDITED_BLOCKED_LAND_EDGES_FOR_FLEETS,
      AUDITED_MAJOR_RIVER_CROSSING_EDGES,
    ]) {
      const seen = new Set<string>();
      for (const [[c1, r1], [c2, r2]] of table) {
        const a: HexCoord = { col: c1, row: r1 };
        const b: HexCoord = { col: c2, row: r2 };
        expect(getHex(catalog.map, c1, r1), `Missing hex (${c1},${r1})`).toBeDefined();
        expect(getHex(catalog.map, c2, r2), `Missing hex (${c2},${r2})`).toBeDefined();
        expect(hexDistance(a, b), `Non-adjacent edge (${c1},${r1})-(${c2},${r2})`).toBe(1);
        const key = canonicalEdgeKey(a, b);
        expect(seen.has(key), `Duplicate edge ${key}`).toBe(false);
        seen.add(key);
      }
      allSets.push(seen);
    }

    const [waterSet, fleetLandSet, riverSet] = allSets as [Set<string>, Set<string>, Set<string>];
    for (const k of waterSet) {
      expect(fleetLandSet.has(k), `Water/fleet-land overlap on ${k}`).toBe(false);
      expect(riverSet.has(k), `Water/major-river overlap on ${k}`).toBe(false);
    }
    for (const k of fleetLandSet) {
      expect(riverSet.has(k), `Fleet-land/major-river overlap on ${k}`).toBe(false);
    }
  });

  it('blocks land movement in both directions across EVERY audited all-sea and all-lake edge', () => {
    const base = setupHothiorVsMivior('all-water-edges');
    const armyTemplate = base.counters['port_lork_unit#1']!;

    for (const [[c1, r1], [c2, r2]] of AUDITED_BLOCKED_WATER_EDGES) {
      const hex1 = getHex(catalog.map, c1, r1)!;
      const hex2 = getHex(catalog.map, c2, r2)!;
      expect(isWaterBoundaryBlockedForLand(catalog.map, hex1, hex2)).toBe(true);
      expect(isWaterBoundaryBlockedForLand(catalog.map, hex2, hex1)).toBe(true);

      const u1 = makeSyntheticCounter(armyTemplate, c1, r1);
      const step12 = explainTerrainStepCost(catalog, base, u1, hex1, hex2, 'p0', true);
      expect(step12.passable, `Expected (${c1},${r1})->(${c2},${r2}) blocked`).toBe(false);

      const u2 = makeSyntheticCounter(armyTemplate, c2, r2);
      const step21 = explainTerrainStepCost(catalog, base, u2, hex2, hex1, 'p0', true);
      expect(step21.passable, `Expected (${c2},${r2})->(${c1},${r1}) blocked`).toBe(false);
    }

    // Specific Hothior bay regressions raised by user:
    // Hothior (10,20) <-> Shucassam (11,20) and Port Lork (9,17) <-> The Boom (9,18) cannot be stepped directly
    const hothiorSouth = makeSyntheticCounter(armyTemplate, 10, 20);
    const reachSouth = findReachableHexes(
      { ...base, counters: { ...base.counters, [hothiorSouth.id]: hothiorSouth } },
      catalog,
      'p0',
      [hothiorSouth],
    );
    expect(reachSouth.get(hexKey(11, 20))).toBeUndefined();
    expect(reachSouth.get(hexKey(10, 21))).toBeUndefined();

    const portLorkArmy = base.counters['port_lork_unit#1']!;
    const reachLork = findReachableHexes(base, catalog, 'p0', [portLorkArmy]);
    const boomDest = reachLork.get(hexKey(9, 18));
    expect(boomDest).toBeDefined();
    expect(boomDest!.path.length).toBeGreaterThanOrEqual(2); // Must detour around (10,18), never direct
  });

  it('blocks fleet movement in both directions across EVERY audited all-land edge and enables Bartertown/Freeport ports', () => {
    const base = setupHothiorVsMivior('all-fleet-land-edges');
    const fleetTemplate = base.counters['port_lork_fleet#1']!;

    for (const [[c1, r1], [c2, r2]] of AUDITED_BLOCKED_LAND_EDGES_FOR_FLEETS) {
      const hex1 = getHex(catalog.map, c1, r1)!;
      const hex2 = getHex(catalog.map, c2, r2)!;
      expect(isLandBoundaryBlockedForFleet(catalog.map, hex1, hex2)).toBe(true);
      expect(isLandBoundaryBlockedForFleet(catalog.map, hex2, hex1)).toBe(true);

      const f1 = makeSyntheticCounter(fleetTemplate, c1, r1);
      expect(explainTerrainStepCost(catalog, base, f1, hex1, hex2, 'p0', true).passable).toBe(false);

      const f2 = makeSyntheticCounter(fleetTemplate, c2, r2);
      expect(explainTerrainStepCost(catalog, base, f2, hex2, hex1, 'p0', true).passable).toBe(false);
    }

    // Rule 20.3.1: Non-castle ports Freeport (13,20) and Bartertown (23,25) are port-accessible
    expect(isPortHex(getHex(catalog.map, 13, 20)!)).toBe(true);
    expect(isPortHex(getHex(catalog.map, 23, 25)!)).toBe(true);
  });

  it('enforces major-river start-in-hex wait rule and +2 MP cost across EVERY audited major-river edge and across turns', () => {
    const base = setupHothiorVsMivior('major-river-edges');
    const armyTemplate = base.counters['port_lork_unit#1']!;

    for (const [[c1, r1], [c2, r2]] of AUDITED_MAJOR_RIVER_CROSSING_EDGES) {
      const hex1 = getHex(catalog.map, c1, r1)!;
      const hex2 = getHex(catalog.map, c2, r2)!;
      expect(isMajorRiverCrossing(catalog.map, hex1, hex2)).toBe(true);
      expect(isMajorRiverCrossing(catalog.map, hex2, hex1)).toBe(true);

      const u1 = makeSyntheticCounter(armyTemplate, c1, r1);
      const midMove = explainTerrainStepCost(catalog, base, u1, hex1, hex2, 'p0', false);
      expect(midMove.passable, `Expected mid-turn river crossing (${c1},${r1})->(${c2},${r2}) blocked`).toBe(false);

      const startMove = explainTerrainStepCost(catalog, base, u1, hex1, hex2, 'p0', true);
      expect(startMove.passable, `Expected start-in-hex river crossing (${c1},${r1})->(${c2},${r2}) allowed`).toBe(true);
      expect(startMove.cost).toBeGreaterThanOrEqual(2);
    }

    // Multi-turn applyAction test at Castle Lapspell (13,18) -> bank (14,18) -> wait -> cross The Deep in Round 2
    const step1 = applyAction(
      base,
      { type: 'moveCounters', playerId: 'p0', counterIds: ['lapsell_unit#1'], to: { col: 14, row: 18 } },
      catalog,
    );
    expect(step1.ok).toBe(true);
    if (!step1.ok) return;
    expect(validateActionTransition(base, { type: 'moveCounters', playerId: 'p0', counterIds: ['lapsell_unit#1'], to: { col: 14, row: 18 } }, step1.value, catalog)).toEqual([]);

    // Trying to cross from (14,18) into (14,19) or (15,18) or (13,19) in the SAME movement phase MUST fail!
    for (const across of [
      { col: 14, row: 19 },
      { col: 15, row: 18 },
      { col: 13, row: 19 },
    ]) {
      const sameTurnCross = applyAction(
        step1.value,
        { type: 'moveCounters', playerId: 'p0', counterIds: ['lapsell_unit#1'], to: across },
        catalog,
      );
      expect(sameTurnCross.ok).toBe(false);
    }

    // Trying to cross directly in one hop from (13,18) -> (14,19) or (15,18) MUST also fail!
    const oneHopCross = applyAction(
      base,
      { type: 'moveCounters', playerId: 'p0', counterIds: ['lapsell_unit#1'], to: { col: 15, row: 18 } },
      catalog,
    );
    expect(oneHopCross.ok).toBe(false);

    // Simulate next round starting in (14,18) with fresh MP -> crossing to (14,19) hill+major_river = 2+2 = 4 MP succeeds!
    const nextRoundStart: GameState = {
      ...step1.value,
      round: 2,
      counters: {
        ...step1.value.counters,
        'lapsell_unit#1': {
          ...step1.value.counters['lapsell_unit#1']!,
          hasMoved: false,
          movementRemaining: 5,
        },
      },
    };
    const crossAction = {
      type: 'moveCounters' as const,
      playerId: 'p0',
      counterIds: ['lapsell_unit#1'],
      to: { col: 14, row: 19 },
    };
    const nextRoundCross = applyAction(nextRoundStart, crossAction, catalog);
    expect(nextRoundCross.ok).toBe(true);
    if (!nextRoundCross.ok) return;
    expect(validateActionTransition(nextRoundStart, crossAction, nextRoundCross.value, catalog)).toEqual([]);
    expect(nextRoundCross.value.counters['lapsell_unit#1']!.movementRemaining).toBe(1); // 5 - (2 hill + 2 major river)
    assertStateInvariants(nextRoundCross.value, catalog);
  });

  it('enforces whole-map land and naval graph topology invariants across bays, islands, lakes, and seas', () => {
    const base = setupHothiorVsMivior('graph-topology');

    // Islands disconnected from mainland by land
    const skullIsle = bfsLandReachableComponent({ col: 5, row: 27 });
    expect(skullIsle.size).toBe(12);
    expect(skullIsle.has(hexKey(7, 28))).toBe(false);
    expect(skullIsle.has(hexKey(6, 29))).toBe(false);

    const shiningIsle = bfsLandReachableComponent({ col: 3, row: 18 });
    expect(shiningIsle.size).toBe(1);
    expect(shiningIsle.has(hexKey(5, 16))).toBe(false);

    // Exact shortest land step distances (proving bay/lake detours)
    expect(bfsLandShortestPath({ col: 10, row: 20 }, { col: 11, row: 20 })).toBe(9);
    expect(bfsLandShortestPath({ col: 9, row: 17 }, { col: 9, row: 18 })).toBe(2);
    expect(bfsLandShortestPath({ col: 4, row: 5 }, { col: 4, row: 7 })).toBe(6);
    expect(bfsLandShortestPath({ col: 17, row: 11 }, { col: 19, row: 11 })).toBe(3);
    expect(bfsLandShortestPath({ col: 4, row: 14 }, { col: 4, row: 15 })).toBe(5);
    expect(bfsLandShortestPath({ col: 24, row: 23 }, { col: 23, row: 25 })).toBe(14);

    // Naval sea-graph connectivity (open ports/neutral plundered view)
    const fleetState: GameState = {
      ...base,
      castles: Object.fromEntries(
        Object.entries(base.castles).map(([id, c]) => [id, { ...c, controlledByPlayerId: 'p0' }]),
      ),
    };
    const westernSea = bfsFleetReachableComponent(fleetState, { col: 9, row: 17 });
    for (const port of [
      { col: 13, row: 18 }, // Lapspell
      { col: 13, row: 20 }, // Freeport
      { col: 11, row: 22 }, // Zefnar
      { col: 4, row: 21 }, // Colist
      { col: 5, row: 16 }, // Boran
      { col: 3, row: 12 }, // Addat
      { col: 3, row: 18 }, // Boliske (Shining Isle)
      { col: 5, row: 27 }, // Skull Isle port
      { col: 11, row: 28 }, // Parros
    ]) {
      expect(westernSea.has(hexKey(port.col, port.row))).toBe(true);
    }
    expect(westernSea.has(hexKey(24, 23))).toBe(false); // Sea of Zett is separate

    const zettSea = bfsFleetReachableComponent(fleetState, { col: 24, row: 23 });
    expect(zettSea.has(hexKey(23, 25))).toBe(true); // Bartertown reachable via (24,24)->(24,25)->(23,25)
    expect(zettSea.has(hexKey(19, 28))).toBe(true); // Jirols port
    expect(zettSea.has(hexKey(30, 20))).toBe(true); // Pon port
  });

  it('blocks illegal cross-boundary combat, retreat, and siege interactions', () => {
    const base = setupHothiorVsMivior('combat-siege-boundary');

    // 1. Land attack across Hothior-Shucassam bay (10,20) -> (11,20) MUST be rejected
    const combatState: GameState = {
      ...base,
      stage: 'combat',
      counters: {
        ...base.counters,
        'port_lork_unit#1': {
          ...base.counters['port_lork_unit#1']!,
          location: { kind: 'hex', col: 10, row: 20, insideCastle: false },
        },
        'colist_unit#1': {
          ...base.counters['colist_unit#1']!,
          location: { kind: 'hex', col: 11, row: 20, insideCastle: false },
        },
        'port_lork_fleet#1': {
          ...base.counters['port_lork_fleet#1']!,
          location: { kind: 'hex', col: 5, row: 16, insideCastle: false },
        },
        'boran_unit#1': {
          ...base.counters['boran_unit#1']!,
          location: { kind: 'hex', col: 5, row: 15, insideCastle: false },
        },
      },
    };

    const crossBayAttack = applyAction(
      combatState,
      {
        type: 'declareAttack',
        playerId: 'p0',
        attackerCounterIds: ['port_lork_unit#1'],
        targetHex: { col: 11, row: 20 },
      },
      catalog,
    );
    expect(crossBayAttack.ok).toBe(false);

    // 2. Fleet at Boran (5,16) cannot attack across all-land edge to (5,15)
    const fleetLandAttack = applyAction(
      combatState,
      {
        type: 'declareAttack',
        playerId: 'p0',
        attackerCounterIds: ['port_lork_fleet#1'],
        targetHex: { col: 5, row: 15 },
      },
      catalog,
    );
    expect(fleetLandAttack.ok).toBe(false);

    // 3. Defender at (10,20) attacked from (9,20) cannot retreat across bay to (11,20) or (10,21)
    const retreatTrapState: GameState = {
      ...combatState,
      roundOrder: ['p1', 'p0'],
      turnOrderIndex: 0,
      counters: {
        ...combatState.counters,
        'colist_unit#1': {
          ...combatState.counters['colist_unit#1']!,
          location: { kind: 'hex', col: 9, row: 20, insideCastle: false },
        },
      },
    };
    const d1 = applyAction(
      retreatTrapState,
      { type: 'declareAttack', playerId: 'p1', attackerCounterIds: ['colist_unit#1'], targetHex: { col: 10, row: 20 } },
      catalog,
    );
    expect(d1.ok).toBe(true);
    if (!d1.ok) return;
    const c1 = applyAction(d1.value, { type: 'closeAttackDeclarations', playerId: 'p1' }, catalog);
    expect(c1.ok).toBe(true);
    if (!c1.ok) return;
    const r1 = applyAction(
      c1.value,
      { type: 'resolveBattle', playerId: 'p1', attackId: c1.value.turnState.declaredAttacks[0]!.id },
      catalog,
    );
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    const pd = r1.value.pendingDecisions[0];
    expect(pd?.kind).toBe('combat_retreat_choice');
    if (pd?.kind === 'combat_retreat_choice') {
      expect(pd.legalDestinations.some((d) => d.col === 11 && d.row === 20)).toBe(false);
      expect(pd.legalDestinations.some((d) => d.col === 10 && d.row === 21)).toBe(false);
    }

    // 4. Land unit at (13,19) across all-sea hexside cannot count toward besieging Castle Lapspell (13,18)
    const siegeTestState: GameState = {
      ...base,
      counters: {
        ...base.counters,
        'colist_unit#1': {
          ...base.counters['colist_unit#1']!,
          location: { kind: 'hex', col: 13, row: 19, insideCastle: false },
        },
      },
    };
    const lapspellCheck = evaluateSiegeRequirements(siegeTestState, catalog, 'p1', 'lapspell');
    expect(lapspellCheck.ok).toBe(false);
    expect(lapspellCheck.besiegingCounterIds).not.toContain('colist_unit#1');
  });
});
