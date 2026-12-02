import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { createInitialGameState } from '@/engine/rules/setup';
import { getHex } from '@/engine/map/hex-grid';
import { computeMapEdgeAudit, explainTerrainStepCost } from '@/engine/map/terrain';
import { explainMovementRoute, findReachableHexes } from '@/engine/map/pathfinding';
import { PERSONALITY_IDS, explainDiplomacyOdds } from '@/engine/rules/personalities';
import { computeCombatMath } from '@/engine/rules/combat';
import { computeSiegeMath } from '@/engine/rules/siege';
import { buildDevScenario } from '@/engine/scenarios/dev-scenarios';
import { mapHexSharedEdge, mapHexVertices } from '@/ui/map-calibration';
import { hexKey, type GameState } from '@/engine/types';

describe('Epic 2: Map Edge Audit, Hex Geometry & Glass-Box Rules Math', () => {
  const catalog = loadReferenceCatalog();

  function setupHothiorVsMivior(seed = 'math-test'): GameState {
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
    return res.value;
  }

  it('audits all 1,070 hexes and detects coastal blocks, fleet-land blocks, land-water boundaries, and major river crossings', () => {
    const report = computeMapEdgeAudit(catalog.map);
    expect(report.stats.totalHexes).toBe(1070);
    expect(report.stats.castleHexes).toBeGreaterThanOrEqual(33);
    expect(report.stats.blockedCoastalWaterCount).toBeGreaterThanOrEqual(60);
    expect(report.stats.blockedFleetLandCount).toBeGreaterThanOrEqual(30);
    expect(report.stats.landWaterBoundaryCount).toBeGreaterThan(100);
    expect(report.stats.majorRiverCount).toBe(21);

    const hasEdge = (
      list: readonly { from: { col: number; row: number }; to: { col: number; row: number } }[],
      a: [number, number],
      b: [number, number],
    ) =>
      list.some(
        (e) =>
          (e.from.col === a[0] && e.from.row === a[1] && e.to.col === b[0] && e.to.row === b[1]) ||
          (e.from.col === b[0] && e.from.row === b[1] && e.to.col === a[0] && e.to.row === a[1]),
      );

    // Known blocked all-sea coastal crossings: Lapspell (13,18)-(13,19), Hothior-Shucassam (10,20)-(11,20), Port Lork (9,17)-(9,18)
    expect(hasEdge(report.blockedCoastalWaterEdges, [13, 18], [13, 19])).toBe(true);
    expect(hasEdge(report.blockedCoastalWaterEdges, [10, 20], [11, 20])).toBe(true);
    expect(hasEdge(report.blockedCoastalWaterEdges, [9, 17], [9, 18])).toBe(true);
    // Known blocked all-land coastal edge for fleets: Boran (5,16)-(5,15)
    expect(hasEdge(report.blockedFleetLandEdges, [5, 16], [5, 15])).toBe(true);
    // Known major-river mouth crossing between (14,18) and (13,19)
    expect(hasEdge(report.majorRiverEdges, [14, 18], [13, 19])).toBe(true);
  });

  it('computes shared hex edges symmetrically for odd and even rows and null for non-neighbors', () => {
    expect(mapHexVertices(9, 17)).toHaveLength(6);
    const edgeA = mapHexSharedEdge({ col: 9, row: 17 }, { col: 10, row: 17 });
    const edgeB = mapHexSharedEdge({ col: 10, row: 17 }, { col: 9, row: 17 });
    expect(edgeA).not.toBeNull();
    expect(edgeB).not.toBeNull();
    // Reversed endpoints share identical segment coordinates
    expect(edgeA!.x1).toBeCloseTo(edgeB!.x2, 4);
    expect(edgeA!.y1).toBeCloseTo(edgeB!.y2, 4);
    expect(edgeA!.x2).toBeCloseTo(edgeB!.x1, 4);
    expect(edgeA!.y2).toBeCloseTo(edgeB!.y1, 4);

    // Even-row neighbor
    expect(mapHexSharedEdge({ col: 4, row: 4 }, { col: 4, row: 5 })).not.toBeNull();
    // SE corner shared edges preserve exact vertex equality under affine skew/rotation
    const seHorizontalA = mapHexSharedEdge({ col: 33, row: 30 }, { col: 34, row: 30 });
    const seHorizontalB = mapHexSharedEdge({ col: 34, row: 30 }, { col: 33, row: 30 });
    expect(seHorizontalA).not.toBeNull();
    expect(seHorizontalA!.x1).toBeCloseTo(seHorizontalB!.x2, 4);
    expect(seHorizontalA!.y1).toBeCloseTo(seHorizontalB!.y2, 4);
    expect(seHorizontalA!.x2).toBeCloseTo(seHorizontalB!.x1, 4);
    expect(seHorizontalA!.y2).toBeCloseTo(seHorizontalB!.y1, 4);
    const seDiagA = mapHexSharedEdge({ col: 33, row: 29 }, { col: 34, row: 30 });
    const seDiagB = mapHexSharedEdge({ col: 34, row: 30 }, { col: 33, row: 29 });
    expect(seDiagA).not.toBeNull();
    expect(seDiagA!.x1).toBeCloseTo(seDiagB!.x2, 4);
    expect(seDiagA!.y1).toBeCloseTo(seDiagB!.y2, 4);
    expect(seDiagA!.x2).toBeCloseTo(seDiagB!.x1, 4);
    expect(seDiagA!.y2).toBeCloseTo(seDiagB!.y1, 4);
    // Non-adjacent
    expect(mapHexSharedEdge({ col: 0, row: 0 }, { col: 5, row: 5 })).toBeNull();
  });

  it('explains movement route step costs, home country bonus, leader bonus, mountain stops, and neutral violations', () => {
    const base = setupHothiorVsMivior('route-math');
    const moveState: GameState = {
      ...base,
      roundOrder: ['p0', 'p1'],
      turnOrderIndex: 0,
      stage: 'movement',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
    };

    // Home country forest (8,17) from Port Lork (9,17) costs 1 MP due to Rule 6.3
    const portLorkFrom = getHex(catalog.map, 9, 17)!;
    const hothiorForest = getHex(catalog.map, 8, 17)!;
    const stepExp = explainTerrainStepCost(
      catalog,
      moveState,
      moveState.counters['port_lork_unit#1']!,
      portLorkFrom,
      hothiorForest,
      'p0',
      true,
    );
    expect(stepExp.passable).toBe(true);
    expect(stepExp.breakdown?.homeCountryBonus).toBe(true);
    expect(stepExp.cost).toBe(1);

    // Leader-assisted movement breakdown (Monarch 7 MP + Army 5 MP)
    const stack = [
      moveState.counters['hothior_monarch#1']!,
      moveState.counters['port_lork_unit#1']!,
    ];
    const reachable = findReachableHexes(moveState, catalog, 'p0', stack);
    const farDest = Array.from(reachable.values()).find((d) => d.cost === 6 || d.cost === 7);
    expect(farDest).toBeDefined();

    const route = explainMovementRoute(moveState, catalog, 'p0', stack, farDest!);
    expect(route).not.toBeNull();
    expect(route!.usesLeaderBonus).toBe(true);
    expect(route!.baseMp).toBe(5);
    expect(route!.budget).toBe(7);
    expect(route!.steps.length).toBe(farDest!.path.length);

    // Mountain stop explanation at Mivior (6,17) from (7,17)
    const borderState: GameState = {
      ...moveState,
      counters: {
        ...moveState.counters,
        'port_lork_unit#1': {
          ...moveState.counters['port_lork_unit#1']!,
          location: { kind: 'hex', col: 7, row: 17, insideCastle: false },
        },
      },
    };
    const borderReach = findReachableHexes(borderState, catalog, 'p0', [
      borderState.counters['port_lork_unit#1']!,
    ]);
    const mtnDest = borderReach.get(hexKey(6, 17))!;
    const mtnRoute = explainMovementRoute(
      borderState,
      catalog,
      'p0',
      [borderState.counters['port_lork_unit#1']!],
      mtnDest,
    )!;
    expect(mtnRoute.mustStop).toBe(true);
    expect(mtnRoute.remainingAfter).toBe(0);
    expect(mtnRoute.steps[0]?.terms.some((t) => t.label === 'Mountain')).toBe(true);
  });

  it('explains diplomacy odds, hidden vs revealed personalities, blocks, and banishment warnings', () => {
    const base = setupHothiorVsMivior('dip-math');
    const blackmail3 = catalog.diplomacyById.get('blackmail_3_1')!;
    const bribes2 = catalog.diplomacyById.get('bribes_2_1')!;

    // Unrevealed personality keeps modifier hidden
    const hiddenOdds = explainDiplomacyOdds(
      base,
      catalog,
      'p0',
      { ...base.factions.muetar, personalityRevealed: false, personalityCardId: null as unknown as number },
      'activate',
      bribes2,
    );
    expect(hiddenOdds.personalityName).toBe('Hidden');
    expect(hiddenOdds.neededRoll).toBe(4);
    expect(hiddenOdds.successChancePercent).toBe(50);

    // Revealed Gullible + Blackmail(+3) -> mod +4 vs 6+ -> needs 2+, with banishment warning
    const gullibleOdds = explainDiplomacyOdds(
      base,
      catalog,
      'p0',
      {
        ...base.factions.muetar,
        personalityRevealed: true,
        personalityCardId: PERSONALITY_IDS.GULLIBLE,
      },
      'activate',
      blackmail3,
    );
    expect(gullibleOdds.totalModifier).toBe(4);
    expect(gullibleOdds.neededRoll).toBe(2);
    expect(gullibleOdds.banishmentWarning).toContain('banished 4 turn(s)');

    // Loyal blocks deactivation
    const loyalOdds = explainDiplomacyOdds(
      base,
      catalog,
      'p0',
      {
        ...base.factions.immer,
        status: 'allied',
        controllerPlayerId: 'p1',
        personalityRevealed: true,
        personalityCardId: PERSONALITY_IDS.LOYAL,
      },
      'deactivate',
      blackmail3,
    );
    expect(loyalOdds.blockedReason).toContain('Loyal');
    expect(loyalOdds.neededRoll).toBeNull();
  });

  it('computes combat and siege modifier breakdowns matching scenario expectations', () => {
    const passScenario = buildDevScenario('mountain_pass_ambush', catalog);
    const combatMath = computeCombatMath(
      passScenario.state,
      catalog,
      ['hothior_monarch#1', 'port_lork_unit#1', 'port_lork_unit#2', 'tadafat_unit#1', 'tadafat_unit#2'],
      { col: 7, row: 14 },
      'p1',
    );
    expect(combatMath).not.toBeNull();
    expect(combatMath!.attackerUnitCount).toBe(4);
    expect(combatMath!.defenderUnitCount).toBe(2);
    expect(combatMath!.mountainPassDoubled).toBe(true);
    expect(combatMath!.effectiveDefenderStrength).toBe(4);
    expect(combatMath!.totalAttackerMod).toBe(0);
    expect(combatMath!.totalDefenderMod).toBe(0);

    const siegeScenario = buildDevScenario('castle_siege', catalog);
    const siegeMath = computeSiegeMath(siegeScenario.state, catalog, 'p0', 'boran');
    expect(siegeMath).not.toBeNull();
    expect(siegeMath!.valid).toBe(true);
    expect(siegeMath!.besiegingCount).toBe(6);
    expect(siegeMath!.intrinsicDefense).toBe(2);
    expect(siegeMath!.insideDefenderCount).toBe(1);
    expect(siegeMath!.totalDefense).toBe(3);
    expect(siegeMath!.ratioModifier).toBe(1);
    expect(siegeMath!.neededRoll).toBe(5);
    expect(siegeMath!.plunderVp).toBe(10);
  });
});
