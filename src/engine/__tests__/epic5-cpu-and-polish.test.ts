import { describe, expect, it, vi } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { createInitialGameState } from '@/engine/rules/setup';
import { getPlayerView } from '@/engine/view';
import { applyAction } from '@/engine/reduce';
import {
  assertStateInvariants,
  validateActionTransition,
  validateStateInvariants,
} from '@/engine/invariants';
import { getHex, getNeighborCoords } from '@/engine/map/hex-grid';
import {
  ISLE_OF_FRIGHT_COORD,
  canUnitCrossHexsideForCombat,
  isLandBoundaryBlockedForFleet,
  isLandPassableHex,
  isSeaAccessibleHex,
} from '@/engine/map/terrain';
import { pickCpuActionFromState } from '@/ai/cpu-driver';
import {
  buildCastleSiegePlan,
  evaluateMonarchThreat,
  scoreMultiHexAttack,
} from '@/ai/cpu-tactics';
import { CpuWorkerClient } from '@/ai/cpu-worker-client';
import { getFactionBadgeMeta } from '@/ui/faction-badges';
import type { Counter, FactionId, GameAction, GameState } from '@/engine/types';
import { hexKey } from '@/engine/types';

const catalog = loadReferenceCatalog();

function createTwoPlayerGame(
  p0Faction: FactionId = 'hothior',
  p1Faction: FactionId = 'shucassam',
  seed = 'epic5-seed',
): GameState {
  const res = createInitialGameState(
    {
      seed,
      players: [
        { id: 'p0', name: 'Human', isCpu: false, homeFactionId: p0Faction },
        { id: 'p1', name: 'CPU', isCpu: true, homeFactionId: p1Faction },
      ],
    },
    catalog,
  );
  if (!res.ok) throw new Error(res.reason);
  return {
    ...res.value,
    roundOrder: ['p1', 'p0'],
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

describe('Epic 5 — Strategic CPU Upgrades & Release Polish', () => {
  it('plans deliberate castle-surrounding sieges including port fleets and declares legal siege', () => {
    const base = createTwoPlayerGame('hothior', 'shucassam');
    const portCastle = Object.values(base.castles).find(
      (c) => c.controlledByPlayerId === 'p0' && c.isPort && !c.plundered,
    )!;
    const castleHex = getHex(catalog.map, portCastle.col, portCastle.row)!;
    const neighbors = getNeighborCoords(catalog.map, portCastle.col, portCastle.row);

    const p1Armies = Object.values(base.counters).filter(
      (c) => c.ownerPlayerId === 'p1' && c.type === 'army',
    );
    const p1Fleet = Object.values(base.counters).find(
      (c) => c.ownerPlayerId === 'p1' && c.type === 'fleet',
    )!;
    const mercArmies = Object.values(base.counters).filter(
      (c) => c.isMercenary && c.type === 'army' && c.location.kind === 'reserve',
    );
    const allCpuLand = [...p1Armies, ...mercArmies];

    let fleetTarget: { col: number; row: number } | undefined;
    let fleetOrigin: { col: number; row: number } | undefined;
    for (const nb of neighbors) {
      const nbHex = getHex(catalog.map, nb.col, nb.row);
      if (!nbHex || !canUnitCrossHexsideForCombat(catalog.map, base, 'fleet', nbHex, castleHex, 'p1')) {
        continue;
      }
      const candOrigin = getNeighborCoords(catalog.map, nb.col, nb.row).find((c) => {
        const ch = getHex(catalog.map, c.col, c.row);
        if (!ch || !isSeaAccessibleHex(ch, base, 'p1')) return false;
        if (c.col === portCastle.col && c.row === portCastle.row) return false;
        if (neighbors.some((other) => other.col === c.col && other.row === c.row)) return false;
        if (c.col === ISLE_OF_FRIGHT_COORD.col && c.row === ISLE_OF_FRIGHT_COORD.row) return false;
        return !isLandBoundaryBlockedForFleet(catalog.map, ch, nbHex);
      });
      if (candOrigin) {
        fleetTarget = nb;
        fleetOrigin = candOrigin;
        break;
      }
    }
    expect(fleetTarget).toBeDefined();
    expect(fleetOrigin).toBeDefined();
    if (!fleetTarget || !fleetOrigin) throw new Error('missing fleet coords');

    const counters: Record<string, Counter> = { ...base.counters };
    // Clear enemy combat units and unrelated p1 armies/fleets so only the besieging force is active
    for (const c of Object.values(counters)) {
      if (
        (c.ownerPlayerId === 'p0' || c.ownerPlayerId === 'p1') &&
        (c.type === 'army' || c.type === 'fleet')
      ) {
        counters[c.id] = {
          ...c,
          ownerPlayerId: c.isMercenary ? null : c.ownerPlayerId,
          location: { kind: 'reserve' },
        };
      }
    }

    // Cover every land neighbor except fleetTarget, leaving port fleet missing so CPU moves fleet into position
    let landIdx = 0;
    for (const nb of neighbors) {
      if (nb.col === fleetTarget.col && nb.row === fleetTarget.row) continue;
      const nbHex = getHex(catalog.map, nb.col, nb.row);
      if (!nbHex || !isLandPassableHex(nbHex)) continue;
      const u1 = allCpuLand[landIdx++];
      if (u1) {
        counters[u1.id] = {
          ...u1,
          ownerPlayerId: 'p1',
          location: { kind: 'hex', col: nb.col, row: nb.row, insideCastle: false },
          movementRemaining: u1.movementAllowance,
        };
      }
      if (landIdx <= 2) {
        const u2 = allCpuLand[landIdx++];
        if (u2) {
          counters[u2.id] = {
            ...u2,
            ownerPlayerId: 'p1',
            location: { kind: 'hex', col: nb.col, row: nb.row, insideCastle: false },
            movementRemaining: u2.movementAllowance,
          };
        }
      }
    }
    counters[p1Fleet.id] = {
      ...p1Fleet,
      ownerPlayerId: 'p1',
      location: { kind: 'hex', col: fleetOrigin.col, row: fleetOrigin.row, insideCastle: false },
      movementRemaining: p1Fleet.movementAllowance,
    };

    const siegeSetupState: GameState = {
      ...base,
      stage: 'movement',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      counters,
    };

    const plan = buildCastleSiegePlan(getPlayerView(siegeSetupState, 'p1'), siegeSetupState, catalog, 'p1');
    expect(plan.targetCastleIds).toContain(portCastle.id);
    expect(plan.portFleetHexKeys.has(hexKey(fleetTarget.col, fleetTarget.row))).toBe(true);

    // Step 1: CPU sails its fleet onto fleetTarget to cover the port hexside
    const moveFleetAct = pickCpuActionFromState(siegeSetupState, 'p1', catalog);
    expect(moveFleetAct?.type).toBe('moveCounters');
    if (moveFleetAct?.type === 'moveCounters') {
      expect(moveFleetAct.counterIds).toContain(p1Fleet.id);
      expect(moveFleetAct.to).toEqual(fleetTarget);
    }
    const afterFleetMove = runCheckedAction(siegeSetupState, moveFleetAct!);

    // Step 2: CPU immediately declares legal siege on the port castle
    const siegeAct = pickCpuActionFromState(afterFleetMove, 'p1', catalog);
    expect(siegeAct).toEqual({ type: 'declareSiege', playerId: 'p1', castleId: portCastle.id });
    const afterSiege = runCheckedAction(afterFleetMove, siegeAct!);
    expect(afterSiege.activeSieges[portCastle.id]).toBeDefined();
  });

  it('protects exposed home monarch (insideCastle retreat) and prefers multi-hex combined attacks without home-monarch suicide', () => {
    const base = createTwoPlayerGame('hothior', 'muetar');
    const muetarCastle = Object.values(base.castles).find(
      (c) => c.controlledByPlayerId === 'p1' && !c.plundered,
    )!;
    const muetarMonarch = Object.values(base.counters).find(
      (c) => c.ownerPlayerId === 'p1' && c.type === 'monarch',
    )!;
    const muetarArmies = Object.values(base.counters).filter(
      (c) => c.ownerPlayerId === 'p1' && c.type === 'army',
    );
    const enemyArmies = Object.values(base.counters).filter(
      (c) => c.ownerPlayerId === 'p0' && c.type === 'army',
    );

    const nbs = getNeighborCoords(catalog.map, muetarCastle.col, muetarCastle.row).filter((c) => {
      const h = getHex(catalog.map, c.col, c.row);
      return Boolean(h && isLandPassableHex(h));
    });

    // Exposed monarch standing outside friendly castle while 2 enemy armies are within distance 2
    const threatCounters: Record<string, Counter> = {
      ...base.counters,
      [muetarMonarch.id]: {
        ...muetarMonarch,
        location: { kind: 'hex', col: muetarCastle.col, row: muetarCastle.row, insideCastle: false },
      },
      [enemyArmies[0]!.id]: {
        ...enemyArmies[0]!,
        location: { kind: 'hex', col: nbs[0]!.col, row: nbs[0]!.row, insideCastle: false },
      },
      [enemyArmies[1]!.id]: {
        ...enemyArmies[1]!,
        location: { kind: 'hex', col: nbs[0]!.col, row: nbs[0]!.row, insideCastle: false },
      },
    };
    const threatState: GameState = {
      ...base,
      stage: 'movement',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      counters: threatCounters,
    };

    const report = evaluateMonarchThreat(getPlayerView(threatState, 'p1'), catalog, 'p1');
    expect(report?.exposed).toBe(true);
    expect(report?.canEnterCastleHere).toBe(true);

    const guardAction = pickCpuActionFromState(threatState, 'p1', catalog);
    expect(guardAction).toEqual({
      type: 'toggleCastlePosition',
      playerId: 'p1',
      counterIds: [muetarMonarch.id],
      insideCastle: true,
    });
    const sheltered = runCheckedAction(threatState, guardAction!);
    expect(sheltered.counters[muetarMonarch.id]!.location).toEqual({
      kind: 'hex',
      col: muetarCastle.col,
      row: muetarCastle.row,
      insideCastle: true,
    });

    // Combined multi-hex attack scores higher than single-hex attack and strips home monarch
    const targetHex = nbs[0]!;
    const secondAdj = getNeighborCoords(catalog.map, targetHex.col, targetHex.row).find(
      (c) => (c.col !== muetarCastle.col || c.row !== muetarCastle.row) && isLandPassableHex(getHex(catalog.map, c.col, c.row)!),
    )!;
    const combatCounters: Record<string, Counter> = {
      ...base.counters,
      [enemyArmies[0]!.id]: {
        ...enemyArmies[0]!,
        location: { kind: 'hex', col: targetHex.col, row: targetHex.row, insideCastle: false },
      },
      [muetarArmies[0]!.id]: {
        ...muetarArmies[0]!,
        location: { kind: 'hex', col: muetarCastle.col, row: muetarCastle.row, insideCastle: false },
      },
      [muetarMonarch.id]: {
        ...muetarMonarch,
        location: { kind: 'hex', col: muetarCastle.col, row: muetarCastle.row, insideCastle: false },
      },
      [muetarArmies[1]!.id]: {
        ...muetarArmies[1]!,
        location: { kind: 'hex', col: secondAdj.col, row: secondAdj.row, insideCastle: false },
      },
    };
    const combatState: GameState = {
      ...base,
      stage: 'combat',
      turnState: { ...base.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
      counters: combatCounters,
    };
    const viewP1 = getPlayerView(combatState, 'p1');
    const singleScore = scoreMultiHexAttack(
      viewP1,
      combatState,
      catalog,
      'p1',
      targetHex,
      [combatCounters[muetarArmies[0]!.id]!, combatCounters[muetarMonarch.id]!],
    );
    const multiScore = scoreMultiHexAttack(
      viewP1,
      combatState,
      catalog,
      'p1',
      targetHex,
      [
        combatCounters[muetarArmies[0]!.id]!,
        combatCounters[muetarArmies[1]!.id]!,
        combatCounters[muetarMonarch.id]!,
      ],
    );
    expect(multiScore).not.toBeNull();
    expect(singleScore).not.toBeNull();
    expect(multiScore!.originHexCount).toBe(2);
    expect(multiScore!.attackerIds).not.toContain(muetarMonarch.id);
    expect(multiScore!.score).toBeGreaterThan(singleScore!.score);
  });

  it('cancels in-flight CPU worker jobs cleanly and provides unique colorblind faction monograms', async () => {
    // Verify synchronous fallback when Worker is undefined
    const client = new CpuWorkerClient(catalog);
    const game = createTwoPlayerGame();
    const view = getPlayerView(game, 'p1');
    const act = await client.requestAction(view, [{ type: 'rollRandomEvent', playerId: 'p1' }]);
    expect(act).toEqual({ type: 'rollRandomEvent', playerId: 'p1' });

    // Verify epoch cancellation terminates mock Worker and resolves pending promise to null
    const terminateSpy = vi.fn();
    let capturedOnMessage: ((e: { data: unknown }) => void) | null = null;
    class MockWorker {
      onmessage: ((e: { data: unknown }) => void) | null = null;
      onerror: (() => void) | null = null;
      postMessage() {
        capturedOnMessage = this.onmessage;
      }
      terminate() {
        terminateSpy();
      }
    }
    vi.stubGlobal('Worker', MockWorker);
    try {
      const asyncClient = new CpuWorkerClient(catalog);
      const pendingPromise = asyncClient.requestAction(view, [
        { type: 'rollRandomEvent', playerId: 'p1' },
      ]);
      asyncClient.cancelPending();
      const canceledResult = await pendingPromise;
      expect(canceledResult).toBeNull();
      expect(terminateSpy).toHaveBeenCalledTimes(1);

      // Late worker reply after cancellation is ignored cleanly
      expect(() =>
        capturedOnMessage?.({ data: { requestId: 1, action: { type: 'rollRandomEvent', playerId: 'p1' } } }),
      ).not.toThrow();
      asyncClient.dispose();
    } finally {
      vi.unstubAllGlobals();
    }

    // Verify every Basic Game faction + mercenary has a unique monogram code
    const seenCodes = new Set<string>();
    for (const fid of [...catalog.factionOrder, 'mercenary' as const]) {
      const meta = getFactionBadgeMeta(fid, catalog);
      expect(meta.code.length).toBeGreaterThanOrEqual(2);
      expect(seenCodes.has(meta.code)).toBe(false);
      seenCodes.add(meta.code);
    }
  });

  it('evacuates home-kingdom passengers cleanly when an allied carrier fleet withdraws on deactivation', () => {
    const base = createTwoPlayerGame('hothior', 'shucassam', 'aboard-evac-seed');
    const fleetOwner = base.roundOrder[base.turnOrderIndex]!;
    const hothiorPassenger = Object.values(base.counters).find(
      (c) =>
        c.ownerPlayerId === fleetOwner &&
        c.factionId === base.players[fleetOwner]!.homeFactionId &&
        c.type === 'army',
    )!;
    const miviorFleet = Object.values(base.counters).find(
      (c) => c.factionId === 'mivior' && c.type === 'fleet',
    )!;

    // Simulate Mivior allied to active player, deactivated this turn, carrying a home-kingdom army
    const homeCastle = Object.values(base.castles).find(
      (c) => c.controlledByPlayerId === fleetOwner && c.isRoyal && !c.plundered,
    )!;

    const counters = {
      ...base.counters,
      [miviorFleet.id]: {
        ...miviorFleet,
        ownerPlayerId: fleetOwner,
        location: { kind: 'hex' as const, col: homeCastle.col, row: homeCastle.row, insideCastle: false },
      },
      [hothiorPassenger.id]: {
        ...hothiorPassenger,
        ownerPlayerId: fleetOwner,
        location: { kind: 'aboardFleet' as const, fleetId: miviorFleet.id },
      },
    };
    const staged: GameState = {
      ...base,
      stage: 'combat',
      turnState: {
        ...base.turnState,
        eventRolled: true,
        cardDrawn: true,
        diplomacyDone: true,
        declarationsClosed: true,
        deactivatedFactionIds: ['mivior'],
      },
      factions: {
        ...base.factions,
        mivior: {
          ...base.factions.mivior,
          status: 'neutral',
          controllerPlayerId: null,
        },
      },
      counters,
    };

    const ended = runCheckedAction(staged, { type: 'endPlayerTurn', playerId: fleetOwner });
    expect(ended.counters[miviorFleet.id]!.location.kind).toBe('reserve');
    expect(ended.counters[hothiorPassenger.id]!.location).toEqual({
      kind: 'hex',
      col: homeCastle.col,
      row: homeCastle.row,
      insideCastle: true,
    });
    expect(validateStateInvariants(ended, catalog)).toEqual([]);
  });
});
