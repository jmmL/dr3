/** Combined attacks, Bad Omens and siege counting, as printed in the DR3 rulebook. */
import { describe, expect, it } from 'vitest';
import { chooseCombatDeclaration } from '@/ai/cpu-driver';
import { loadReferenceCatalog } from '@/data/load-refs';
import { assertStateInvariants } from '@/engine/invariants';
import { getHex, getNeighborCoords, hasTerrain, isAdjacent } from '@/engine/map/hex-grid';
import { canUnitCrossHexsideForCombat } from '@/engine/map/terrain';
import { getPlayerView } from '@/engine/view';
import { applyAction } from '@/engine/reduce';
import { computeCombatMath, listCombinedTargets } from '@/engine/rules/combat';
import { createInitialGameState } from '@/engine/rules/setup';
import { evaluateSiegeRequirements } from '@/engine/rules/siege';
import type { Counter, GameAction, GameState, HexCoord } from '@/engine/types';

const catalog = loadReferenceCatalog();

function newGame(seed: string): GameState {
  const res = createInitialGameState(
    {
      seed,
      players: (['hothior', 'mivior'] as const).map((homeFactionId, i) => ({
        id: `p${i}`,
        name: `Player ${i}`,
        isCpu: true,
        homeFactionId,
      })),
      options: { allowPlayerReentry: false },
    },
    catalog,
  );
  if (!res.ok) throw new Error(res.reason);
  return { ...res.value, roundOrder: ['p0', 'p1'], turnOrderIndex: 0 };
}

function act(state: GameState, action: GameAction): GameState {
  const res = applyAction(state, action, catalog);
  if (!res.ok) throw new Error(`${action.type}: ${res.reason}`);
  assertStateInvariants(res.value, catalog);
  return res.value;
}

const isPlain = (hex: HexCoord) => {
  const data = getHex(catalog.map, hex.col, hex.row);
  return Boolean(
    data &&
      !data.cityId &&
      !['mountain', 'mountain_pass', 'sea', 'lake'].some((t) => hasTerrain(data, t as never)),
  );
};

/** An origin hex bordering two adjacent target hexes, all open land. */
function findTriangle(state: GameState): [HexCoord, HexCoord, HexCoord] {
  const crosses = (a: HexCoord, b: HexCoord) =>
    canUnitCrossHexsideForCombat(
      catalog.map,
      state,
      'army',
      getHex(catalog.map, a.col, a.row)!,
      getHex(catalog.map, b.col, b.row)!,
      'p0',
    );
  for (let col = 5; col < 30; col += 1) {
    for (let row = 5; row < 30; row += 1) {
      const origin = { col, row };
      if (!isPlain(origin)) continue;
      const near = getNeighborCoords(catalog.map, col, row).filter(
        (h) => isPlain(h) && crosses(origin, h),
      );
      for (const a of near) {
        const b = near.find((h) => isAdjacent(a, h));
        if (b) return [origin, a, b];
      }
    }
  }
  throw new Error('No triangle of open hexes on the map');
}

function place(state: GameState, id: string, owner: string, location: Counter['location']): GameState {
  const counter = state.counters[id]!;
  return {
    ...state,
    counters: { ...state.counters, [id]: { ...counter, ownerPlayerId: owner, location } },
  };
}

const at = (hex: HexCoord): Counter['location'] => ({ kind: 'hex', ...hex, insideCastle: false });

const armiesOf = (state: GameState, factionId: string) =>
  Object.values(state.counters).filter((c) => c.type === 'army' && c.factionId === factionId);

