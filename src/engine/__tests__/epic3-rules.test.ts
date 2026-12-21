import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { createInitialGameState } from '@/engine/rules/setup';
import { applyAction } from '@/engine/reduce';
import { assertStateInvariants, validateActionTransition } from '@/engine/invariants';
import { getHex, getNeighborCoords } from '@/engine/map/hex-grid';
import { explainMovementRoute, findReachableHexes } from '@/engine/map/pathfinding';
import { explainTerrainStepCost } from '@/engine/map/terrain';
import { listLegalRetreatOptions } from '@/engine/rules/combat';
import { getActivePlayerId } from '@/engine/rules/turns';
import { isAmbassadorAvailable } from '@/engine/rules/diplomacy';
import { PERSONALITY_IDS } from '@/engine/rules/personalities';
import type { GameAction, GameState, HexCoord, RngState } from '@/engine/types';
import { hexKey } from '@/engine/types';

const catalog = loadReferenceCatalog();

function createHothiorVsMivior(seed = 'epic3-seed'): GameState {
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
  };
}

function runCheckedAction(state: GameState, action: GameAction): GameState {
  const res = applyAction(state, action, catalog);
  expect(res.ok, res.ok ? '' : res.reason).toBe(true);
  if (!res.ok) throw new Error(res.reason);
  expect(validateActionTransition(state, action, res.value, catalog)).toEqual([]);
  assertStateInvariants(res.value, catalog);
  return res.value;
}

function findRngForRetreatPredicate(
  state: GameState,
  action: GameAction,
  predicate: (next: GameState) => boolean,
): RngState {
  for (let i = 1; i <= 500; i += 1) {
    const candidate: GameState = {
      ...state,
      rng: {
        version: 1,
        seed: `scan-${i}`,
        s0: i * 1103515245,
        s1: i * 2654435761,
        s2: i * 1597334677,
        s3: i * 2246822519,
        calls: i,
      },
    };
    const res = applyAction(candidate, action, catalog);
    if (res.ok && predicate(res.value)) {
      return candidate.rng;
    }
  }
  throw new Error('Could not find matching RNG state within 500 attempts');
}

