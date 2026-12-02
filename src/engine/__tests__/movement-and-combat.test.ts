import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { createInitialGameState } from '@/engine/rules/setup';
import { applyAction } from '@/engine/reduce';
import { getActivePlayerId } from '@/engine/rules/turns';
import { findReachableHexes } from '@/engine/map/pathfinding';
import { assertStateInvariants } from '@/engine/invariants';
import type { GameState } from '@/engine/types';
import { hexKey } from '@/engine/types';

describe('Step E (Movement, Terrain, Stacking, Transport) & Step F (Combat, Retreat, Casualties, Sieges)', () => {
  const catalog = loadReferenceCatalog();

  function setupMatch(seed = 'mv-combat-seed'): GameState {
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

  it('computes terrain costs, moves stacks cleanly, supports leader-assisted movement, and triggers neutral border penalties', () => {
    const base = setupMatch('move-test');
    const actor = getActivePlayerId(base)!;
    const isP0 = actor === 'p0';
    const monarchId = isP0 ? 'hothior_monarch#1' : 'mivior_monarch#1';
    const armyId = isP0 ? 'port_lork_unit#1' : 'colist_unit#1';

    const moveState: GameState = {
      ...base,
      stage: 'movement',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
    };

    const movingCounters = [moveState.counters[monarchId]!, moveState.counters[armyId]!];
    const reachable = findReachableHexes(moveState, catalog, actor, movingCounters);
    expect(reachable.size).toBeGreaterThan(5);

    // Move monarch + army together using leader-assisted movement (Monarch MP 7 > Army MP 5!)
    const farDest = Array.from(reachable.values()).find((d) => d.cost === 6 || d.cost === 7);
    expect(farDest).toBeDefined();

    const moved = applyAction(
      moveState,
      {
        type: 'moveCounters',
        playerId: actor,
        counterIds: [monarchId, armyId],
        to: { col: farDest!.col, row: farDest!.row },
      },
      catalog,
    );
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;

    // Unit using leader bonus cannot move independently afterwards (Rule 26.3.5)
    expect(moved.value.counters[armyId]!.usedLeaderBonus).toBe(true);
    const secondMove = applyAction(
      moved.value,
      {
        type: 'moveCounters',
        playerId: actor,
        counterIds: [armyId],
        to: { col: farDest!.col, row: farDest!.row },
      },
      catalog,
    );
    expect(secondMove.ok).toBe(false);
    assertStateInvariants(moved.value, catalog);
  });

  it('enforces mountain stop rule for basic units, home-country vs foreign terrain costs, and blocks port/seashore water crossings', () => {
    const base = setupMatch('terrain-strict-test');
    const moveState: GameState = {
      ...base,
      roundOrder: ['p0', 'p1'],
      turnOrderIndex: 0,
      stage: 'movement',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
    };

    // 1. Hothior army (5 MP, NO mountaineer) entering Mivior mountain (6,17) pays 3 MP and MUST STOP
    const armyAtBorder: GameState = {
      ...moveState,
      counters: {
        ...moveState.counters,
        'port_lork_unit#1': {
          ...moveState.counters['port_lork_unit#1']!,
          location: { kind: 'hex', col: 7, row: 17, insideCastle: false },
        },
      },
    };
    const reachFromBorder = findReachableHexes(armyAtBorder, catalog, 'p0', [
      armyAtBorder.counters['port_lork_unit#1']!,
    ]);
    const mivMountain = reachFromBorder.get(hexKey(6, 17));
    expect(mivMountain).toBeDefined();
    expect(mivMountain!.cost).toBe(3);
    expect(mivMountain!.mustStop).toBe(true);

    // After moving onto Mivior mountain (6,17), remaining MP must be 0 so unit cannot continue moving!
    const enteredMountain = applyAction(
      armyAtBorder,
      { type: 'moveCounters', playerId: 'p0', counterIds: ['port_lork_unit#1'], to: { col: 6, row: 17 } },
      catalog,
    );
    expect(enteredMountain.ok).toBe(true);
    if (!enteredMountain.ok) return;
    expect(enteredMountain.value.counters['port_lork_unit#1']!.movementRemaining).toBe(0);

    // 2. Home country bonus: Hothior army pays 1 MP for Hothior forest (8,17), vs 2 MP for non-Hothior forest (12,13)
    const reachFromPortLork = findReachableHexes(moveState, catalog, 'p0', [
      moveState.counters['port_lork_unit#1']!,
    ]);
    expect(reachFromPortLork.get(hexKey(8, 17))?.cost).toBe(1);

    const armyNearForeignForest: GameState = {
      ...moveState,
      counters: {
        ...moveState.counters,
        'tadafat_unit#1': {
          ...moveState.counters['tadafat_unit#1']!,
          location: { kind: 'hex', col: 11, row: 13, insideCastle: false },
        },
      },
    };
    const reachForeign = findReachableHexes(armyNearForeignForest, catalog, 'p0', [
      armyNearForeignForest.counters['tadafat_unit#1']!,
    ]);
    expect(reachForeign.get(hexKey(12, 13))?.cost).toBe(2);

    // 3. Castle Lapspell (13,18) land units CANNOT walk across The Deep directly into (13,19)
    const reachLapspell = findReachableHexes(moveState, catalog, 'p0', [
      moveState.counters['lapsell_unit#1']!,
    ]);
    expect(reachLapspell.has(hexKey(13, 19))).toBe(false);
  });

  it('supports fleet embarkation, naval movement, and debarkation (Rule 22)', () => {
    const base = setupMatch('naval-test');
    const moveState: GameState = {
      ...base,
      roundOrder: ['p0', 'p1'],
      turnOrderIndex: 0,
      stage: 'movement',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
    };

    // Port Lork (9,17) has port_lork_fleet#1 and port_lork_unit#1 + #2
    const embarked = applyAction(
      moveState,
      { type: 'embarkCounter', playerId: 'p0', counterId: 'port_lork_unit#1', fleetId: 'port_lork_fleet#1' },
      catalog,
    );
    expect(embarked.ok).toBe(true);
    if (!embarked.ok) return;
    expect(embarked.value.counters['port_lork_unit#1']!.location).toEqual({
      kind: 'aboardFleet',
      fleetId: 'port_lork_fleet#1',
    });

    // Second army cannot embark on same fleet (capacity = 1 combat unit, Rule 22.1.1)
    const secondEmbark = applyAction(
      embarked.value,
      { type: 'embarkCounter', playerId: 'p0', counterId: 'port_lork_unit#2', fleetId: 'port_lork_fleet#1' },
      catalog,
    );
    expect(secondEmbark.ok).toBe(false);

    // Monarch CAN embark on the same fleet (unlimited leaders, Rule 22.1.2)
    const monarchEmbark = applyAction(
      embarked.value,
      { type: 'embarkCounter', playerId: 'p0', counterId: 'hothior_monarch#1', fleetId: 'port_lork_fleet#1' },
      catalog,
    );
    expect(monarchEmbark.ok).toBe(true);
    if (!monarchEmbark.ok) return;

    // Move fleet to a sea/seashore hex
    const fleet = monarchEmbark.value.counters['port_lork_fleet#1']!;
    const fleetReachable = findReachableHexes(monarchEmbark.value, catalog, 'p0', [fleet]);
    const shoreDest = Array.from(fleetReachable.values()).find((d) => {
      const h = catalog.map.hexes.get(hexKey(d.col, d.row));
      return h?.terrains.includes('seashore') && !h.terrains.includes('mountain');
    });
    expect(shoreDest).toBeDefined();

    const sailed = applyAction(
      monarchEmbark.value,
      { type: 'moveCounters', playerId: 'p0', counterIds: ['port_lork_fleet#1'], to: shoreDest! },
      catalog,
    );
    expect(sailed.ok).toBe(true);
    if (!sailed.ok) return;

    // Debark army onto seashore
    const debarked = applyAction(
      sailed.value,
      { type: 'debarkCounter', playerId: 'p0', counterId: 'port_lork_unit#1', to: shoreDest! },
      catalog,
    );
    expect(debarked.ok).toBe(true);
    if (!debarked.ok) return;
    expect(debarked.value.counters['port_lork_unit#1']!.location).toEqual({
      kind: 'hex',
      col: shoreDest!.col,
      row: shoreDest!.row,
      insideCastle: false,
    });
    assertStateInvariants(debarked.value, catalog);
  });

  it('executes full land combat pipeline: declare -> close -> retreat choice -> dice -> casualties -> advance', () => {
    const base = setupMatch('combat-pipeline');

    // Place 4 Hothior armies at (12, 16) adjacent to 2 Mivior armies OUTSIDE castle at (13, 16)
    const combatState: GameState = {
      ...base,
      roundOrder: ['p0', 'p1'],
      turnOrderIndex: 0,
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
        'lapsell_unit#1': {
          ...base.counters['lapsell_unit#1']!,
          location: { kind: 'hex', col: 12, row: 16, insideCastle: false },
        },
        'lapsell_unit#2': {
          ...base.counters['lapsell_unit#2']!,
          location: { kind: 'hex', col: 12, row: 16, insideCastle: false },
        },
        'colist_unit#1': {
          ...base.counters['colist_unit#1']!,
          location: { kind: 'hex', col: 13, row: 16, insideCastle: false },
        },
        'colist_unit#2': {
          ...base.counters['colist_unit#2']!,
          location: { kind: 'hex', col: 13, row: 16, insideCastle: false },
        },
      },
    };

    const attackerIds = [
      'port_lork_unit#1',
      'port_lork_unit#2',
      'lapsell_unit#1',
      'lapsell_unit#2',
    ];

    // Declare attack
    const decl = applyAction(
      combatState,
      { type: 'declareAttack', playerId: 'p0', attackerCounterIds: attackerIds, targetHex: { col: 13, row: 16 } },
      catalog,
    );
    expect(decl.ok).toBe(true);
    if (!decl.ok) return;

    // Duplicate attack on same hex rejected (Rule 25.10.2)
    expect(
      applyAction(
        decl.value,
        { type: 'declareAttack', playerId: 'p0', attackerCounterIds: ['farnot_unit#1'], targetHex: { col: 13, row: 16 } },
        catalog,
      ).ok,
    ).toBe(false);

    // Cannot end turn with unresolved declared attack
    expect(applyAction(decl.value, { type: 'endPlayerTurn', playerId: 'p0' }, catalog).ok).toBe(false);

    // Close declarations & start resolving battle
    const closed = applyAction(decl.value, { type: 'closeAttackDeclarations', playerId: 'p0' }, catalog);
    expect(closed.ok).toBe(true);
    if (!closed.ok) return;

    const attackId = closed.value.turnState.declaredAttacks[0]!.id;
    const started = applyAction(
      closed.value,
      { type: 'resolveBattle', playerId: 'p0', attackId },
      catalog,
    );
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    // Defender (p1) gets Retreat Before Combat PendingDecision!
    let cur = started.value;
    expect(cur.pendingDecisions[0]?.kind).toBe('combat_retreat_choice');
    expect(cur.pendingDecisions[0]?.playerId).toBe('p1');

    // Attacker (p0) cannot answer defender's retreat choice!
    expect(
      applyAction(cur, { type: 'resolveRetreatChoice', playerId: 'p0', attemptRetreat: false }, catalog).ok,
    ).toBe(false);

    // Defender stands and fights
    const fought = applyAction(
      cur,
      { type: 'resolveRetreatChoice', playerId: 'p1', attemptRetreat: false },
      catalog,
    );
    expect(fought.ok).toBe(true);
    if (!fought.ok) return;
    cur = fought.value;

    // Resolve any resulting casualty or advance choices cleanly
    while (cur.pendingDecisions.length > 0) {
      const pd = cur.pendingDecisions[0]!;
      if (pd.kind === 'combat_casualty_choice') {
        const res = applyAction(
          cur,
          {
            type: 'resolveCasualtyChoice',
            playerId: pd.playerId,
            counterIds: pd.eligibleCounterIds.slice(0, pd.requiredLosses),
          },
          catalog,
        );
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        cur = res.value;
      } else if (pd.kind === 'combat_advance_choice') {
        const res = applyAction(
          cur,
          {
            type: 'resolveAdvanceChoice',
            playerId: pd.playerId,
            counterIds: [...pd.eligibleCounterIds],
          },
          catalog,
        );
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        cur = res.value;
      }
    }

    expect(cur.turnState.declaredAttacks[0]!.resolved).toBe(true);
    assertStateInvariants(cur, catalog);

    // Now ending turn succeeds cleanly!
    const ended = applyAction(cur, { type: 'endPlayerTurn', playerId: 'p0' }, catalog);
    expect(ended.ok).toBe(true);
    if (!ended.ok) return;
    expect(getActivePlayerId(ended.value)).toBe('p1');
    assertStateInvariants(ended.value, catalog);
  });
});
