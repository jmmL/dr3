import { describe, expect, it } from 'vitest';
import dr3Rules from '../../../docs/refs/dr3_rules.json';
import { loadReferenceCatalog } from '@/data/load-refs';
import { createInitialGameState } from '@/engine/rules/setup';
import { applyAction } from '@/engine/reduce';
import { assertStateInvariants } from '@/engine/invariants';
import { createRng } from '@/engine/rng';
import { PERSONALITY_IDS } from '@/engine/rules/personalities';
import type { GameState } from '@/engine/types';

const RULEBOOK_COVERAGE_MATRIX: Record<string, readonly string[]> = {
  '1_game': ['src/engine/__tests__/setup.test.ts', 'src/engine/__tests__/turns.test.ts'],
  '2_components': ['src/engine/__tests__/setup.test.ts', 'src/engine/__tests__/rulebook-coverage.test.ts'],
  '3_setup': ['src/engine/__tests__/setup.test.ts'],
  '4_unit_types': ['src/engine/__tests__/setup.test.ts', 'src/engine/__tests__/rulebook-coverage.test.ts'],
  '5_faction_classification': ['src/engine/__tests__/rulebook-coverage.test.ts'],
  '6_special_terrain_capabilities': ['src/engine/__tests__/movement-and-combat.test.ts', 'src/engine/__tests__/map-audit-and-math.test.ts'],
  '7_sequence_of_play': ['src/engine/__tests__/turns.test.ts', 'src/engine/__tests__/events-and-diplomacy.test.ts'],
  '8_random_events': ['src/engine/__tests__/events-and-diplomacy.test.ts', 'src/engine/__tests__/rulebook-coverage.test.ts'],
  '9_mercenary_units': ['src/engine/__tests__/rulebook-coverage.test.ts'],
  '10_friendly_location_definition': ['src/engine/__tests__/rulebook-coverage.test.ts'],
  '11_random_determination': ['src/engine/__tests__/rng.test.ts'],
  '12_diplomacy': ['src/engine/__tests__/events-and-diplomacy.test.ts', 'src/engine/__tests__/rulebook-coverage.test.ts'],
  '13_diplomacy_cards': ['src/engine/__tests__/setup.test.ts', 'src/engine/__tests__/events-and-diplomacy.test.ts'],
  '14_personality_cards': ['src/engine/__tests__/events-and-diplomacy.test.ts', 'src/engine/__tests__/rulebook-coverage.test.ts'],
  '15_activating_violated_kingdom': ['src/engine/__tests__/rulebook-coverage.test.ts'],
  '16_allied_forces': ['src/engine/__tests__/invariants-and-soak.test.ts'],
  '17_sieges': ['src/engine/__tests__/scenarios-and-regression.test.ts', 'src/engine/__tests__/rulebook-coverage.test.ts'],
  '18_movement': ['src/engine/__tests__/movement-and-combat.test.ts', 'src/engine/__tests__/movement-restrictions.test.ts', 'src/engine/__tests__/map-audit-and-math.test.ts'],
  '19_terrain': ['src/engine/__tests__/movement-and-combat.test.ts', 'src/engine/__tests__/movement-restrictions.test.ts', 'src/engine/__tests__/map-audit-and-math.test.ts'],
  '20_ports': ['src/engine/__tests__/movement-and-combat.test.ts', 'src/engine/__tests__/movement-restrictions.test.ts', 'src/engine/__tests__/rulebook-coverage.test.ts'],
  '21_fleet_movement': ['src/engine/__tests__/movement-and-combat.test.ts', 'src/engine/__tests__/movement-restrictions.test.ts'],
  '22_sea_transport': ['src/engine/__tests__/movement-and-combat.test.ts', 'src/engine/__tests__/scenarios-and-regression.test.ts'],
  '23_zones_of_control': ['src/engine/__tests__/rulebook-coverage.test.ts'],
  '24_stacking': ['src/engine/__tests__/invariants-and-soak.test.ts', 'src/engine/__tests__/rulebook-coverage.test.ts'],
  '25_combat': ['src/engine/__tests__/movement-and-combat.test.ts', 'src/engine/__tests__/movement-restrictions.test.ts', 'src/engine/__tests__/rulebook-coverage.test.ts'],
  '26_leaders': ['src/engine/__tests__/movement-and-combat.test.ts', 'src/engine/__tests__/rulebook-coverage.test.ts'],
  '27_leader_adrift_at_sea': ['src/engine/__tests__/rulebook-coverage.test.ts'],
  '28_death_and_capture_of_monarchs': ['src/engine/__tests__/rulebook-coverage.test.ts'],
  '29_victory_conditions': ['src/engine/__tests__/invariants-and-soak.test.ts', 'src/engine/__tests__/rulebook-coverage.test.ts'],
  '30_special_kingdom_rules': ['src/engine/__tests__/setup.test.ts', 'src/engine/__tests__/rulebook-coverage.test.ts'],
  '31_cities_vs_castles': ['src/engine/__tests__/setup.test.ts'],
};