describe('Epic 3 — Combat Completeness, Retreats, Leader Movement & Diplomacy Edge Cases', () => {
  it('enforces Rule 25.12.1 combat completeness in closeAttackDeclarations (including split attacks and mixed port hexes)', () => {
    const base = createHothiorVsMivior('epic3-25-12-1');
    const combatBase: GameState = {
      ...base,
      stage: 'combat',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      counters: {
        ...base.counters,
        'port_lork_unit#1': {
          ...base.counters['port_lork_unit#1']!,
          location: { kind: 'hex', col: 12, row: 16, insideCastle: false },
        },
        'port_lork_unit#2': {
          ...base.counters['port_lork_unit#2']!,
          location: { kind: 'hex', col: 12, row: 16, insideCastle: false },
        },
        'colist_unit#1': {
          ...base.counters['colist_unit#1']!,
          location: { kind: 'hex', col: 13, row: 16, insideCastle: false },
        },
        'colist_unit#2': {
          ...base.counters['colist_unit#2']!,
          location: { kind: 'hex', col: 12, row: 17, insideCastle: false },
        },
      },
    };

    // Only 1 of the 2 armies at (12, 16) declares an attack on (13, 16)
    const partialDecl = runCheckedAction(combatBase, {
      type: 'declareAttack',
      playerId: 'p0',
      attackerCounterIds: ['port_lork_unit#1'],
      targetHex: { col: 13, row: 16 },
    });

    // Closing declarations must fail per Rule 25.12.1 because port_lork_unit#2 is unassigned in (12, 16)
    const prematureClose = applyAction(
      partialDecl,
      { type: 'closeAttackDeclarations', playerId: 'p0' },
      catalog,
    );
    expect(prematureClose.ok).toBe(false);
    if (!prematureClose.ok) {
      expect(prematureClose.ruleRef).toBe('25.12.1');
    }

    // Rule 25.12.2: Assign the remaining unit at (12, 16) to split onto the second adjacent enemy at (12, 17)
    const splitDecl = runCheckedAction(partialDecl, {
      type: 'declareAttack',
      playerId: 'p0',
      attackerCounterIds: ['port_lork_unit#2'],
      targetHex: { col: 12, row: 17 },
    });
    const closed = runCheckedAction(splitDecl, {
      type: 'closeAttackDeclarations',
      playerId: 'p0',
    });
    expect(closed.turnState.declarationsClosed).toBe(true);

    // Mixed army + fleet at Port Lork (9, 17): army attacks inland enemy at (8, 17) while fleet has no legal sea/coastal target
    const mixedPortState: GameState = {
      ...base,
      stage: 'combat',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      counters: {
        ...base.counters,
        'colist_unit#1': {
          ...base.counters['colist_unit#1']!,
          location: { kind: 'hex', col: 8, row: 17, insideCastle: false },
        },
      },
    };
    const portDecl = runCheckedAction(mixedPortState, {
      type: 'declareAttack',
      playerId: 'p0',
      attackerCounterIds: ['port_lork_unit#1', 'port_lork_unit#2'],
      targetHex: { col: 8, row: 17 },
    });
    // Fleet in (9, 17) cannot attack inland (8, 17), so closeAttackDeclarations must succeed without deadlocking
    const portClosed = runCheckedAction(portDecl, {
      type: 'closeAttackDeclarations',
      playerId: 'p0',
    });
    expect(portClosed.turnState.declarationsClosed).toBe(true);
  });

  it('allows defenders outside their own intact castle to retreat inside it (Rule 17.4.4) without letting attackers advance', () => {
    const base = createHothiorVsMivior('epic3-17-4-4');
    const state: GameState = {
      ...base,
      stage: 'combat',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      counters: {
        ...base.counters,
        // Hothior attackers adjacent to Colist (4, 21)
        'port_lork_unit#1': {
          ...base.counters['port_lork_unit#1']!,
          location: { kind: 'hex', col: 4, row: 20, insideCastle: false },
        },
        'port_lork_unit#2': {
          ...base.counters['port_lork_unit#2']!,
          location: { kind: 'hex', col: 4, row: 20, insideCastle: false },
        },
        // Mivior defenders positioned OUTSIDE their own castle Colist (4, 21)
        'colist_unit#1': {
          ...base.counters['colist_unit#1']!,
          location: { kind: 'hex', col: 4, row: 21, insideCastle: false },
        },
      },
    };

    const decl = runCheckedAction(state, {
      type: 'declareAttack',
      playerId: 'p0',
      attackerCounterIds: ['port_lork_unit#1', 'port_lork_unit#2'],
      targetHex: { col: 4, row: 21 },
    });
    const closed = runCheckedAction(decl, { type: 'closeAttackDeclarations', playerId: 'p0' });
    const battle = runCheckedAction(closed, {
      type: 'resolveBattle',
      playerId: 'p0',
      attackId: closed.turnState.declaredAttacks[0]!.id,
    });

    const pd = battle.pendingDecisions[0];
    expect(pd?.kind).toBe('combat_retreat_choice');
    if (pd?.kind !== 'combat_retreat_choice') return;
    expect(pd.legalDestinations.some((d) => d.col === 4 && d.row === 21)).toBe(true);

    const retreatAction: GameAction = {
      type: 'resolveRetreatChoice',
      playerId: 'p1',
      attemptRetreat: true,
      destination: { col: 4, row: 21 },
    };
    const winningRng = findRngForRetreatPredicate(
      battle,
      retreatAction,
      (next) =>
        next.counters['colist_unit#1']?.location.kind === 'hex' &&
        next.counters['colist_unit#1'].location.insideCastle === true,
    );

    const retreated = runCheckedAction({ ...battle, rng: winningRng }, retreatAction);
    expect(retreated.counters['colist_unit#1']!.location).toEqual({
      kind: 'hex',
      col: 4,
      row: 21,
      insideCastle: true,
    });
    expect(retreated.counters['colist_unit#1']!.hasRetreated).toBe(true);
    // Attackers must NOT be offered advance into an intact enemy castle
    expect(retreated.pendingDecisions).toHaveLength(0);
  });

  it('implements allied displacement on retreat (Rules 25.2.6-25.2.8) and forbids place-swapping', () => {
    const base = createHothiorVsMivior('epic3-displacement');
    const center: HexCoord = { col: 11, row: 16 };
    const neighbors = getNeighborCoords(catalog.map, center.col, center.row);
    const allyHex = neighbors[0]!;
    const allyNeighbors = getNeighborCoords(catalog.map, allyHex.col, allyHex.row);
    const dispHex = allyNeighbors.find(
      (n) =>
        !(n.col === center.col && n.row === center.row) &&
        !neighbors.some((cn) => cn.col === n.col && cn.row === n.row),
    )!;
    expect(dispHex).toBeDefined();

    // Activate Immer for p0 so Immer unit is a friendly allied kingdom (cannot stack with Hothior per Rule 24.2.2)
    const withImmerAlly: GameState = {
      ...base,
      stage: 'combat',
      roundOrder: ['p1', 'p0'],
      turnOrderIndex: 0,
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      factions: {
        ...base.factions,
        immer: { ...base.factions.immer, status: 'allied', controllerPlayerId: 'p0' },
      },
    };

    // Case A: If at least 1 normal open neighbor exists, displacement is NOT offered (Rule 25.2.6)
    const normalAvailableState: GameState = {
      ...withImmerAlly,
      counters: {
        ...withImmerAlly.counters,
        'port_lork_unit#1': {
          ...withImmerAlly.counters['port_lork_unit#1']!,
          location: { kind: 'hex', col: center.col, row: center.row, insideCastle: false },
        },
        'altarr_unit#1': {
          ...withImmerAlly.counters['altarr_unit#1']!,
          ownerPlayerId: 'p0',
          location: { kind: 'hex', col: allyHex.col, row: allyHex.row, insideCastle: false },
        },
      },
    };
    const normalOpts = listLegalRetreatOptions(normalAvailableState, catalog, 'p0', center, [
      normalAvailableState.counters['port_lork_unit#1']!,
    ]);
    expect(normalOpts.legalDestinations.length).toBeGreaterThan(0);
    expect(Object.keys(normalOpts.displacementByDestKey)).toHaveLength(0);

    // Case B: Surround all other neighbors of center with Mivior enemies so ONLY allyHex is non-enemy
    const enemyUnits = [
      'colist_unit#1',
      'colist_unit#2',
      'colist_unit#3',
      'addat_unit#1',
      'addat_unit#2',
    ];
    const surroundedCounters = { ...normalAvailableState.counters };
    const otherNeighbors = neighbors.slice(1);
    otherNeighbors.forEach((nb, idx) => {
      const eid = enemyUnits[idx]!;
      surroundedCounters[eid] = {
        ...surroundedCounters[eid]!,
        location: { kind: 'hex', col: nb.col, row: nb.row, insideCastle: false },
      };
    });
    const surroundedState: GameState = { ...normalAvailableState, counters: surroundedCounters };

    const decl = runCheckedAction(surroundedState, {
      type: 'declareAttack',
      playerId: 'p1',
      attackerCounterIds: [enemyUnits[0]!],
      targetHex: center,
    });
    const closed = runCheckedAction(decl, { type: 'closeAttackDeclarations', playerId: 'p1' });
    const battle = runCheckedAction(closed, {
      type: 'resolveBattle',
      playerId: 'p1',
      attackId: closed.turnState.declaredAttacks[0]!.id,
    });

    const pd = battle.pendingDecisions[0];
    expect(pd?.kind).toBe('combat_retreat_choice');
    if (pd?.kind !== 'combat_retreat_choice') return;
    expect(pd.legalDestinations).toEqual([allyHex]);
    expect(pd.displacementByDestKey?.[hexKey(allyHex.col, allyHex.row)]?.displacedCounterIds).toEqual([
      'altarr_unit#1',
    ]);

    const retreatAct: GameAction = {
      type: 'resolveRetreatChoice',
      playerId: 'p0',
      attemptRetreat: true,
      destination: allyHex,
    };
    const winRng = findRngForRetreatPredicate(
      battle,
      retreatAct,
      (next) =>
        next.counters['port_lork_unit#1']?.location.kind === 'hex' &&
        next.counters['port_lork_unit#1'].location.col === allyHex.col &&
        next.counters['port_lork_unit#1'].location.row === allyHex.row,
    );
    const displacedResult = runCheckedAction({ ...battle, rng: winRng }, retreatAct);
    expect(displacedResult.counters['port_lork_unit#1']!.location).toEqual({
      kind: 'hex',
      col: allyHex.col,
      row: allyHex.row,
      insideCastle: false,
    });
    const displacedLoc = displacedResult.counters['altarr_unit#1']!.location;
    expect(displacedLoc.kind).toBe('hex');
    if (displacedLoc.kind === 'hex') {
      // Must NOT trade places into center (Rule 25.2.8)
      expect(displacedLoc.col === center.col && displacedLoc.row === center.row).toBe(false);
    }

    // Case C: Block every neighbor of allyHex except center -> place-swap forbidden (Rule 25.2.8)
    const noSwapCounters = { ...surroundedCounters };
    const blockers = ['addat_unit#3', 'boliske_unit#1', 'boliske_unit#2', 'boran_unit#1'];
    let blockerIdx = 0;
    for (const nb of allyNeighbors) {
      if (nb.col === center.col && nb.row === center.row) continue;
      const alreadyOccupied = Object.values(noSwapCounters).some(
        (c) =>
          c.location.kind === 'hex' && c.location.col === nb.col && c.location.row === nb.row,
      );
      if (alreadyOccupied) continue;
      const bid = blockers[blockerIdx++]!;
      noSwapCounters[bid] = {
        ...noSwapCounters[bid]!,
        location: { kind: 'hex', col: nb.col, row: nb.row, insideCastle: false },
      };
    }
    const noSwapState: GameState = { ...surroundedState, counters: noSwapCounters };
    const noSwapOpts = listLegalRetreatOptions(noSwapState, catalog, 'p0', center, [
      noSwapState.counters['port_lork_unit#1']!,
    ]);
    expect(noSwapOpts.legalDestinations).toEqual([]);
  });

  it('supports partial mixed-stack retreat (Rule 25.2.3: non-humans roll 3+ if humans fail 4+)', () => {
    const base = createHothiorVsMivior('epic3-mixed-retreat');
    const mixedBase: GameState = {
      ...base,
      roundOrder: ['p1', 'p0'],
      turnOrderIndex: 0,
      stage: 'combat',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      factions: {
        ...base.factions,
        neuth: { ...base.factions.neuth, status: 'allied', controllerPlayerId: 'p0' },
      },
      counters: {
        ...base.counters,
        'colist_unit#1': {
          ...base.counters['colist_unit#1']!,
          location: { kind: 'hex', col: 7, row: 17, insideCastle: false },
        },
        'ider_bolis_unit#1': {
          ...base.counters['ider_bolis_unit#1']!,
          ownerPlayerId: 'p0',
          location: { kind: 'hex', col: 8, row: 17, insideCastle: false },
        },
        'merc_army#1': {
          ...base.counters['merc_army#1']!,
          ownerPlayerId: 'p0',
          location: { kind: 'hex', col: 8, row: 17, insideCastle: false },
        },
      },
    };

    const decl = runCheckedAction(mixedBase, {
      type: 'declareAttack',
      playerId: 'p1',
      attackerCounterIds: ['colist_unit#1'],
      targetHex: { col: 8, row: 17 },
    });
    const closed = runCheckedAction(decl, { type: 'closeAttackDeclarations', playerId: 'p1' });
    const battle = runCheckedAction(closed, {
      type: 'resolveBattle',
      playerId: 'p1',
      attackId: closed.turnState.declaredAttacks[0]!.id,
    });

    const retreatDest: HexCoord = { col: 9, row: 16 };
    const retreatAct: GameAction = {
      type: 'resolveRetreatChoice',
      playerId: 'p0',
      attemptRetreat: true,
      destination: retreatDest,
    };

    // 1. Human succeeds 4+ -> whole mixed stack retreats together
    const bothRetreatRng = findRngForRetreatPredicate(
      battle,
      retreatAct,
      (next) =>
        next.counters['merc_army#1']?.location.kind === 'hex' &&
        next.counters['merc_army#1'].location.col === retreatDest.col &&
        next.counters['merc_army#1'].location.row === retreatDest.row &&
        next.counters['ider_bolis_unit#1']?.location.kind === 'hex' &&
        next.counters['ider_bolis_unit#1'].location.col === retreatDest.col &&
        next.counters['ider_bolis_unit#1'].location.row === retreatDest.row,
    );
    const bothRetreated = runCheckedAction({ ...battle, rng: bothRetreatRng }, retreatAct);
    expect(bothRetreated.log[bothRetreated.log.length - 1]?.message).toContain(
      'retreated before combat',
    );

    // 2. Human fails 4+ AND non-human succeeds 3+ -> Neuth retreats while mercenary fights
    const partialRng = findRngForRetreatPredicate(
      battle,
      retreatAct,
      (next) =>
        next.counters['ider_bolis_unit#1']?.location.kind === 'hex' &&
        next.counters['ider_bolis_unit#1'].location.col === retreatDest.col &&
        next.counters['ider_bolis_unit#1'].location.row === retreatDest.row &&
        next.log.some((l) => l.message.includes('partial retreat before combat')),
    );
    const partial = runCheckedAction({ ...battle, rng: partialRng }, retreatAct);
    expect(partial.counters['ider_bolis_unit#1']!.hasRetreated).toBe(true);
    expect(partial.counters['merc_army#1']!.hasRetreated).toBe(false);
    expect(partial.log.some((l) => l.message.includes('Battle at (8, 17)'))).toBe(true);

    // 3. Both fail -> neither retreats and battle proceeds
    const bothFailRng = findRngForRetreatPredicate(
      battle,
      retreatAct,
      (next) =>
        !next.counters['ider_bolis_unit#1']?.hasRetreated &&
        next.log.some((l) => l.message.includes('humans rolled') && l.message.includes('Battle joined')),
    );
    const bothFailed = runCheckedAction({ ...battle, rng: bothFailRng }, retreatAct);
    expect(bothFailed.log.some((l) => l.message.includes('Battle at (8, 17)'))).toBe(true);
  });

  it('supports multi-hop leader-assisted movement and inherits monarch home-country terrain bonus for mercenaries (Rule 26.3)', () => {
    const base = createHothiorVsMivior('epic3-leader-26-3');
    const moveState: GameState = {
      ...base,
      stage: 'movement',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      factions: {
        ...base.factions,
        immer: { ...base.factions.immer, status: 'allied', controllerPlayerId: 'p0' },
      },
      counters: {
        ...base.counters,
        'merc_army#1': {
          ...base.counters['merc_army#1']!,
          ownerPlayerId: 'p0',
          location: { kind: 'hex', col: 9, row: 17, insideCastle: true },
        },
        'immer_monarch#1': {
          ...base.counters['immer_monarch#1']!,
          ownerPlayerId: 'p0',
          location: { kind: 'hex', col: 10, row: 16, insideCastle: false },
        },
      },
    };

    // Rule 26.3.2: Mercenary alone pays 2 MP for Hothior forest (8, 17); with Hothior Monarch it pays 1 MP
    const portLorkHex = getHex(catalog.map, 9, 17)!;
    const hothiorForest = getHex(catalog.map, 8, 17)!;
    const soloStep = explainTerrainStepCost(
      catalog,
      moveState,
      moveState.counters['merc_army#1']!,
      portLorkHex,
      hothiorForest,
      'p0',
      true,
    );
    expect(soloStep.cost).toBe(2);

    const stackHop1 = [
      moveState.counters['merc_army#1']!,
      moveState.counters['hothior_monarch#1']!,
      moveState.counters['port_lork_unit#1']!,
    ];
    const reach1 = findReachableHexes(moveState, catalog, 'p0', stackHop1);
    const forestDest = reach1.get('8,17')!;
    expect(forestDest.cost).toBe(1);
    const breakdown1 = explainMovementRoute(moveState, catalog, 'p0', stackHop1, forestDest)!;
    expect(breakdown1.usesLeaderBonus).toBe(true);
    expect(breakdown1.steps[0]!.terms.some((t) => t.note === 'Leader home country (Rule 26.3.2)')).toBe(
      true,
    );

    // Hop 1: Move monarch + regular + mercenary to (8, 17) [1 MP]
    const afterHop1 = runCheckedAction(moveState, {
      type: 'moveCounters',
      playerId: 'p0',
      counterIds: ['hothior_monarch#1', 'port_lork_unit#1', 'merc_army#1'],
      to: { col: 8, row: 17 },
    });
    expect(afterHop1.counters['port_lork_unit#1']!.usedLeaderBonus).toBe(true);
    expect(afterHop1.counters['port_lork_unit#1']!.leaderAssistMonarchId).toBe('hothior_monarch#1');

    // Rule 26.3.5: Independent army move after using leader bonus must fail
    const soloAttempt = applyAction(
      afterHop1,
      {
        type: 'moveCounters',
        playerId: 'p0',
        counterIds: ['port_lork_unit#1'],
        to: { col: 9, row: 16 },
      },
      catalog,
    );
    expect(soloAttempt.ok).toBe(false);

    // Hop 2: Move the same stack together via (9,16) -> (10,16) -> (11,16) -> (11,15) [5 MP total]
    const hop2Stack = [
      afterHop1.counters['hothior_monarch#1']!,
      afterHop1.counters['port_lork_unit#1']!,
      afterHop1.counters['merc_army#1']!,
    ];
    const reach2 = findReachableHexes(afterHop1, catalog, 'p0', hop2Stack);
    const hop2Dest = reach2.get('11,15'); // Hothior hill (1 MP with Hothior Monarch!)
    expect(hop2Dest).toBeDefined();
    expect(hop2Dest!.cost).toBe(5);
    const afterHop2 = runCheckedAction(afterHop1, {
      type: 'moveCounters',
      playerId: 'p0',
      counterIds: ['hothior_monarch#1', 'port_lork_unit#1', 'merc_army#1'],
      to: { col: 11, row: 15 },
    });
    expect(afterHop2.counters['hothior_monarch#1']!.movementRemaining).toBe(1);
    expect(afterHop2.counters['port_lork_unit#1']!.movementRemaining).toBe(0);

    // Hop 3: Continue 1 more MP together using monarch's remaining 1 MP even after army MP hit 0
    const hop3Reach = findReachableHexes(afterHop2, catalog, 'p0', [
      afterHop2.counters['hothior_monarch#1']!,
      afterHop2.counters['port_lork_unit#1']!,
      afterHop2.counters['merc_army#1']!,
    ]);
    const hop3Dest = Array.from(hop3Reach.values()).find((d) => d.cost === 1);
    expect(hop3Dest).toBeDefined();
    const afterHop3 = runCheckedAction(afterHop2, {
      type: 'moveCounters',
      playerId: 'p0',
      counterIds: ['hothior_monarch#1', 'port_lork_unit#1', 'merc_army#1'],
      to: { col: hop3Dest!.col, row: hop3Dest!.row },
    });
    expect(afterHop3.counters['hothior_monarch#1']!.movementRemaining).toBe(0);

    // Cannot switch to a different monarch mid-turn after using leader bonus
    const switchAttempt = applyAction(
      {
        ...afterHop1,
        counters: {
          ...afterHop1.counters,
          'immer_monarch#1': {
            ...afterHop1.counters['immer_monarch#1']!,
            location: { kind: 'hex', col: 8, row: 17, insideCastle: false },
          },
        },
      },
      {
        type: 'moveCounters',
        playerId: 'p0',
        counterIds: ['immer_monarch#1', 'merc_army#1'],
        to: { col: 9, row: 16 },
      },
      catalog,
    );
    expect(switchAttempt.ok).toBe(false);

    // Rule 26.3.2 mountain no-stop: Mivior Monarch + Mercenary entering Mivior mountain (6, 16) does NOT stop
    const miviorMountTest: GameState = {
      ...base,
      roundOrder: ['p1', 'p0'],
      turnOrderIndex: 0,
      stage: 'movement',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      counters: {
        ...base.counters,
        'mivior_monarch#1': {
          ...base.counters['mivior_monarch#1']!,
          location: { kind: 'hex', col: 5, row: 16, insideCastle: false },
        },
        'merc_army#2': {
          ...base.counters['merc_army#2']!,
          ownerPlayerId: 'p1',
          location: { kind: 'hex', col: 5, row: 16, insideCastle: false },
        },
      },
    };
    const miviorReach = findReachableHexes(miviorMountTest, catalog, 'p1', [
      miviorMountTest.counters['mivior_monarch#1']!,
      miviorMountTest.counters['merc_army#2']!,
    ]);
    expect(miviorReach.get('6,16')?.mustStop).toBe(false);
    const mercSoloMount = findReachableHexes(miviorMountTest, catalog, 'p1', [
      miviorMountTest.counters['merc_army#2']!,
    ]);
    expect(mercSoloMount.get('6,16')?.mustStop).toBe(true);
  });

  it('mobilizes up to 2 additional reserve regulars per turn for Incompetent (#10) until full', () => {
    const base = createHothiorVsMivior('epic3-incompetent');
    const prevImmerPid = base.factions.immer.personalityCardId;
    const holder = Object.values(base.factions).find(
      (f) => f.id !== 'immer' && f.personalityCardId === PERSONALITY_IDS.INCOMPETENT,
    );
    const factions = { ...base.factions };
    if (holder) {
      factions[holder.id] = { ...holder, personalityCardId: prevImmerPid };
    }
    factions.immer = { ...factions.immer, personalityCardId: PERSONALITY_IDS.INCOMPETENT };

    const dipHand = ['long_orations_2_1', 'long_orations_2_2'];
    const dipState: GameState = {
      ...base,
      stage: 'diplomacy',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true },
      factions,
      diplomacyDeck: base.diplomacyDeck.filter((id) => !dipHand.includes(id)),
      unusedPersonalityCardIds: holder
        ? base.unusedPersonalityCardIds
        : base.unusedPersonalityCardIds.map((id) =>
            id === PERSONALITY_IDS.INCOMPETENT ? (prevImmerPid ?? id) : id,
          ),
      players: {
        ...base.players,
        p0: { ...base.players.p0!, hand: dipHand },
      },
    };

    // Use a deterministic RNG roll that guarantees 6+ with Long Orations (+2, needs 4+)
    const actAction: GameAction = {
      type: 'attemptDiplomacy',
      playerId: 'p0',
      fn: 'activate',
      targetFactionId: 'immer',
      cardId: 'long_orations_2_1',
    };
    const actRng = findRngForRetreatPredicate(
      dipState,
      actAction,
      (next) => next.factions.immer.status === 'allied',
    );
    let cur = runCheckedAction({ ...dipState, rng: actRng }, actAction);

    const countImmer = (s: GameState, kind: 'hex' | 'reserve') =>
      Object.values(s.counters).filter(
        (c) =>
          c.factionId === 'immer' &&
          (c.type === 'army' || c.type === 'fleet') &&
          c.location.kind === kind,
      ).length;

    // Initially only 2 regulars deployed (7 remaining in reserve)
    expect(countImmer(cur, 'hex')).toBe(2);
    expect(countImmer(cur, 'reserve')).toBe(7);

    // Block Muscaster (15, 8) with an enemy army to test adjacent fallback during mobilization
    cur = {
      ...cur,
      counters: {
        ...cur.counters,
        'colist_unit#1': {
          ...cur.counters['colist_unit#1']!,
          location: { kind: 'hex', col: 15, row: 8, insideCastle: false },
        },
      },
    };

    const advanceWholeTurn = (s: GameState, pid: 'p0' | 'p1'): GameState => {
      let t = runCheckedAction(s, { type: 'advanceStage', playerId: pid }); // to siegeResolution
      t = runCheckedAction(t, { type: 'advanceStage', playerId: pid }); // to movement
      t = runCheckedAction(t, { type: 'advanceStage', playerId: pid }); // to combat
      t = runCheckedAction(t, { type: 'endPlayerTurn', playerId: pid });
      return t;
    };
    const playDummyTurn = (s: GameState, pid: 'p0' | 'p1'): GameState => {
      let t = runCheckedAction(s, { type: 'rollRandomEvent', playerId: pid });
      while (t.pendingDecisions.length > 0) {
        const pd = t.pendingDecisions[0]!;
        if (pd.kind === 'event_loss_choice') {
          t = runCheckedAction(t, {
            type: 'resolveEventLoss',
            playerId: pid,
            counterId: pd.eligibleCounterIds[0]!,
          });
        } else if (pd.kind === 'event_replacement_choice') {
          t = runCheckedAction(t, {
            type: 'resolveEventReplacement',
            playerId: pid,
            choice: { kind: 'skip' },
          });
        }
      }
      t = runCheckedAction(t, { type: 'advanceStage', playerId: pid });
      t = runCheckedAction(t, { type: 'drawDiplomacyCard', playerId: pid });
      t = runCheckedAction(t, { type: 'advanceStage', playerId: pid });
      t = runCheckedAction(t, { type: 'skipDiplomacy', playerId: pid });
      return advanceWholeTurn(t, pid);
    };

    // Finish p0 round 1 -> advance until p0's next turn starts (forces 4 deployed)
    cur = advanceWholeTurn(cur, 'p0');
    while (getActivePlayerId(cur) !== 'p0') {
      cur = playDummyTurn(cur, getActivePlayerId(cur) as 'p0' | 'p1');
    }
    expect(countImmer(cur, 'hex')).toBe(4);
    expect(countImmer(cur, 'reserve')).toBe(5);

    // Advance more turns until all 9 Immer regulars are mobilized
    for (const expected of [6, 8, 9]) {
      cur = playDummyTurn(cur, 'p0');
      while (getActivePlayerId(cur) !== 'p0') {
        cur = playDummyTurn(cur, getActivePlayerId(cur) as 'p0' | 'p1');
      }
      expect(countImmer(cur, 'hex')).toBe(expected);
    }
    expect(countImmer(cur, 'reserve')).toBe(0);
  });

  it('grants 1 movement phase grace after ally deactivation (Rule 12.6.5) and penalizes un-evacuated or outside entries', () => {
    const base = createHothiorVsMivior('epic3-grace-12-6-5');
    const prevMuetarPid = base.factions.muetar.personalityCardId;
    const holder = Object.values(base.factions).find(
      (f) => f.id !== 'muetar' && f.personalityCardId === PERSONALITY_IDS.INDOLENT,
    );
    const factions = { ...base.factions };
    if (holder) factions[holder.id] = { ...holder, personalityCardId: prevMuetarPid };
    factions.muetar = {
      ...factions.muetar,
      personalityCardId: PERSONALITY_IDS.INDOLENT,
      status: 'allied',
      controllerPlayerId: 'p1',
    };

    const startState: GameState = {
      ...base,
      stage: 'diplomacy',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true },
      factions,
      diplomacyDeck: base.diplomacyDeck.filter((id) => id !== 'blackmail_3_1'),
      players: {
        ...base.players,
        p0: { ...base.players.p0!, hand: ['blackmail_3_1'] },
      },
      counters: {
        ...base.counters,
        // p1 Mivior unit stationed inside Muetar territory (19, 12)
        'colist_unit#1': {
          ...base.counters['colist_unit#1']!,
          location: { kind: 'hex', col: 19, row: 12, insideCastle: false },
        },
        // p1 Mivior unit stationed outside Muetar at (17, 12)
        'colist_unit#2': {
          ...base.counters['colist_unit#2']!,
          location: { kind: 'hex', col: 17, row: 12, insideCastle: false },
        },
      },
    };

    const deactAct: GameAction = {
      type: 'attemptDiplomacy',
      playerId: 'p0',
      fn: 'deactivate',
      targetFactionId: 'muetar',
      cardId: 'blackmail_3_1',
    };
    const deactRng = findRngForRetreatPredicate(
      startState,
      deactAct,
      (next) => next.factions.muetar.status === 'neutral',
    );
    let cur = runCheckedAction({ ...startState, rng: deactRng }, deactAct);
    expect(cur.factions.muetar.deactivationGracePlayerIds).toContain('p1');

    // Advance p0 to end turn -> p1 begins turn
    cur = runCheckedAction(cur, { type: 'advanceStage', playerId: 'p0' });
    cur = runCheckedAction(cur, { type: 'advanceStage', playerId: 'p0' });
    cur = runCheckedAction(cur, { type: 'advanceStage', playerId: 'p0' });
    cur = runCheckedAction(cur, { type: 'endPlayerTurn', playerId: 'p0' });

    const p1Movement: GameState = {
      ...cur,
      stage: 'movement',
      turnState: { ...cur.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
    };

    // Subcase A: colist_unit#1 exits Muetar via (18, 12) -> (17, 12) with 0 penalty
    const exitReach = findReachableHexes(p1Movement, catalog, 'p1', [
      p1Movement.counters['colist_unit#1']!,
    ]);
    const exitDest = exitReach.get('17,12')!;
    const exitExplain = explainMovementRoute(
      p1Movement,
      catalog,
      'p1',
      [p1Movement.counters['colist_unit#1']!],
      exitDest,
    )!;
    expect(exitExplain.borderViolations).toEqual([]);

    const exited = runCheckedAction(p1Movement, {
      type: 'moveCounters',
      playerId: 'p1',
      counterIds: ['colist_unit#1'],
      to: { col: 17, row: 12 },
    });
    expect(exited.factions.muetar.diplomaticPenalties.p1 ?? 0).toBe(0);
    const afterExitMoveStage = runCheckedAction(exited, { type: 'advanceStage', playerId: 'p1' });
    expect(afterExitMoveStage.factions.muetar.diplomaticPenalties.p1 ?? 0).toBe(0);
    expect(afterExitMoveStage.factions.muetar.deactivationGracePlayerIds).not.toContain('p1');

    // Subcase B: Failing to exit before Step E ends applies -1 penalty
    const stayedInside = runCheckedAction(p1Movement, { type: 'advanceStage', playerId: 'p1' });
    expect(stayedInside.factions.muetar.diplomaticPenalties.p1).toBe(1);
    expect(stayedInside.factions.muetar.deactivationGracePlayerIds).not.toContain('p1');

    // Subcase C: Unit starting OUTSIDE Muetar entering (18, 12) still triggers penalty immediately
    const enteredFromOutside = runCheckedAction(p1Movement, {
      type: 'moveCounters',
      playerId: 'p1',
      counterIds: ['colist_unit#2'],
      to: { col: 18, row: 12 },
    });
    expect(enteredFromOutside.factions.muetar.diplomaticPenalties.p1).toBe(1);

    // Subcase D: Untimely Death (2d6=2) and Assassination also grant deactivationGracePlayerIds when occupied
    const assnState: GameState = {
      ...startState,
      factions: {
        ...startState.factions,
        muetar: { ...startState.factions.muetar, status: 'allied', controllerPlayerId: 'p1' },
      },
    };
    const assnAct: GameAction = {
      type: 'attemptDiplomacy',
      playerId: 'p0',
      fn: 'assassinate',
      targetFactionId: 'muetar',
    };
    const assnWinRng = findRngForRetreatPredicate(
      assnState,
      assnAct,
      (next) => next.factions.muetar.status === 'confused',
    );
    const assnDone = runCheckedAction({ ...assnState, rng: assnWinRng }, assnAct);
    expect(assnDone.factions.muetar.deactivationGracePlayerIds).toContain('p1');

    const eventState: GameState = {
      ...base,
      roundOrder: ['p1', 'p0'],
      turnOrderIndex: 0,
      stage: 'rollEvents',
      factions: {
        ...base.factions,
        muetar: { ...base.factions.muetar, status: 'allied', controllerPlayerId: 'p1' },
      },
      counters: {
        ...base.counters,
        'colist_unit#1': {
          ...base.counters['colist_unit#1']!,
          location: { kind: 'hex', col: 19, row: 12, insideCastle: false },
        },
      },
    };
    const eventAct: GameAction = { type: 'rollRandomEvent', playerId: 'p1' };
    const untimelyRng = findRngForRetreatPredicate(
      eventState,
      eventAct,
      (next) => next.turnState.lastEvent?.total === 2,
    );
    const untimelyDone = runCheckedAction({ ...eventState, rng: untimelyRng }, eventAct);
    expect(untimelyDone.factions.muetar.status).toBe('confused');
    expect(untimelyDone.factions.muetar.deactivationGracePlayerIds).toContain('p1');
  });

  it('handles blocked ambassador return (Rule 12.1.5: royal castle -> monarch hex -> held off-map -> recovery)', () => {
    const base = createHothiorVsMivior('epic3-ambassador-12-1-5');
    const safeDip: GameState = {
      ...base,
      stage: 'diplomacy',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true },
    };

    // 1. Royal castle Port Lork (9, 17) safe -> ambassador returns inside royal castle
    const safeRes = runCheckedAction(safeDip, {
      type: 'attemptDiplomacy',
      playerId: 'p0',
      fn: 'activate',
      targetFactionId: 'pon',
    });
    expect(safeRes.counters['hothior_ambassador#1']!.location).toEqual({
      kind: 'hex',
      col: 9,
      row: 17,
      insideCastle: true,
    });

    // 2. Royal castle under siege while monarch is outside at (10, 16) -> returns to monarch's hex
    const siegeMonarchOutside: GameState = {
      ...safeDip,
      activeSieges: {
        port_lork: { castleId: 'port_lork', besiegerPlayerId: 'p1', declaredRound: 1 },
      },
      counters: {
        ...safeDip.counters,
        'hothior_monarch#1': {
          ...safeDip.counters['hothior_monarch#1']!,
          location: { kind: 'hex', col: 10, row: 16, insideCastle: false },
        },
        'colist_unit#1': {
          ...safeDip.counters['colist_unit#1']!,
          location: { kind: 'hex', col: 8, row: 17, insideCastle: false },
        },
        'colist_unit#2': {
          ...safeDip.counters['colist_unit#2']!,
          location: { kind: 'hex', col: 9, row: 16, insideCastle: false },
        },
        'colist_unit#3': {
          ...safeDip.counters['colist_unit#3']!,
          location: { kind: 'hex', col: 10, row: 17, insideCastle: false },
        },
        'addat_unit#1': {
          ...safeDip.counters['addat_unit#1']!,
          location: { kind: 'hex', col: 10, row: 17, insideCastle: false },
        },
        'addat_unit#2': {
          ...safeDip.counters['addat_unit#2']!,
          location: { kind: 'hex', col: 10, row: 17, insideCastle: false },
        },
        'colist_fleet#1': {
          ...safeDip.counters['colist_fleet#1']!,
          location: { kind: 'hex', col: 9, row: 18, insideCastle: false },
        },
      },
    };
    const fallbackMonarchRes = runCheckedAction(siegeMonarchOutside, {
      type: 'attemptDiplomacy',
      playerId: 'p0',
      fn: 'activate',
      targetFactionId: 'pon',
    });
    expect(fallbackMonarchRes.counters['hothior_ambassador#1']!.location).toEqual({
      kind: 'hex',
      col: 10,
      row: 16,
      insideCastle: false,
    });

    // 3. Royal castle under siege AND monarch is inside the besieged royal castle -> held off-map in reserve
    const siegeMonarchInside: GameState = {
      ...siegeMonarchOutside,
      counters: {
        ...siegeMonarchOutside.counters,
        'hothior_monarch#1': {
          ...siegeMonarchOutside.counters['hothior_monarch#1']!,
          location: { kind: 'hex', col: 9, row: 17, insideCastle: true },
        },
      },
    };
    const offMapRes = runCheckedAction(siegeMonarchInside, {
      type: 'attemptDiplomacy',
      playerId: 'p0',
      fn: 'activate',
      targetFactionId: 'pon',
    });
    expect(offMapRes.counters['hothior_ambassador#1']!.location).toEqual({ kind: 'reserve' });
    expect(offMapRes.counters['hothior_ambassador#1']!.ownerPlayerId).toBe('p0');
    expect(isAmbassadorAvailable(offMapRes, 'p0')).toBe(true);

    // Once siege lifts and p0 starts next turn, ambassador automatically returns to Port Lork (9, 17)
    let liftAndEnd: GameState = {
      ...offMapRes,
      activeSieges: {},
      counters: {
        ...offMapRes.counters,
        'colist_unit#1': {
          ...offMapRes.counters['colist_unit#1']!,
          location: { kind: 'hex', col: 4, row: 21, insideCastle: true },
        },
      },
    };
    liftAndEnd = runCheckedAction(liftAndEnd, { type: 'advanceStage', playerId: 'p0' });
    liftAndEnd = runCheckedAction(liftAndEnd, { type: 'advanceStage', playerId: 'p0' });
    liftAndEnd = runCheckedAction(liftAndEnd, { type: 'advanceStage', playerId: 'p0' });
    liftAndEnd = runCheckedAction(liftAndEnd, { type: 'endPlayerTurn', playerId: 'p0' });
    while (getActivePlayerId(liftAndEnd) !== 'p0') {
      const pid = getActivePlayerId(liftAndEnd) as 'p0' | 'p1';
      liftAndEnd = runCheckedAction(liftAndEnd, { type: 'rollRandomEvent', playerId: pid });
      while (liftAndEnd.pendingDecisions.length > 0) {
        const pd = liftAndEnd.pendingDecisions[0]!;
        if (pd.kind === 'event_loss_choice') {
          liftAndEnd = runCheckedAction(liftAndEnd, {
            type: 'resolveEventLoss',
            playerId: pid,
            counterId: pd.eligibleCounterIds[0]!,
          });
        } else if (pd.kind === 'event_replacement_choice') {
          liftAndEnd = runCheckedAction(liftAndEnd, {
            type: 'resolveEventReplacement',
            playerId: pid,
            choice: { kind: 'skip' },
          });
        }
      }
      liftAndEnd = runCheckedAction(liftAndEnd, { type: 'advanceStage', playerId: pid });
      liftAndEnd = runCheckedAction(liftAndEnd, { type: 'drawDiplomacyCard', playerId: pid });
      liftAndEnd = runCheckedAction(liftAndEnd, { type: 'advanceStage', playerId: pid });
      liftAndEnd = runCheckedAction(liftAndEnd, { type: 'skipDiplomacy', playerId: pid });
      liftAndEnd = runCheckedAction(liftAndEnd, { type: 'advanceStage', playerId: pid });
      liftAndEnd = runCheckedAction(liftAndEnd, { type: 'advanceStage', playerId: pid });
      liftAndEnd = runCheckedAction(liftAndEnd, { type: 'advanceStage', playerId: pid });
      liftAndEnd = runCheckedAction(liftAndEnd, { type: 'endPlayerTurn', playerId: pid });
    }
    expect(liftAndEnd.counters['hothior_ambassador#1']!.location).toEqual({
      kind: 'hex',
      col: 9,
      row: 17,
      insideCastle: true,
    });

    // 4. Ambassador duel death enters scheduledReturn and recovers at returnRound
    const duelAct: GameAction = {
      type: 'attemptDiplomacy',
      playerId: 'p0',
      fn: 'duel',
      targetPlayerId: 'p1',
    };
    const p0DiesRng = findRngForRetreatPredicate(
      safeDip,
      duelAct,
      (next) => next.counters['hothior_ambassador#1']?.location.kind === 'scheduledReturn',
    );
    const died = runCheckedAction({ ...safeDip, rng: p0DiesRng }, duelAct);
    expect(died.counters['hothior_ambassador#1']!.location).toEqual({
      kind: 'scheduledReturn',
      returnRound: 4,
      returnPlayerId: 'p0',
    });
    expect(isAmbassadorAvailable(died, 'p0')).toBe(false);

    // Jump to end of Round 3 p1 turn -> start of Round 4 p0 turn triggers recovery
    const beforeRound4: GameState = {
      ...died,
      round: 3,
      roundOrder: ['p0', 'p1'],
      turnOrderIndex: 1,
      stage: 'combat',
      turnState: { ...died.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
    };
    // Find rng for round 4 order starting with p0
    const endR3Act: GameAction = { type: 'endPlayerTurn', playerId: 'p1' };
    const p0FirstRng = findRngForRetreatPredicate(
      beforeRound4,
      endR3Act,
      (next) => next.round === 4 && next.roundOrder[0] === 'p0',
    );
    const round4Start = runCheckedAction({ ...beforeRound4, rng: p0FirstRng }, endR3Act);
    expect(round4Start.counters['hothior_ambassador#1']!.location).toEqual({
      kind: 'hex',
      col: 9,
      row: 17,
      insideCastle: true,
    });
    expect(isAmbassadorAvailable(round4Start, 'p0')).toBe(true);
  });
});