/** Three p0 armies facing one p1 army in each of two adjacent hexes, ready to attack. */
function facingTwoStacks(seed: string, attackerCount = 3) {
  let state = newGame(seed);
  const [origin, a, b] = findTriangle(state);
  // Clear the board of everyone else so nothing nearby interferes.
  state = {
    ...state,
    counters: Object.fromEntries(
      Object.entries(state.counters).map(([id, c]) => [
        id,
        { ...c, location: { kind: 'reserve' as const }, ownerPlayerId: c.ownerPlayerId },
      ]),
    ),
  };
  const mine = armiesOf(state, 'hothior').slice(0, attackerCount);
  const theirs = armiesOf(state, 'mivior').slice(0, 2);
  for (const c of mine) state = place(state, c.id, 'p0', at(origin));
  state = place(state, theirs[0]!.id, 'p1', at(a));
  state = place(state, theirs[1]!.id, 'p1', at(b));
  state = {
    ...state,
    stage: 'combat',
    turnState: { ...state.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
  };
  return { state, origin, a, b, ids: mine.map((c) => c.id), theirs: theirs.map((c) => c.id) };
}

function fight(start: GameState, retreat: boolean): GameState {
  let state = start;
  for (let i = 0; i < 20 && state.pendingDecisions.length > 0; i += 1) {
    const d = state.pendingDecisions[0]!;
    if (d.kind === 'combat_retreat_choice') {
      state = act(state, {
        type: 'resolveRetreatChoice',
        playerId: d.playerId,
        attemptRetreat: retreat,
        ...(retreat ? { destination: d.legalDestinations[0]! } : {}),
      });
    } else if (d.kind === 'combat_casualty_choice') {
      state = act(state, {
        type: 'resolveCasualtyChoice',
        playerId: d.playerId,
        counterIds: d.eligibleCounterIds.slice(0, d.requiredLosses),
      });
    } else if (d.kind === 'combat_advance_choice') {
      state = act(state, {
        type: 'resolveAdvanceChoice',
        playerId: d.playerId,
        counterIds: d.eligibleCounterIds.slice(0, 1),
      });
    } else {
      throw new Error(`Unexpected decision ${d.kind}`);
    }
  }
  return state;
}

describe('Attacking adjacent stacks as one (p. 14)', () => {
  it('fights both stacks as a single strength total in one battle', () => {
    const { state, a, b, ids } = facingTwoStacks('combined');
    expect(listCombinedTargets(state, catalog, 'p0', ids)).toHaveLength(1);
    const math = computeCombatMath(state, catalog, ids, a, 'p1', [b])!;
    expect(math.defenderUnitCount).toBe(2);
    expect(math.ratioAttackerMod).toBe(0);

    let next = act(state, {
      type: 'declareAttack',
      playerId: 'p0',
      attackerCounterIds: ids,
      targetHex: a,
      additionalTargetHexes: [b],
    });
    expect(next.turnState.attackedHexKeys).toHaveLength(2);
    expect(
      applyAction(next, { type: 'declareAttack', playerId: 'p0', attackerCounterIds: ids, targetHex: b }, catalog).ok,
    ).toBe(false);
    next = act(next, { type: 'closeAttackDeclarations', playerId: 'p0' });
    next = act(next, { type: 'resolveBattle', playerId: 'p0', attackId: next.turnState.declaredAttacks[0]!.id });
    next = fight(next, false);
    expect(next.turnState.declaredAttacks[0]!.resolved).toBe(true);
    expect(next.log.filter((e) => e.message.startsWith('Battle at'))).toHaveLength(1);
  });

  it('gives each target stack its own retreat, never into the other target', () => {
    const { state, a, b, ids } = facingTwoStacks('combined-retreat');
    let next = act(state, {
      type: 'declareAttack',
      playerId: 'p0',
      attackerCounterIds: ids,
      targetHex: a,
      additionalTargetHexes: [b],
    });
    next = act(next, { type: 'closeAttackDeclarations', playerId: 'p0' });
    next = act(next, { type: 'resolveBattle', playerId: 'p0', attackId: next.turnState.declaredAttacks[0]!.id });
    const first = next.pendingDecisions[0]!;
    if (first.kind !== 'combat_retreat_choice') throw new Error('Expected a retreat offer');
    expect(first.targetHex).toEqual(a);
    expect(first.legalDestinations).not.toContainEqual(b);
    next = act(next, { type: 'resolveRetreatChoice', playerId: 'p1', attemptRetreat: false });
    expect(next.pendingDecisions[0]).toMatchObject({ kind: 'combat_retreat_choice', targetHex: b });
    next = fight(next, true);
    expect(next.turnState.declaredAttacks[0]!.resolved).toBe(true);
  });

  it('lets the rest of a stack join an attack already declared', () => {
    const { state, a, ids } = facingTwoStacks('join');
    let next = act(state, { type: 'declareAttack', playerId: 'p0', attackerCounterIds: ids.slice(0, 1), targetHex: a });
    next = act(next, { type: 'declareAttack', playerId: 'p0', attackerCounterIds: ids.slice(1), targetHex: a });
    expect(next.turnState.declaredAttacks).toHaveLength(1);
    expect(next.turnState.declaredAttacks[0]!.attackerCounterIds).toEqual(ids);
    act(next, { type: 'closeAttackDeclarations', playerId: 'p0' });
  });

  it('is used by the computer player when it beats attacking one stack', () => {
    const { state, ids } = facingTwoStacks('cpu', 6);
    const choice = chooseCombatDeclaration(getPlayerView(state, 'p0'), catalog);
    expect(choice).toMatchObject({ type: 'declareAttack' });
    if (choice?.type !== 'declareAttack') throw new Error('No attack');
    expect(choice.attackerCounterIds).toHaveLength(ids.length);
    act(state, choice);
  });
});

describe('Bad Omens (p. 6)', () => {
  it('can strike a kingdom belonging to another player', () => {
    const struck = new Set<string>();
    for (let i = 0; i < 600 && struck.size < 2; i += 1) {
      const state = newGame(`omens-${i}`);
      const res = applyAction(state, { type: 'rollRandomEvent', playerId: 'p0' }, catalog);
      if (res.ok && res.value.turnState.badOmensFactionId) struck.add(res.value.turnState.badOmensFactionId);
    }
    expect(struck).toEqual(new Set(['hothior', 'mivior']));
  });
});

describe('Who counts in a siege (p. 9-10)', () => {
  function fleetBesiegingWithCargo() {
    let state = newGame('cargo');
    const castle = Object.values(state.castles).find((c) => c.controlledByPlayerId === 'p1' && c.isPort)!;
    const castleHex = getHex(catalog.map, castle.col, castle.row)!;
    const water = getNeighborCoords(catalog.map, castle.col, castle.row).find((h) =>
      canUnitCrossHexsideForCombat(catalog.map, state, 'fleet', getHex(catalog.map, h.col, h.row)!, castleHex, 'p0'),
    )!;
    const fleet = Object.values(state.counters).find((c) => c.type === 'fleet')!;
    const army = armiesOf(state, 'hothior')[0]!;
    state = place(state, fleet.id, 'p0', at(water));
    state = place(state, army.id, 'p0', { kind: 'aboardFleet', fleetId: fleet.id });
    return { state, castle, fleet, army };
  }

  it('counts armies aboard a besieging fleet', () => {
    const { state, castle, fleet, army } = fleetBesiegingWithCargo();
    const ids = evaluateSiegeRequirements(state, catalog, 'p0', castle.id).besiegingCounterIds;
    expect(ids).toContain(fleet.id);
    expect(ids).toContain(army.id);
  });

  it('ignores units that retreated until their owner’s movement step ends', () => {
    const { state, castle, fleet, army } = fleetBesiegingWithCargo();
    const held: GameState = {
      ...state,
      stage: 'movement',
      turnState: { ...state.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      counters: { ...state.counters, [fleet.id]: { ...state.counters[fleet.id]!, heldFromSiege: true } },
    };
    const before = evaluateSiegeRequirements(held, catalog, 'p0', castle.id).besiegingCounterIds;
    expect(before).not.toContain(fleet.id);
    expect(before).not.toContain(army.id);
    const after = act(held, { type: 'advanceStage', playerId: 'p0' });
    expect(evaluateSiegeRequirements(after, catalog, 'p0', castle.id).besiegingCounterIds).toContain(fleet.id);
  });
});