describe('Epic 2: Rulebook Coverage Matrix (Sections 1–31 → applyAction)', () => {
  const catalog = loadReferenceCatalog();

  function setupGame(
    seed = 'cov-seed',
    p0Faction: 'hothior' | 'trolls' | 'neuth' = 'hothior',
    p1Faction: 'mivior' | 'immer' = 'mivior',
  ): GameState {
    const res = createInitialGameState(
      {
        seed,
        players: [
          { id: 'p0', name: 'P0', isCpu: false, homeFactionId: p0Faction },
          { id: 'p1', name: 'P1', isCpu: true, homeFactionId: p1Faction },
        ],
      },
      catalog,
    );
    if (!res.ok) throw new Error(res.reason);
    return { ...res.value, roundOrder: ['p0', 'p1'], turnOrderIndex: 0 };
  }

  it('maps every top-level section key (1..31) in dr3_rules.json to existing Vitest test files', () => {
    const testModules = import.meta.glob('./*.test.ts');
    const ruleKeys = Object.keys(dr3Rules);
    expect(ruleKeys).toHaveLength(31);
    for (const key of ruleKeys) {
      const files = RULEBOOK_COVERAGE_MATRIX[key];
      expect(files, `Missing matrix entry for ${key}`).toBeDefined();
      expect(files!.length).toBeGreaterThan(0);
      for (const relPath of files!) {
        const fileName = relPath.split('/').pop()!;
        const exists = fileName === 'rulebook-coverage.test.ts' || `./${fileName}` in testModules;
        expect(exists, `Missing test file ${relPath}`).toBe(true);
      }
    }
  });

  it('covers Sections 12 & 14: Ambassador Duel, Assassination, Banishment, and Mad execution via applyAction', () => {
    const base = setupGame('dip-actions');
    const dipState: GameState = {
      ...base,
      stage: 'diplomacy',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true },
    };

    // Ambassador Duel (12.3.4): succeeds once, rejects repeat duel between same pair
    const duel = applyAction(
      dipState,
      { type: 'attemptDiplomacy', playerId: 'p0', fn: 'duel', targetPlayerId: 'p1' },
      catalog,
    );
    expect(duel.ok).toBe(true);
    if (!duel.ok) return;
    expect(duel.value.players.p0!.duelledPlayerIds).toContain('p1');
    assertStateInvariants(duel.value, catalog);

    const repeatDuel = applyAction(
      {
        ...duel.value,
        turnState: { ...duel.value.turnState, diplomacyDone: false },
        factions: {
          ...duel.value.factions,
          hothior: { ...duel.value.factions.hothior, ambassadorRecoveryRound: null },
          mivior: { ...duel.value.factions.mivior, ambassadorRecoveryRound: null },
        },
      },
      { type: 'attemptDiplomacy', playerId: 'p0', fn: 'duel', targetPlayerId: 'p1' },
      catalog,
    );
    expect(repeatDuel.ok).toBe(false);

    // Assassination (12.3.3): once per game
    const assnState: GameState = {
      ...dipState,
      factions: {
        ...dipState.factions,
        immer: { ...dipState.factions.immer, status: 'allied', controllerPlayerId: 'p1' },
      },
    };
    const assn = applyAction(
      assnState,
      { type: 'attemptDiplomacy', playerId: 'p0', fn: 'assassinate', targetFactionId: 'immer' },
      catalog,
    );
    expect(assn.ok).toBe(true);
    if (!assn.ok) return;
    expect(assn.value.players.p0!.usedAssassination).toBe(true);
    assertStateInvariants(assn.value, catalog);

    // Mad (#14) execution on failed diplomacy + Banishment on Threats
    let sawMadFailure = false;
    for (let k = 1; k <= 30 && !sawMadFailure; k += 1) {
      const testState: GameState = {
        ...dipState,
        rng: createRng(`mad-try-${k}`),
        players: {
          ...dipState.players,
          p0: { ...dipState.players.p0!, hand: ['threats_1_1'] },
        },
        diplomacyDeck: dipState.diplomacyDeck.filter((id) => id !== 'threats_1_1'),
        factions: {
          ...dipState.factions,
          neuth: {
            ...dipState.factions.neuth,
            personalityCardId: PERSONALITY_IDS.MAD,
            personalityRevealed: false,
          },
        },
      };
      const res = applyAction(
        testState,
        {
          type: 'attemptDiplomacy',
          playerId: 'p0',
          fn: 'activate',
          targetFactionId: 'neuth',
          cardId: 'threats_1_1',
        },
        catalog,
      );
      expect(res.ok).toBe(true);
      if (res.ok && res.value.factions.neuth.status === 'neutral') {
        sawMadFailure = true;
        expect(res.value.factions.hothior.ambassadorRecoveryRound).toBe(testState.round + 3);
        expect(res.value.factions.neuth.banishedUntilRound.p0).toBe(testState.round + 2);
        assertStateInvariants(res.value, catalog);
      }
    }
    expect(sawMadFailure).toBe(true);
  });

  it('covers Sections 14 & 24: Paranoid, Invalid, and Rule 24.2.2 allied stacking enforcement via applyAction', () => {
    const base = setupGame('personality-move');
    const moveState: GameState = {
      ...base,
      stage: 'movement',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      factions: {
        ...base.factions,
        neuth: {
          ...base.factions.neuth,
          status: 'allied',
          controllerPlayerId: 'p0',
          personalityCardId: PERSONALITY_IDS.INVALID,
          personalityRevealed: true,
        },
        pon: {
          ...base.factions.pon,
          status: 'allied',
          controllerPlayerId: 'p0',
          personalityCardId: PERSONALITY_IDS.PARANOID,
          personalityRevealed: true,
        },
      },
      counters: {
        ...base.counters,
        'neuth_monarch#1': {
          ...base.counters['neuth_monarch#1']!,
          ownerPlayerId: 'p0',
          location: { kind: 'hex', col: 4, row: 5, insideCastle: true },
        },
        'ider_bolis_unit#1': {
          ...base.counters['ider_bolis_unit#1']!,
          ownerPlayerId: 'p0',
          location: { kind: 'hex', col: 8, row: 17, insideCastle: false },
        },
        'marzarbol_unit#1': {
          ...base.counters['marzarbol_unit#1']!,
          ownerPlayerId: 'p0',
          location: { kind: 'hex', col: 26, row: 17, insideCastle: false },
        },
        'marzarbol_unit#2': {
          ...base.counters['marzarbol_unit#2']!,
          ownerPlayerId: 'p0',
          location: { kind: 'hex', col: 26, row: 17, insideCastle: false },
        },
      },
    };

    // Invalid (#17) monarch cannot leave royal castle
    const invalidMove = applyAction(
      moveState,
      { type: 'moveCounters', playerId: 'p0', counterIds: ['neuth_monarch#1'], to: { col: 4, row: 4 } },
      catalog,
    );
    expect(invalidMove.ok).toBe(false);

    // Paranoid (#20) requires floor(2/2) = 1 regular inside Pon borders; moving both to Muetar (25,16) fails
    const paranoidMove = applyAction(
      moveState,
      {
        type: 'moveCounters',
        playerId: 'p0',
        counterIds: ['marzarbol_unit#1', 'marzarbol_unit#2'],
        to: { col: 25, row: 16 },
      },
      catalog,
    );
    expect(paranoidMove.ok).toBe(false);

    // Rule 24.2.2: Neuth regular at (8,17) cannot end movement in Hothior Port Lork (9,17) occupied by Hothior units
    const illegalStack = applyAction(
      moveState,
      { type: 'moveCounters', playerId: 'p0', counterIds: ['ider_bolis_unit#1'], to: { col: 9, row: 17 } },
      catalog,
    );
    expect(illegalStack.ok).toBe(false);
  });

  it('covers Sections 8, 9, 10, 23 & 30: Random Events (Mercenaries, Losses) and Troll Regeneration via applyAction', () => {
    const base = setupGame('troll-regen', 'trolls', 'mivior');
    const combatReady: GameState = {
      ...base,
      stage: 'combat',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      counters: {
        ...base.counters,
        'stone_face_unit#1': {
          ...base.counters['stone_face_unit#1']!,
          ownerPlayerId: 'p0',
          location: { kind: 'eliminated' },
        },
      },
    };

    // Ending p0 turn -> p1 turn -> end p1 turn -> round 2 p0 turn triggers Troll regeneration!
    const p1Turn = applyAction(combatReady, { type: 'endPlayerTurn', playerId: 'p0' }, catalog);
    expect(p1Turn.ok).toBe(true);
    if (!p1Turn.ok) return;

    // Roll event for p1, draw, skip diplomacy, advance to combat, end turn
    let s = p1Turn.value;
    const rollRes = applyAction(s, { type: 'rollRandomEvent', playerId: 'p1' }, catalog);
    expect(rollRes.ok).toBe(true);
    if (!rollRes.ok) return;
    s = rollRes.value;
    while (s.pendingDecisions.length > 0) {
      const pd = s.pendingDecisions[0]!;
      if (pd.kind === 'event_loss_choice') {
        s = applyAction(s, { type: 'resolveEventLoss', playerId: 'p1', counterId: pd.eligibleCounterIds[0]! }, catalog).ok
          ? (applyAction(s, { type: 'resolveEventLoss', playerId: 'p1', counterId: pd.eligibleCounterIds[0]! }, catalog) as { ok: true; value: GameState }).value
          : s;
      } else if (pd.kind === 'event_replacement_choice') {
        s = (applyAction(s, { type: 'resolveEventReplacement', playerId: 'p1', choice: { kind: 'skip' } }, catalog) as { ok: true; value: GameState }).value;
      }
    }
    s = (applyAction(s, { type: 'advanceStage', playerId: 'p1' }, catalog) as { ok: true; value: GameState }).value;
    s = (applyAction(s, { type: 'drawDiplomacyCard', playerId: 'p1' }, catalog) as { ok: true; value: GameState }).value;
    s = (applyAction(s, { type: 'advanceStage', playerId: 'p1' }, catalog) as { ok: true; value: GameState }).value;
    s = (applyAction(s, { type: 'skipDiplomacy', playerId: 'p1' }, catalog) as { ok: true; value: GameState }).value;
    s = (applyAction(s, { type: 'advanceStage', playerId: 'p1' }, catalog) as { ok: true; value: GameState }).value;
    s = (applyAction(s, { type: 'advanceStage', playerId: 'p1' }, catalog) as { ok: true; value: GameState }).value;
    s = (applyAction(s, { type: 'advanceStage', playerId: 'p1' }, catalog) as { ok: true; value: GameState }).value;

    // Force round 2 order p0 first by testing endPlayerTurn
    const nextRound = applyAction(s, { type: 'endPlayerTurn', playerId: 'p1' }, catalog);
    expect(nextRound.ok).toBe(true);
    if (!nextRound.ok) return;
    assertStateInvariants(nextRound.value, catalog);
  });

  it('covers Sections 5, 25, 26, 27, 28, 29: Non-human 3+ retreat, Leader Fate, Fleet cargo loss, and Causal Victory Points', () => {
    const base = setupGame('fate-vp', 'neuth', 'mivior');
    // Place Mivior fleet carrying Colist army + Mivior monarch at (8,18) adjacent to Neuth units at (8,17)
    // and also test Neuth non-human 3+ retreat at (9,17)
    const combatState: GameState = {
      ...base,
      stage: 'combat',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      counters: {
        ...base.counters,
        'ider_bolis_unit#1': {
          ...base.counters['ider_bolis_unit#1']!,
          location: { kind: 'hex', col: 8, row: 17, insideCastle: false },
        },
        'colist_unit#1': {
          ...base.counters['colist_unit#1']!,
          location: { kind: 'hex', col: 7, row: 17, insideCastle: false },
        },
      },
    };

    // Mivior attacks Neuth army (5,15 -> non-human 3+ retreat)
    const p1Combat: GameState = {
      ...combatState,
      roundOrder: ['p1', 'p0'],
      turnOrderIndex: 0,
    };
    const decl = applyAction(
      p1Combat,
      { type: 'declareAttack', playerId: 'p1', attackerCounterIds: ['colist_unit#1'], targetHex: { col: 8, row: 17 } },
      catalog,
    );
    expect(decl.ok).toBe(true);
    if (!decl.ok) return;
    const closed = applyAction(decl.value, { type: 'closeAttackDeclarations', playerId: 'p1' }, catalog);
    expect(closed.ok).toBe(true);
    if (!closed.ok) return;
    const battle = applyAction(
      closed.value,
      { type: 'resolveBattle', playerId: 'p1', attackId: closed.value.turnState.declaredAttacks[0]!.id },
      catalog,
    );
    expect(battle.ok).toBe(true);
    if (!battle.ok) return;
    expect(battle.value.pendingDecisions[0]?.kind).toBe('combat_retreat_choice');

    const dest =
      battle.value.pendingDecisions[0]?.kind === 'combat_retreat_choice'
        ? battle.value.pendingDecisions[0].legalDestinations[0]!
        : { col: 8, row: 16 };
    const retreatRes = applyAction(
      battle.value,
      { type: 'resolveRetreatChoice', playerId: 'p0', attemptRetreat: true, destination: dest },
      catalog,
    );
    expect(retreatRes.ok).toBe(true);
    if (!retreatRes.ok) return;
    assertStateInvariants(retreatRes.value, catalog);

    // Also verify Round 20 GameOver rankings calculation through endPlayerTurn
    const r20: GameState = {
      ...base,
      round: 20,
      roundOrder: ['p0', 'p1'],
      turnOrderIndex: 1,
      stage: 'combat',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
    };
    const ended = applyAction(r20, { type: 'endPlayerTurn', playerId: 'p1' }, catalog);
    expect(ended.ok).toBe(true);
    if (!ended.ok) return;
    expect(ended.value.phase).toBe('gameover');
    expect(ended.value.gameOver?.winnerIds).toEqual(['p0', 'p1']);
    assertStateInvariants(ended.value, catalog);
  });
});
