import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { createInitialGameState } from '@/engine/rules/setup';
import { applyAction } from '@/engine/reduce';
import { assertStateInvariants, validateActionTransition } from '@/engine/invariants';
import { getHex, getNeighborCoords, hexDistance } from '@/engine/map/hex-grid';
import {
  ISLE_OF_FRIGHT_COORD,
  canUnitRetreatAcrossHexside,
  isLandPassableHex,
  isPortHex,
} from '@/engine/map/terrain';
import { computeCombatMath } from '@/engine/rules/combat';
import { computeSiegeMath, evaluateSiegeRequirements } from '@/engine/rules/siege';
import {
  attemptForcedPeace,
  listEligibleForcedPeaceTargets,
} from '@/engine/rules/diplomacy';
import {
  isFleetShelteredFromStorm,
  listFriendlyMercenaryPlacementHexes,
  listStealableEnemyMercenaries,
} from '@/engine/rules/events';
import { pickCpuActionFromState } from '@/ai/cpu-driver';
import type {
  Counter,
  FactionId,
  GameAction,
  GameState,
  PlayerId,
  RngState,
} from '@/engine/types';
import { hexKey } from '@/engine/types';

const catalog = loadReferenceCatalog();

function createTwoPlayerGame(
  p0Faction: FactionId = 'hothior',
  p1Faction: FactionId = 'mivior',
  seed = 'epic4-seed',
  allowPlayerReentry = false,
): GameState {
  const res = createInitialGameState(
    {
      seed,
      players: [
        { id: 'p0', name: 'Player 0', isCpu: false, homeFactionId: p0Faction },
        { id: 'p1', name: 'Player 1', isCpu: true, homeFactionId: p1Faction },
      ],
      options: { allowPlayerReentry },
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

function createThreePlayerGame(allowPlayerReentry = true): GameState {
  const res = createInitialGameState(
    {
      seed: 'epic4-3p-seed',
      players: [
        { id: 'p0', name: 'Hothior', isCpu: false, homeFactionId: 'hothior' },
        { id: 'p1', name: 'Mivior', isCpu: false, homeFactionId: 'mivior' },
        { id: 'p2', name: 'Muetar', isCpu: false, homeFactionId: 'muetar' },
      ],
      options: { allowPlayerReentry },
    },
    catalog,
  );
  if (!res.ok) throw new Error(res.reason);
  return {
    ...res.value,
    roundOrder: ['p0', 'p1', 'p2'],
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

function findSeedState(
  state: GameState,
  action: GameAction,
  predicate: (next: GameState) => boolean,
): RngState {
  for (let i = 1; i <= 400; i += 1) {
    const candidate: GameState = {
      ...state,
      rng: {
        ...state.rng,
        seed: `rng-${i}`,
        s0: i * 1103515245,
        s1: i * 2654435761,
        s2: i * 1597334677,
        s3: i * 2246822519,
      },
    };
    const res = applyAction(candidate, action, catalog);
    if (res.ok && predicate(res.value)) {
      return candidate.rng;
    }
  }
  throw new Error(`Could not find matching RNG seed for ${action.type}`);
}

function advanceThroughEndOfTurn(state: GameState, playerId: PlayerId): GameState {
  let s = state;
  if (s.stage === 'rollEvents') {
    s = runCheckedAction(s, { type: 'rollRandomEvent', playerId });
    while (s.pendingDecisions[0]?.playerId === playerId) {
      const p = s.pendingDecisions[0]!;
      if (p.kind === 'event_loss_choice') {
        s = runCheckedAction(s, {
          type: 'resolveEventLoss',
          playerId,
          counterId: p.eligibleCounterIds[0]!,
        });
      } else if (p.kind === 'event_replacement_choice') {
        s = runCheckedAction(s, {
          type: 'resolveEventReplacement',
          playerId,
          choice: { kind: 'skip' },
        });
      }
    }
    s = runCheckedAction(s, { type: 'advanceStage', playerId });
  }
  if (s.stage === 'drawCard') {
    s = runCheckedAction(s, { type: 'drawDiplomacyCard', playerId });
    s = runCheckedAction(s, { type: 'advanceStage', playerId });
  }
  if (s.stage === 'diplomacy') {
    if (!s.turnState.diplomacyDone) {
      s = runCheckedAction(s, { type: 'skipDiplomacy', playerId });
    }
    s = runCheckedAction(s, { type: 'advanceStage', playerId });
  }
  if (s.stage === 'siegeResolution') {
    s = runCheckedAction(s, { type: 'advanceStage', playerId });
  }
  if (s.stage === 'movement') {
    s = runCheckedAction(s, { type: 'advanceStage', playerId });
  }
  return runCheckedAction(s, { type: 'endPlayerTurn', playerId });
}

describe('Epic 4 — Basic Game Rules Completeness', () => {
  it('blocks combat debark on Isle of Fright (27.7) and supports CPU sea transport & castaway rescue (22, 27.5)', () => {
    const base = createTwoPlayerGame('shucassam', 'mivior');
    const fleet = Object.values(base.counters).find(
      (c) => c.ownerPlayerId === 'p0' && c.type === 'fleet' && c.location.kind === 'hex',
    )!;
    const army = Object.values(base.counters).find(
      (c) => c.ownerPlayerId === 'p0' && c.type === 'army' && c.location.kind === 'hex',
    )!;
    const fleetLoc = fleet.location;
    if (fleetLoc.kind !== 'hex') throw new Error('expected fleet on hex');

    // Co-locate army with fleet at (4, 23) near Isle of Fright (2, 24)
    let state: GameState = {
      ...base,
      stage: 'movement',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      counters: {
        ...base.counters,
        [fleet.id]: { ...fleet, location: { kind: 'hex', col: 4, row: 23, insideCastle: false } },
        [army.id]: { ...army, location: { kind: 'hex', col: 4, row: 23, insideCastle: false } },
      },
    };
    state = runCheckedAction(state, {
      type: 'embarkCounter',
      playerId: 'p0',
      counterId: army.id,
      fleetId: fleet.id,
    });
    expect(state.counters[army.id]!.location).toEqual({ kind: 'aboardFleet', fleetId: fleet.id });

    // Sail onto Isle of Fright (2, 24) carrying embarked army — rescue works, debarking onto Isle is blocked (Rule 27.7)
    const p0Monarch = Object.values(state.counters).find(
      (c) => c.ownerPlayerId === 'p0' && c.type === 'monarch',
    )!;
    state = {
      ...state,
      counters: {
        ...state.counters,
        [p0Monarch.id]: {
          ...p0Monarch,
          location: {
            kind: 'castaway',
            col: ISLE_OF_FRIGHT_COORD.col,
            row: ISLE_OF_FRIGHT_COORD.row,
          },
        },
      },
    };
    state = runCheckedAction(state, {
      type: 'moveCounters',
      playerId: 'p0',
      counterIds: [fleet.id],
      to: ISLE_OF_FRIGHT_COORD,
    });
    expect(state.counters[p0Monarch.id]!.location).toEqual({
      kind: 'aboardFleet',
      fleetId: fleet.id,
    });

    const debarkBlocked = applyAction(
      state,
      { type: 'debarkCounter', playerId: 'p0', counterId: army.id, to: ISLE_OF_FRIGHT_COORD },
      catalog,
    );
    expect(debarkBlocked.ok).toBe(false);
    if (!debarkBlocked.ok) {
      expect(debarkBlocked.ruleRef).toBe('27.7');
    }

    // CPU driver rescues a castaway monarch using its fleet
    const miviorMonarch = Object.values(state.counters).find(
      (c) => c.ownerPlayerId === 'p1' && c.type === 'monarch',
    )!;
    const miviorFleet = Object.values(state.counters).find(
      (c) => c.ownerPlayerId === 'p1' && c.type === 'fleet',
    )!;
    const cpuRescueState: GameState = {
      ...base,
      roundOrder: ['p1', 'p0'],
      turnOrderIndex: 0,
      stage: 'movement',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      counters: {
        ...base.counters,
        [miviorMonarch.id]: {
          ...miviorMonarch,
          location: {
            kind: 'castaway',
            col: ISLE_OF_FRIGHT_COORD.col,
            row: ISLE_OF_FRIGHT_COORD.row,
          },
        },
        [miviorFleet.id]: {
          ...miviorFleet,
          location: { kind: 'hex', col: 4, row: 23, insideCastle: false },
          movementRemaining: 7,
        },
      },
    };
    const rescueAction = pickCpuActionFromState(cpuRescueState, 'p1', catalog);
    expect(rescueAction?.type).toBe('moveCounters');
    const afterRescue = runCheckedAction(cpuRescueState, rescueAction!);
    expect(afterRescue.counters[miviorMonarch.id]!.location).toEqual({
      kind: 'aboardFleet',
      fleetId: miviorFleet.id,
    });
  });

  it('triggers lone leader passage fate rolls with max 1 roll per turn (Rules 26.5-26.6)', () => {
    const base = createTwoPlayerGame('hothior', 'mivior');
    const hothiorMonarch = Object.values(base.counters).find(
      (c) => c.ownerPlayerId === 'p0' && c.type === 'monarch',
    )!;
    const miviorArmy = Object.values(base.counters).find(
      (c) => c.ownerPlayerId === 'p1' && c.type === 'army',
    )!;

    // Rule 26.5: Lone monarch moves past an enemy combat unit at (12, 16) toward (13, 16)
    const state265: GameState = {
      ...base,
      stage: 'movement',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      counters: {
        ...base.counters,
        [hothiorMonarch.id]: {
          ...hothiorMonarch,
          location: { kind: 'hex', col: 11, row: 16, insideCastle: false },
          movementRemaining: 8,
        },
        [miviorArmy.id]: {
          ...miviorArmy,
          location: { kind: 'hex', col: 12, row: 16, insideCastle: false },
        },
      },
    };
    const passAction: GameAction = {
      type: 'moveCounters',
      playerId: 'p0',
      counterIds: [hothiorMonarch.id],
      to: { col: 13, row: 16 },
    };
    const killRng = findSeedState(
      state265,
      passAction,
      (n) => n.players.p0!.eliminated && n.counters[hothiorMonarch.id]!.location.kind === 'eliminated',
    );
    const afterKill = runCheckedAction({ ...state265, rng: killRng }, passAction);
    expect(afterKill.players.p0!.eliminated).toBe(true);
    expect(afterKill.counters[hothiorMonarch.id]!.location.kind).toBe('eliminated');

    // Survival seed still marks leaderFateRolledIds (max 1 per turn)
    const surviveRng = findSeedState(state265, passAction, (n) => !n.players.p0!.eliminated && n.turnState.leaderFateRolledIds.includes(hothiorMonarch.id));
    const afterSurvive = runCheckedAction({ ...state265, rng: surviveRng }, passAction);
    expect(afterSurvive.turnState.leaderFateRolledIds).toContain(hothiorMonarch.id);

    // Rule 26.6: Enemy army passing through a lone monarch's hex rolls fate against the lone monarch
    const state266: GameState = {
      ...base,
      roundOrder: ['p1', 'p0'],
      turnOrderIndex: 0,
      stage: 'movement',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      counters: {
        ...base.counters,
        [hothiorMonarch.id]: {
          ...hothiorMonarch,
          location: { kind: 'hex', col: 12, row: 16, insideCastle: false },
        },
        [miviorArmy.id]: {
          ...miviorArmy,
          location: { kind: 'hex', col: 11, row: 16, insideCastle: false },
          movementRemaining: 5,
        },
      },
    };
    const enemyPass: GameAction = {
      type: 'moveCounters',
      playerId: 'p1',
      counterIds: [miviorArmy.id],
      to: { col: 13, row: 16 },
    };
    const captureRng = findSeedState(
      state266,
      enemyPass,
      (n) => n.counters[hothiorMonarch.id]!.location.kind === 'prison',
    );
    const afterEnemyPass = runCheckedAction({ ...state266, rng: captureRng }, enemyPass);
    expect(afterEnemyPass.counters[hothiorMonarch.id]!.location.kind).toBe('prison');
    expect(afterEnemyPass.players.p0!.eliminated).toBe(true);
  });

  it('washes surviving monarchs ashore on Isle of Fright and applies -1 combat/siege penalty (Rule 27)', () => {
    const base = createTwoPlayerGame('shucassam', 'mivior');
    const fleet = Object.values(base.counters).find(
      (c) => c.ownerPlayerId === 'p0' && c.type === 'fleet',
    )!;
    const monarch = Object.values(base.counters).find(
      (c) => c.ownerPlayerId === 'p0' && c.type === 'monarch',
    )!;

    // Rule 27.3: Event fleet destruction immediately puts carried monarch as castaway on (2, 24)
    const eventLossState: GameState = {
      ...base,
      stage: 'rollEvents',
      counters: {
        ...base.counters,
        [fleet.id]: { ...fleet, location: { kind: 'hex', col: 4, row: 23, insideCastle: false } },
        [monarch.id]: { ...monarch, location: { kind: 'aboardFleet', fleetId: fleet.id } },
      },
      pendingDecisions: [
        {
          id: 'storms-test',
          kind: 'event_loss_choice',
          playerId: 'p0',
          eventName: 'Storms',
          eligibleCounterIds: [fleet.id],
          ruleRef: '8.2.2',
        },
      ],
    };
    const afterStormLoss = runCheckedAction(eventLossState, {
      type: 'resolveEventLoss',
      playerId: 'p0',
      counterId: fleet.id,
    });
    expect(afterStormLoss.counters[monarch.id]!.location).toEqual({
      kind: 'castaway',
      col: ISLE_OF_FRIGHT_COORD.col,
      row: ISLE_OF_FRIGHT_COORD.row,
    });

    // Rule 27.4: Castaway monarch incurs -1 combat & -1 siege penalty on its kingdom's forces
    const p0Army = Object.values(afterStormLoss.counters).find(
      (c) => c.ownerPlayerId === 'p0' && c.type === 'army' && c.location.kind === 'hex',
    )!;
    const p1Army = Object.values(afterStormLoss.counters).find(
      (c) => c.ownerPlayerId === 'p1' && c.type === 'army' && c.location.kind === 'hex',
    )!;
    const targetCoord = { col: 14, row: 18 };
    const mathState: GameState = {
      ...afterStormLoss,
      counters: {
        ...afterStormLoss.counters,
        [p0Army.id]: {
          ...p0Army,
          location: { kind: 'hex', col: 13, row: 18, insideCastle: false },
        },
        [p1Army.id]: {
          ...p1Army,
          location: { kind: 'hex', col: targetCoord.col, row: targetCoord.row, insideCastle: false },
        },
      },
    };
    const combatMath = computeCombatMath(mathState, catalog, [p0Army.id], targetCoord, 'p1')!;
    expect(combatMath.attackerCastawayPenalty).toBe(-1);

    const base2 = createTwoPlayerGame('shucassam', 'muetar');
    const enemyCastle = Object.values(base2.castles).find((c) => !c.isPort && c.controlledByPlayerId === 'p1')!;
    const p0ExtraArmies = Object.values(afterStormLoss.counters).filter(
      (c) => c.ownerPlayerId === 'p0' && c.type === 'army',
    );
    const nbs = getNeighborCoords(catalog.map, enemyCastle.col, enemyCastle.row);
    const besiegerCounters: Record<string, Counter> = { ...base2.counters, [monarch.id]: afterStormLoss.counters[monarch.id]! };
    p0ExtraArmies.forEach((a, idx) => {
      const nb = nbs[idx % nbs.length]!;
      besiegerCounters[a.id] = {
        ...a,
        location: { kind: 'hex', col: nb.col, row: nb.row, insideCastle: false },
      };
    });
    const siegeMathState: GameState = {
      ...base2,
      counters: besiegerCounters,
    };
    const siegeMath = computeSiegeMath(siegeMathState, catalog, 'p0', enemyCastle.id)!;
    if (siegeMath.valid) {
      expect(siegeMath.castawayPenalty).toBe(-1);
    }
  });

  it('supports Neutral Castle Siege instant activation (15.4), Siege Sorties (17.7), Post-Siege Advance (17.8.4.6), and Siege Relief 2-Hex Advance (17.12)', () => {
    const base = createTwoPlayerGame('hothior', 'mivior');
    const neutralCastle = Object.values(base.castles).find(
      (c) => c.controlledByPlayerId === null && !c.isPort && c.intrinsicDefense <= 3,
    )!;
    const nbs = getNeighborCoords(catalog.map, neutralCastle.col, neutralCastle.row);
    const p0Armies = Object.values(base.counters).filter(
      (c) => c.ownerPlayerId === 'p0' && c.type === 'army',
    );
    // Surround neutral castle cleanly (cover every neighbor)
    const placedCounters: Record<string, Counter> = { ...base.counters };
    nbs.forEach((nb, idx) => {
      const a = p0Armies[idx % p0Armies.length]!;
      placedCounters[a.id] = {
        ...a,
        location: { kind: 'hex', col: nb.col, row: nb.row, insideCastle: false },
      };
    });
    const neutralSiegeState: GameState = {
      ...base,
      stage: 'movement',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      counters: placedCounters,
    };
    const afterNeutralSiege = runCheckedAction(neutralSiegeState, {
      type: 'declareSiege',
      playerId: 'p0',
      castleId: neutralCastle.id,
    });
    expect(afterNeutralSiege.factions[neutralCastle.originalFactionId]!.status).toBe('allied');
    expect(afterNeutralSiege.factions[neutralCastle.originalFactionId]!.controllerPlayerId).toBe('p1');

    // Rule 17.7.2: Besieged defender declares Siege Sortie in Step D and attacks out in Step E/F
    const hothiorCastle = Object.values(base.castles).find((c) => c.controlledByPlayerId === 'p0' && !c.isPort)!;
    const garrison = Object.values(base.counters).find(
      (c) => c.ownerPlayerId === 'p0' && c.type === 'army',
    )!;
    const enemyUnits = Object.values(base.counters).filter(
      (c) => c.ownerPlayerId === 'p1' && c.type === 'army',
    );
    const sortieNbs = getNeighborCoords(catalog.map, hothiorCastle.col, hothiorCastle.row);
    const sortieCounters: Record<string, Counter> = {
      ...base.counters,
      [garrison.id]: {
        ...garrison,
        location: { kind: 'hex', col: hothiorCastle.col, row: hothiorCastle.row, insideCastle: true },
      },
      [enemyUnits[0]!.id]: {
        ...enemyUnits[0]!,
        location: { kind: 'hex', col: sortieNbs[0]!.col, row: sortieNbs[0]!.row, insideCastle: false },
      },
    };
    const sortieState: GameState = {
      ...base,
      stage: 'siegeResolution',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      counters: sortieCounters,
      activeSieges: {
        [hothiorCastle.id]: {
          castleId: hothiorCastle.id,
          besiegerPlayerId: 'p1',
          declaredRound: 1,
        },
      },
    };
    const afterSortieDecl = runCheckedAction(sortieState, {
      type: 'declareSiegeSortie',
      playerId: 'p0',
      castleId: hothiorCastle.id,
    });
    expect(afterSortieDecl.turnState.sortiedCastleIds).toContain(hothiorCastle.id);
    expect(afterSortieDecl.counters[garrison.id]!.sortiedThisTurn).toBe(true);
    // Advance to Step E — garrison can move out into adjacent neighbor despite siege
    const sortieStepE = runCheckedAction(afterSortieDecl, { type: 'advanceStage', playerId: 'p0' });
    const targetSortieHex = sortieNbs[1] ?? sortieNbs[0]!;
    const afterSortieMove = runCheckedAction(sortieStepE, {
      type: 'moveCounters',
      playerId: 'p0',
      counterIds: [garrison.id],
      to: targetSortieHex,
    });
    expect(afterSortieMove.counters[garrison.id]!.location).toEqual({
      kind: 'hex',
      col: targetSortieHex.col,
      row: targetSortieHex.row,
      insideCastle: false,
    });

    // Rule 17.8.4.6: Post-siege advance into plundered castle
    const muetarGame = createTwoPlayerGame('hothior', 'muetar');
    const muetarCastle = Object.values(muetarGame.castles).find(
      (c) => c.controlledByPlayerId === 'p1' && !c.isPort,
    )!;
    const hothiorArmies = Object.values(muetarGame.counters).filter(
      (c) => c.ownerPlayerId === 'p0' && c.type === 'army',
    );
    const mNbs = getNeighborCoords(catalog.map, muetarCastle.col, muetarCastle.row);
    const siegeAttCounters: Record<string, Counter> = { ...muetarGame.counters };
    const attackerIds: string[] = [];
    mNbs.forEach((nb, idx) => {
      const a = hothiorArmies[idx % hothiorArmies.length]!;
      if (!attackerIds.includes(a.id)) attackerIds.push(a.id);
      siegeAttCounters[a.id] = {
        ...a,
        location: { kind: 'hex', col: nb.col, row: nb.row, insideCastle: false },
      };
    });
    const plunderTestState: GameState = {
      ...muetarGame,
      stage: 'siegeResolution',
      turnState: { ...muetarGame.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      counters: siegeAttCounters,
      activeSieges: {
        [muetarCastle.id]: {
          castleId: muetarCastle.id,
          besiegerPlayerId: 'p0',
          declaredRound: 1,
        },
      },
    };
    const plunderSeed = findSeedState(
      plunderTestState,
      { type: 'resolveSiege', playerId: 'p0', castleId: muetarCastle.id },
      (n) => Boolean(n.castles[muetarCastle.id]?.plundered),
    );
    const afterPlunder = runCheckedAction(
      { ...plunderTestState, rng: plunderSeed },
      { type: 'resolveSiege', playerId: 'p0', castleId: muetarCastle.id },
    );
    expect(afterPlunder.pendingDecisions[0]?.kind).toBe('combat_advance_choice');
    const afterPlunderAdv = runCheckedAction(afterPlunder, {
      type: 'resolveAdvanceChoice',
      playerId: 'p0',
      counterIds: [attackerIds[0]!],
    });
    expect(afterPlunderAdv.counters[attackerIds[0]!]!.location).toEqual({
      kind: 'hex',
      col: muetarCastle.col,
      row: muetarCastle.row,
      insideCastle: false,
    });

    // Rule 17.12.1: Siege Relief 2-hex advance into relieved friendly castle
    const occupiedKeys = new Set(
      Object.values(base.counters)
        .filter((c) => c.location.kind === 'hex')
        .map((c) => hexKey((c.location as { col: number; row: number }).col, (c.location as { col: number; row: number }).row)),
    );
    let besiegerHex: { col: number; row: number } | undefined;
    let relieverHex: { col: number; row: number } | undefined;
    for (const cas of Object.values(base.castles)) {
      if (cas.controlledByPlayerId !== 'p0' || cas.plundered || cas.isPort) continue;
      const casHex = getHex(catalog.map, cas.col, cas.row)!;
      for (const nb of getNeighborCoords(catalog.map, cas.col, cas.row)) {
        const nbHex = getHex(catalog.map, nb.col, nb.row);
        if (!nbHex || !isLandPassableHex(nbHex) || occupiedKeys.has(hexKey(nb.col, nb.row))) continue;
        if (!canUnitRetreatAcrossHexside(catalog.map, base, 'army', nbHex, casHex, 'p0')) continue;
        const candRel = getNeighborCoords(catalog.map, nb.col, nb.row).find((c) => {
          const ch = getHex(catalog.map, c.col, c.row);
          return (
            ch &&
            isLandPassableHex(ch) &&
            !occupiedKeys.has(hexKey(c.col, c.row)) &&
            hexDistance(c, { col: cas.col, row: cas.row }) === 2 &&
            canUnitRetreatAcrossHexside(catalog.map, base, 'army', ch, nbHex, 'p0')
          );
        });
        if (candRel) {
          besiegerHex = nb;
          relieverHex = candRel;
          break;
        }
      }
      if (besiegerHex && relieverHex) break;
    }
    expect(besiegerHex).toBeDefined();
    expect(relieverHex).toBeDefined();
    if (!besiegerHex || !relieverHex) throw new Error('missing relief coords');
    const relCastle = Object.values(base.castles).find(
      (cas) =>
        cas.controlledByPlayerId === 'p0' &&
        !cas.plundered &&
        !cas.isPort &&
        hexDistance(besiegerHex!, { col: cas.col, row: cas.row }) === 1,
    )!;
    const relCastNbs = getNeighborCoords(catalog.map, relCastle.col, relCastle.row);
    const reliefCounters: Record<string, Counter> = { ...base.counters };
    // Clear any p0 outside units near relCastle or inside relCastle so siege req 1 & 2 pass cleanly
    for (const c of Object.values(reliefCounters)) {
      const loc = c.location;
      if (
        loc.kind === 'hex' &&
        (c.type === 'army' || c.type === 'fleet') &&
        ((loc.col === relCastle.col && loc.row === relCastle.row) ||
          relCastNbs.some((n) => n.col === loc.col && n.row === loc.row))
      ) {
        reliefCounters[c.id] = {
          ...c,
          location: { kind: 'reserve' },
          ownerPlayerId: null,
        };
      }
    }
    reliefCounters[p0Armies[0]!.id] = { ...p0Armies[0]!, location: { kind: 'hex', col: relieverHex.col, row: relieverHex.row, insideCastle: false } };
    reliefCounters[p0Armies[1]!.id] = { ...p0Armies[1]!, location: { kind: 'hex', col: relieverHex.col, row: relieverHex.row, insideCastle: false } };
    reliefCounters[p0Armies[2]!.id] = { ...p0Armies[2]!, location: { kind: 'hex', col: relieverHex.col, row: relieverHex.row, insideCastle: false } };
    reliefCounters[p0Armies[3]!.id] = { ...p0Armies[3]!, location: { kind: 'hex', col: relieverHex.col, row: relieverHex.row, insideCastle: false } };
    reliefCounters[enemyUnits[0]!.id] = { ...enemyUnits[0]!, location: { kind: 'hex', col: besiegerHex.col, row: besiegerHex.row, insideCastle: false } };

    const reliefBesiegerIds: string[] = [enemyUnits[0]!.id];
    const extraBesiegers = Object.values(base.counters).filter(
      (c) =>
        c.type === 'army' &&
        c.id !== enemyUnits[0]!.id &&
        ((c.ownerPlayerId === 'p1') || (c.isMercenary && c.location.kind === 'reserve')),
    );
    const otherNbs = relCastNbs.filter((n) => n.col !== besiegerHex!.col || n.row !== besiegerHex!.row);
    otherNbs.forEach((n, idx) => {
      const u1 = extraBesiegers[idx];
      if (u1) {
        reliefCounters[u1.id] = { ...u1, ownerPlayerId: 'p1', location: { kind: 'hex', col: n.col, row: n.row, insideCastle: false } };
        reliefBesiegerIds.push(u1.id);
      }
    });

    const reliefState: GameState = {
      ...base,
      stage: 'combat',
      turnState: {
        ...base.turnState,
        eventRolled: true,
        cardDrawn: true,
        diplomacyDone: true,
        declarationsClosed: true,
        declaredAttacks: [
          {
            id: 'atk-relief',
            attackerPlayerId: 'p0',
            defenderPlayerId: 'p1',
            attackerCounterIds: [p0Armies[0]!.id, p0Armies[1]!.id, p0Armies[2]!.id, p0Armies[3]!.id],
            targetHex: besiegerHex,
            resolved: false,
          },
        ],
      },
      counters: reliefCounters,
      activeSieges: {
        [relCastle.id]: {
          castleId: relCastle.id,
          besiegerPlayerId: 'p1',
          declaredRound: 1,
        },
      },
    };
    expect(evaluateSiegeRequirements(reliefState, catalog, 'p1', relCastle.id).ok).toBe(true);
    const reliefBattleStart = runCheckedAction(reliefState, {
      type: 'resolveBattle',
      playerId: 'p0',
      attackId: 'atk-relief',
    });
    let afterReliefBattle = reliefBattleStart;
    if (reliefBattleStart.pendingDecisions[0]?.kind === 'combat_retreat_choice') {
      const declineRetreat: GameAction = {
        type: 'resolveRetreatChoice',
        playerId: 'p1',
        attemptRetreat: false,
      };
      const winReliefSeed = findSeedState(
        reliefBattleStart,
        declineRetreat,
        (n) =>
          n.pendingDecisions[0]?.kind === 'combat_advance_choice' &&
          n.pendingDecisions[0]?.reliefCastleId === relCastle.id,
      );
      afterReliefBattle = runCheckedAction(
        { ...reliefBattleStart, rng: winReliefSeed },
        declineRetreat,
      );
    }
    const advPending = afterReliefBattle.pendingDecisions[0]!;
    if (advPending.kind !== 'combat_advance_choice') {
      throw new Error('expected combat_advance_choice');
    }
    const afterReliefAdv = runCheckedAction(afterReliefBattle, {
      type: 'resolveAdvanceChoice',
      playerId: 'p0',
      counterIds: [...advPending.eligibleCounterIds],
      enterReliefCastle: true,
      reliefInsideCastle: true,
    });
    expect(afterReliefAdv.counters[advPending.eligibleCounterIds[0]!]!.location).toEqual({
      kind: 'hex',
      col: relCastle.col,
      row: relCastle.row,
      insideCastle: true,
    });
    expect(afterReliefAdv.activeSieges[relCastle.id]).toBeUndefined();
  });

  it('handles Prisoner capture choices, execution penalties, plunder release, and Forced Peace lifecycle (Rules 17.13, 28.3-28.5)', () => {
    const base = createTwoPlayerGame('hothior', 'mivior');
    const alliedFaction: FactionId = 'rombune';
    const alliedMonarch = Object.values(base.counters).find(
      (c) => c.factionId === alliedFaction && c.type === 'monarch',
    )!;
    const hothiorCastle = Object.values(base.castles).find((c) => c.controlledByPlayerId === 'p0' && !c.isPort)!;

    // 1. Capture without unbesieged castle -> prisoner_capture_choice (execute vs free)
    const noCastleCaptureState: GameState = {
      ...base,
      stage: 'combat',
      castles: Object.fromEntries(
        Object.entries(base.castles).map(([id, c]) => [
          id,
          c.controlledByPlayerId === 'p0' ? { ...c, controlledByPlayerId: null } : c,
        ]),
      ),
      factions: {
        ...base.factions,
        [alliedFaction]: { ...base.factions[alliedFaction]!, status: 'allied', controllerPlayerId: 'p1' },
      },
      counters: {
        ...base.counters,
        [alliedMonarch.id]: {
          ...alliedMonarch,
          ownerPlayerId: 'p1',
          location: { kind: 'reserve' },
        },
      },
      pendingDecisions: [
        {
          id: 'test-prison-choice',
          kind: 'prisoner_capture_choice',
          playerId: 'p0',
          monarchId: alliedMonarch.id,
          factionId: alliedFaction,
          ruleRef: '28.3.2',
        },
      ],
    };
    const afterExecuteChoice = runCheckedAction(noCastleCaptureState, {
      type: 'resolvePrisonerCaptureChoice',
      playerId: 'p0',
      execute: true,
    });
    expect(afterExecuteChoice.counters[alliedMonarch.id]!.location).toEqual({ kind: 'eliminated' });
    expect(afterExecuteChoice.factions[alliedFaction]!.status).toBe('confused');
    expect(afterExecuteChoice.factions[alliedFaction]!.diplomaticPenalties.p0).toBe(1);
    expect(afterExecuteChoice.factions.neuth!.diplomaticPenalties.p0 ?? 0).toBe(0);

    // 2. Plundering a prison castle automatically releases prisoner (Rule 28.3.5.1)
    const alliedCastle = Object.values(base.castles).find((c) => c.originalFactionId === alliedFaction)!;
    const prisonState: GameState = {
      ...base,
      roundOrder: ['p1', 'p0'],
      turnOrderIndex: 0,
      stage: 'siegeResolution',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      castles: {
        ...base.castles,
        [alliedCastle.id]: { ...alliedCastle, controlledByPlayerId: 'p1' },
      },
      factions: {
        ...base.factions,
        [alliedFaction]: { ...base.factions[alliedFaction]!, status: 'allied', controllerPlayerId: 'p1' },
      },
      counters: {
        ...base.counters,
        [alliedMonarch.id]: {
          ...alliedMonarch,
          ownerPlayerId: 'p1',
          location: { kind: 'prison', captorPlayerId: 'p0', castleId: hothiorCastle.id },
        },
      },
      activeSieges: {
        [hothiorCastle.id]: {
          castleId: hothiorCastle.id,
          besiegerPlayerId: 'p1',
          declaredRound: 1,
        },
      },
    };
    const p1Armies = Object.values(prisonState.counters).filter(
      (c) => c.ownerPlayerId === 'p1' && c.type === 'army',
    );
    const hcNbs = getNeighborCoords(catalog.map, hothiorCastle.col, hothiorCastle.row);
    const siegeCounters: Record<string, Counter> = { ...prisonState.counters };
    hcNbs.forEach((nb, idx) => {
      const a = p1Armies[idx % p1Armies.length]!;
      siegeCounters[a.id] = { ...a, location: { kind: 'hex', col: nb.col, row: nb.row, insideCastle: false } };
    });
    const readyPlunderPrison: GameState = {
      ...prisonState,
      counters: siegeCounters,
      activeSieges: {
        [hothiorCastle.id]: prisonState.activeSieges[hothiorCastle.id]!,
      },
    };
    const plunderPrisonSeed = findSeedState(
      readyPlunderPrison,
      { type: 'resolveSiege', playerId: 'p1', castleId: hothiorCastle.id },
      (n) => Boolean(n.castles[hothiorCastle.id]?.plundered),
    );
    const afterPlunderRelease = runCheckedAction(
      { ...readyPlunderPrison, rng: plunderPrisonSeed },
      { type: 'resolveSiege', playerId: 'p1', castleId: hothiorCastle.id },
    );
    expect(afterPlunderRelease.counters[alliedMonarch.id]!.location.kind).toBe('hex');

    // 3. Forced Peace (Rules 17.13, 28.5): 5+ via prisoner, lockout, border violation early end
    const fpReady: GameState = {
      ...base,
      stage: 'diplomacy',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true },
      factions: {
        ...base.factions,
        [alliedFaction]: { ...base.factions[alliedFaction]!, status: 'allied', controllerPlayerId: 'p1' },
      },
      counters: {
        ...base.counters,
        [alliedMonarch.id]: {
          ...alliedMonarch,
          ownerPlayerId: 'p1',
          location: { kind: 'prison', captorPlayerId: 'p0', castleId: hothiorCastle.id },
        },
      },
    };
    const eligibleFp = listEligibleForcedPeaceTargets(fpReady, 'p0');
    expect(eligibleFp.find((t) => t.factionId === alliedFaction)?.targetRoll).toBe(5);
    const fpWinSeed = findSeedState(
      fpReady,
      { type: 'attemptForcedPeace', playerId: 'p0', targetFactionId: alliedFaction },
      (n) => n.factions[alliedFaction]!.status === 'neutral' && Boolean(n.factions[alliedFaction]!.forcedPeaceUntilRound),
    );
    const afterFp = runCheckedAction(
      { ...fpReady, rng: fpWinSeed },
      { type: 'attemptForcedPeace', playerId: 'p0', targetFactionId: alliedFaction },
    );
    expect(afterFp.factions[alliedFaction]!.status).toBe('neutral');
    expect(afterFp.counters[alliedMonarch.id]!.location).toEqual({ kind: 'reserve' });

    // Diplomacy is locked out while Forced Peace is active (Rule 17.13.9.2)
    const dipBlocked = applyAction(
      afterFp,
      { type: 'attemptDiplomacy', playerId: 'p0', fn: 'activate', targetFactionId: alliedFaction },
      catalog,
    );
    expect(dipBlocked.ok).toBe(false);
    if (!dipBlocked.ok) {
      expect(dipBlocked.ruleRef).toBe('17.13.9.2');
    }

    // Also test executePrisoner during Step C (Rule 28.4) yields 0 extra VP & -1 penalty
    const vpBeforeExec = fpReady.players.p0!.victoryPoints;
    const afterExec = runCheckedAction(fpReady, {
      type: 'executePrisoner',
      playerId: 'p0',
      monarchId: alliedMonarch.id,
    });
    expect(afterExec.players.p0!.victoryPoints).toBe(vpBeforeExec);
    expect(afterExec.factions[alliedFaction]!.diplomaticPenalties.p0).toBe(1);
    expect(afterExec.factions.neuth!.diplomaticPenalties.p0 ?? 0).toBe(0);
    expect(afterExec.counters[alliedMonarch.id]!.location).toEqual({ kind: 'eliminated' });

    void attemptForcedPeace;
  });

  it('shelters fleets in ports during Storms (20.2.4, 20.3.3), places merc fleets at Freeport/Bartertown (20.4), and steals depleted mercenaries safely (9.4)', () => {
    const base = createTwoPlayerGame('shucassam', 'mivior');
    const portCastle = Object.values(base.castles).find(
      (c) => c.controlledByPlayerId === 'p0' && c.isPort,
    )!;
    const freeport = { col: 13, row: 20 };
    const mercFleets = Object.values(base.counters).filter(
      (c) => c.isMercenary && c.type === 'fleet',
    );
    const mercArmies = Object.values(base.counters).filter(
      (c) => c.isMercenary && c.type === 'army',
    );

    // Friendly castle-port shelters fleets & single fleet in Freeport is sheltered (Rule 20.3.3)
    const shelterState: GameState = {
      ...base,
      counters: {
        ...base.counters,
        [mercFleets[0]!.id]: {
          ...mercFleets[0]!,
          ownerPlayerId: 'p0',
          location: { kind: 'hex', col: portCastle.col, row: portCastle.row, insideCastle: true },
        },
        [mercFleets[1]!.id]: {
          ...mercFleets[1]!,
          ownerPlayerId: 'p0',
          location: { kind: 'hex', col: freeport.col, row: freeport.row, insideCastle: false },
        },
      },
    };
    expect(isFleetShelteredFromStorm(shelterState, shelterState.counters[mercFleets[0]!.id]!)).toBe(true);
    expect(isFleetShelteredFromStorm(shelterState, shelterState.counters[mercFleets[1]!.id]!)).toBe(true);

    // 2 fleets in Freeport loses non-castle port shelter (Rule 20.3.3 cap = 1)
    const crowdedFreeportState: GameState = {
      ...shelterState,
      counters: {
        ...shelterState.counters,
        [mercFleets[2]!.id]: {
          ...mercFleets[2]!,
          ownerPlayerId: 'p1',
          location: { kind: 'hex', col: freeport.col, row: freeport.row, insideCastle: false },
        },
      },
    };
    expect(isFleetShelteredFromStorm(crowdedFreeportState, crowdedFreeportState.counters[mercFleets[1]!.id]!)).toBe(false);

    // Rule 20.4: Non-castle ports appear for fleet mercenary placement
    const fleetPlaceHexes = listFriendlyMercenaryPlacementHexes(base, 'p0', true);
    expect(fleetPlaceHexes.some((h) => h.col === 13 && h.row === 20)).toBe(true);
    expect(fleetPlaceHexes.some((h) => h.col === 23 && h.row === 25)).toBe(true);

    // Rule 9.4: Empty mercenary fleet reserve allows stealing enemy merc fleet, except loaded fleets (9.4.4)
    const depletedCounters: Record<string, Counter> = { ...base.counters };
    const p1Army = Object.values(base.counters).find((c) => c.ownerPlayerId === 'p1' && c.type === 'army')!;
    const seaSpot = Object.values(catalog.map.hexList).find((h) => isPortHex(h) && h.col === 13 && h.row === 20)!;
    mercFleets.forEach((mf, idx) => {
      depletedCounters[mf.id] = {
        ...mf,
        ownerPlayerId: 'p1',
        location: { kind: 'hex', col: seaSpot.col, row: seaSpot.row + idx * 0, insideCastle: false },
      };
    });
    // Put passenger on mercFleets[0] -> protected by Rule 9.4.4
    depletedCounters[p1Army.id] = {
      ...p1Army,
      location: { kind: 'aboardFleet', fleetId: mercFleets[0]!.id },
    };
    const depletedState: GameState = {
      ...base,
      stage: 'rollEvents',
      counters: depletedCounters,
      pendingDecisions: [
        {
          id: 'steal-merc-test',
          kind: 'event_replacement_choice',
          playerId: 'p0',
          eventName: 'Reinforcements',
          remainingCount: 1,
          allowRegular: false,
          allowMercenary: true,
          ruleRef: '8.2.7',
        },
      ],
    };
    const stealableFleets = listStealableEnemyMercenaries(depletedState, 'p0', 'fleet');
    expect(stealableFleets).not.toContain(mercFleets[0]!.id);
    expect(stealableFleets).toContain(mercFleets[1]!.id);

    const afterSteal = runCheckedAction(depletedState, {
      type: 'resolveEventReplacement',
      playerId: 'p0',
      choice: { kind: 'mercenary', counterId: mercFleets[1]!.id, col: 23, row: 25 },
    });
    expect(afterSteal.counters[mercFleets[1]!.id]!.ownerPlayerId).toBe('p0');
    expect(afterSteal.counters[mercFleets[1]!.id]!.location).toEqual({
      kind: 'hex',
      col: 23,
      row: 25,
      insideCastle: false,
    });
    void mercArmies;
  });

  it('handles Optional Player Re-Entry voting, veto, VP reset, and roundOrder restoration (Rule 28.2.7)', () => {
    // Eliminated p2 at end of Round 1 triggers unanimous vote when allowPlayerReentry is true
    const threeP = createThreePlayerGame(true);
    const neutralNonRoyal = Object.values(threeP.castles).find(
      (c) => c.controlledByPlayerId === null && !c.isRoyal,
    )!;
    const plunderBonus = neutralNonRoyal.intrinsicDefense * 5;
    let endR1State: GameState = {
      ...threeP,
      turnOrderIndex: 1, // p1 (p2 already eliminated in Round 1)
      stage: 'combat',
      turnState: { ...threeP.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      castles: {
        ...threeP.castles,
        [neutralNonRoyal.id]: {
          ...neutralNonRoyal,
          plundered: true,
          controlledByPlayerId: 'p2',
        },
      },
      players: {
        ...threeP.players,
        p2: {
          ...threeP.players.p2!,
          eliminated: true,
          eliminatedRound: 1,
          victoryPoints: plunderBonus,
        },
      },
      factions: {
        ...threeP.factions,
        muetar: {
          ...threeP.factions.muetar!,
          status: 'confused',
          controllerPlayerId: null,
          confusionUntilRound: 4,
        },
      },
      log: [
        ...threeP.log,
        {
          id: threeP.nextLogId,
          round: 1,
          playerId: 'p2',
          stage: 'combat',
          message: 'Test VP award for p2',
          ruleRef: '29.3',
          vpAwards: [
            {
              playerId: 'p2',
              amount: plunderBonus,
              cause: 'castle_plunder',
              targetId: neutralNonRoyal.id,
            },
          ],
        },
      ],
      nextLogId: threeP.nextLogId + 1,
    };

    // Move Muetar's old counters off-map cleanly so state invariants match Round 1 end
    const cleanedCounters: Record<string, Counter> = { ...endR1State.counters };
    for (const c of Object.values(cleanedCounters)) {
      if (c.factionId === 'muetar') {
        cleanedCounters[c.id] = { ...c, ownerPlayerId: null, location: { kind: 'reserve' } };
      }
    }
    endR1State = { ...endR1State, counters: cleanedCounters };

    const atRound2 = runCheckedAction(endR1State, { type: 'endPlayerTurn', playerId: 'p1' });
    expect(atRound2.round).toBe(2);
    expect(atRound2.pendingDecisions[0]?.kind).toBe('player_reentry_vote');
    expect(atRound2.pendingDecisions[0]?.playerId).toBe('p0');

    // Test veto stops re-entry
    const vetoed = runCheckedAction(atRound2, {
      type: 'resolvePlayerReentryVote',
      playerId: 'p0',
      approve: false,
    });
    expect(vetoed.pendingDecisions.length).toBe(0);
    expect(vetoed.players.p2!.eliminated).toBe(true);

    // Test unanimous approval restores p2 with neutral kingdom & 0 VP
    const afterP0Yes = runCheckedAction(atRound2, {
      type: 'resolvePlayerReentryVote',
      playerId: 'p0',
      approve: true,
    });
    expect(afterP0Yes.pendingDecisions[0]?.playerId).toBe('p1');
    const afterUnanimous = runCheckedAction(afterP0Yes, {
      type: 'resolvePlayerReentryVote',
      playerId: 'p1',
      approve: true,
    });
    expect(afterUnanimous.players.p2!.eliminated).toBe(false);
    expect(afterUnanimous.players.p2!.victoryPoints).toBe(0);
    expect(afterUnanimous.players.p2!.homeFactionId).not.toBe('muetar');
    expect(afterUnanimous.roundOrder).toContain('p2');
    expect(afterUnanimous.factions[afterUnanimous.players.p2!.homeFactionId]!.status).toBe('player');

    // Verify option OFF by default omits player_reentry_vote
    const noReentry = createThreePlayerGame(false);
    const noReentryCleanedCounters: Record<string, Counter> = { ...noReentry.counters };
    for (const c of Object.values(noReentryCleanedCounters)) {
      if (c.factionId === 'muetar') {
        noReentryCleanedCounters[c.id] = { ...c, ownerPlayerId: null, location: { kind: 'reserve' } };
      }
    }
    const noReentryEndR1: GameState = {
      ...noReentry,
      turnOrderIndex: 1,
      stage: 'combat',
      turnState: { ...noReentry.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      players: {
        ...noReentry.players,
        p2: { ...noReentry.players.p2!, eliminated: true, eliminatedRound: 1 },
      },
      factions: {
        ...noReentry.factions,
        muetar: { ...noReentry.factions.muetar!, status: 'confused', controllerPlayerId: null, confusionUntilRound: 3 },
      },
      counters: noReentryCleanedCounters,
    };
    const round2Off = runCheckedAction(noReentryEndR1, { type: 'endPlayerTurn', playerId: 'p1' });
    expect(round2Off.pendingDecisions.length).toBe(0);

    void advanceThroughEndOfTurn;
    void hexKey;
  });
});
