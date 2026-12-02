import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { createInitialGameState } from '@/engine/rules/setup';
import { validateActionTransition, validateStateInvariants } from '@/engine/invariants';
import { reconcileActiveSieges } from '@/engine/rules/siege';
import { buildDevScenario } from '@/engine/scenarios/dev-scenarios';
import { formatSoakReport, runSoakSuite } from '@/engine/soak/run-soak';
import { applyAction } from '@/engine/reduce';
import type { GameState } from '@/engine/types';

describe('Epic 2: Expanded Global Invariants, Siege Reconciliation & Soak Runner', () => {
  const catalog = loadReferenceCatalog();

  function setupBase(seed = 'inv-test'): GameState {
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

  it('rejects allied stacking violations (Rule 24.2.2) and multi-player combat co-location', () => {
    const base = setupBase('stack-inv');
    expect(validateStateInvariants(base, catalog)).toEqual([]);

    // Co-locating p0 and p1 combat units on (9,17) must fail
    const enemyOverlap: GameState = {
      ...base,
      counters: {
        ...base.counters,
        'colist_unit#1': {
          ...base.counters['colist_unit#1']!,
          location: { kind: 'hex', col: 9, row: 17, insideCastle: false },
        },
      },
    };
    expect(
      validateStateInvariants(enemyOverlap, catalog).some((e) => e.includes('multiple players')),
    ).toBe(true);

    // Co-locating two allied non-mercenary kingdoms of p0 must fail Rule 24.2.2
    const alliedOverlap: GameState = {
      ...base,
      factions: {
        ...base.factions,
        neuth: { ...base.factions.neuth, status: 'allied', controllerPlayerId: 'p0' },
      },
      counters: {
        ...base.counters,
        'ider_bolis_unit#1': {
          ...base.counters['ider_bolis_unit#1']!,
          ownerPlayerId: 'p0',
          location: { kind: 'hex', col: 9, row: 17, insideCastle: true },
        },
      },
    };
    expect(
      validateStateInvariants(alliedOverlap, catalog).some((e) => e.includes('Rule 24.2.2')),
    ).toBe(true);
  });

  it('rejects out-of-bounds movementRemaining values', () => {
    const base = setupBase('mp-inv');
    const overMp: GameState = {
      ...base,
      counters: {
        ...base.counters,
        'port_lork_unit#1': {
          ...base.counters['port_lork_unit#1']!,
          movementRemaining: 99,
        },
      },
    };
    expect(
      validateStateInvariants(overMp, catalog).some((e) => e.includes('movementRemaining')),
    ).toBe(true);

    const negativeMp: GameState = {
      ...base,
      counters: {
        ...base.counters,
        'port_lork_unit#1': {
          ...base.counters['port_lork_unit#1']!,
          movementRemaining: -1,
        },
      },
    };
    expect(
      validateStateInvariants(negativeMp, catalog).some((e) => e.includes('movementRemaining')),
    ).toBe(true);
  });

  it('rejects invalid active sieges and lifts broken sieges via reconcileActiveSieges', () => {
    const siegeScenario = buildDevScenario('castle_siege', catalog).state;
    expect(validateStateInvariants(siegeScenario, catalog)).toEqual([]);

    // Pull port fleet away so Boran siege breaks
    const brokenSiege: GameState = {
      ...siegeScenario,
      counters: {
        ...siegeScenario.counters,
        'port_lork_fleet#1': {
          ...siegeScenario.counters['port_lork_fleet#1']!,
          location: { kind: 'hex', col: 3, row: 16, insideCastle: false },
        },
      },
    };
    expect(
      validateStateInvariants(brokenSiege, catalog).some((e) => e.includes('Active siege on "boran"')),
    ).toBe(true);

    const reconciled = reconcileActiveSieges(brokenSiege, catalog);
    expect(reconciled.activeSieges.boran).toBeUndefined();
    expect(validateStateInvariants(reconciled, catalog)).toEqual([]);
  });

  it('enforces causal VP accounting between player scores and logged VpAwardRecords', () => {
    const base = setupBase('vp-inv');

    const phantomVp: GameState = {
      ...base,
      players: {
        ...base.players,
        p0: { ...base.players.p0!, victoryPoints: 25 },
      },
    };
    expect(
      validateStateInvariants(phantomVp, catalog).some((e) => e.includes('Causal VP mismatch')),
    ).toBe(true);

    const badDivisor: GameState = {
      ...base,
      players: {
        ...base.players,
        p0: { ...base.players.p0!, victoryPoints: 7 },
      },
    };
    expect(
      validateStateInvariants(badDivisor, catalog).some((e) => e.includes('invalid victoryPoints')),
    ).toBe(true);
  });

  it('executes runSoakSuite across 2P, 3P, 4P, and 6P games with transition invariants, negative fuzzing, and save/view checks', () => {
    const report = runSoakSuite(
      {
        gamesByPlayerCount: { 2: 1, 3: 1, 4: 1, 6: 1 },
        seedPrefix: 'unit-soak',
        enableNegativeFuzz: true,
        enableSaveLoadChecks: true,
        enableViewIsolationChecks: true,
      },
      catalog,
    );
    expect(report.totalGames).toBe(4);
    expect(report.completedGames).toBe(4);
    expect(report.illegalActions).toBe(0);
    expect(report.stalls).toBe(0);
    expect(report.invariantViolations).toBe(0);
    expect(report.transitionViolations).toBe(0);
    expect(report.negativeFuzzChecks).toBeGreaterThan(0);
    expect(report.negativeFuzzFailures).toBe(0);
    expect(report.saveLoadChecks).toBeGreaterThan(0);
    expect(report.saveLoadFailures).toBe(0);
    expect(report.viewIsolationChecks).toBeGreaterThan(0);
    expect(report.viewIsolationFailures).toBe(0);
    const formatted = formatSoakReport(report);
    expect(formatted).toContain('DR3 Soak Telemetry (4 games');
    expect(formatted).toContain('VP Dist:');
  }, 30000);

  it('catches transition invariant violations on fabricated illegal moves', () => {
    const base = setupBase('trans-inv');
    const moveState: GameState = {
      ...base,
      roundOrder: ['p0', 'p1'],
      turnOrderIndex: 0,
      stage: 'movement',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
    };

    const action = {
      type: 'moveCounters' as const,
      playerId: 'p0',
      counterIds: ['port_lork_unit#1'],
      to: { col: 8, row: 17 },
    };
    const res = applyAction(moveState, action, catalog);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(validateActionTransition(moveState, action, res.value, catalog)).toEqual([]);

    // Fabricate an impossible transition jumping directly into open sea (8,21)
    const bogusNext: GameState = {
      ...res.value,
      counters: {
        ...res.value.counters,
        'port_lork_unit#1': {
          ...res.value.counters['port_lork_unit#1']!,
          location: { kind: 'hex', col: 8, row: 21, insideCastle: false },
        },
      },
    };
    const bogusAction = { ...action, to: { col: 8, row: 21 } };
    expect(validateActionTransition(moveState, bogusAction, bogusNext, catalog).length).toBeGreaterThan(0);
  });
});
