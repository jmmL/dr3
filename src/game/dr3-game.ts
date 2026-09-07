import type { Game } from 'boardgame.io';
import { INVALID_MOVE, TurnOrder } from 'boardgame.io/core';
import type { RuntimeGameState, TurnStage } from '@/types';
import { applyDomainMove, toDomainState } from './runtime-bridge';
import { buildInitialGameState, type SetupOptions } from '@/engine/domain/setup';
import { assertValidRuntimeGameState } from './runtime-state';
import {
  canControlUnitForPlayer,
  conductDiplomacyForPlayer,
  declareCombatForPlayer,
  drawDiplomacyCardForPlayer,
  findAllLegalMovements,
  findFirstCombatPair,
  hasAnyPendingCombats,
  moveUnitForPlayer,
  resolveNextCombatForPlayer,
  resolveSiegesForPlayer,
  rollRandomEventForPlayer,
  scoreVictoryPointsFromFactionState,
} from '@/engine/domain/rules';

export { toDomainState } from './runtime-bridge';

export type DR3SetupData = SetupOptions;
export type { RuntimeGameState } from '@/types';

function transitionStage(G: RuntimeGameState, nextStage: TurnStage): void {
  G.stage = nextStage;
}

function ensureStage(G: RuntimeGameState, stage: TurnStage): boolean {
  return G.stage === stage;
}

function restoreSnapshotMove(
  { G, events }: { G: RuntimeGameState; events: { setPhase?: (phase: TurnStage) => void } },
  snapshot: RuntimeGameState,
) {
  try {
    assertValidRuntimeGameState(snapshot);
  } catch {
    return INVALID_MOVE;
  }
  Object.assign(G, structuredClone(snapshot));
  if (snapshot.stage) {
    events.setPhase?.(snapshot.stage);
  }
}

export const DR3Game: Game<RuntimeGameState, Record<string, unknown>, DR3SetupData> = {
  name: 'dr3',
  setup: (_context, setupData) => {
    const initial = buildInitialGameState(setupData);
    const runtime = Object.fromEntries(
      Object.entries(initial).filter(([key]) => key !== 'hexMap'),
    ) as RuntimeGameState;
    return runtime;
  },
  disableUndo: false,
  phases: {
    rollEvents: {
      start: true,
      turn: {
        order: TurnOrder.CONTINUE,
      },
      onBegin: ({ G }) => {
        transitionStage(G, 'rollEvents');
      },
      moves: {
        restoreSnapshot: restoreSnapshotMove,
        rollRandomEvent: ({ G, playerID, events }) => {
          if (!ensureStage(G, 'rollEvents')) return INVALID_MOVE;
          const result = applyDomainMove(G, (domain) => rollRandomEventForPlayer(domain, playerID));
          if (!result.ok) return INVALID_MOVE;
          transitionStage(G, 'drawCard');
          events.setPhase?.('drawCard');
        },
      },
    },
    drawCard: {
      turn: {
        order: TurnOrder.CONTINUE,
      },
      onBegin: ({ G }) => {
        transitionStage(G, 'drawCard');
      },
      moves: {
        restoreSnapshot: restoreSnapshotMove,
        drawDiplomacyCard: ({ G, playerID, events }) => {
          if (!ensureStage(G, 'drawCard')) return INVALID_MOVE;
          const result = applyDomainMove(G, (domain) => drawDiplomacyCardForPlayer(domain, playerID));
          if (!result.ok) return INVALID_MOVE;
          transitionStage(G, 'diplomacy');
          events.setPhase?.('diplomacy');
        },
      },
    },
    diplomacy: {
      turn: {
        order: TurnOrder.CONTINUE,
      },
      onBegin: ({ G }) => {
        transitionStage(G, 'diplomacy');
      },
      moves: {
        restoreSnapshot: restoreSnapshotMove,
        conductDiplomacy: ({ G, playerID, events }, factionId: string, action: 'activate' | 'deactivate' = 'activate') => {
          if (!ensureStage(G, 'diplomacy')) return INVALID_MOVE;
          const result = applyDomainMove(G, (domain) => conductDiplomacyForPlayer(
            domain,
            playerID,
            factionId,
            action,
          ));
          if (!result.ok) return INVALID_MOVE;
          transitionStage(G, 'siegeResolution');
          events.setPhase?.('siegeResolution');
        },
      },
    },
    siegeResolution: {
      turn: {
        order: TurnOrder.CONTINUE,
      },
      onBegin: ({ G }) => {
        transitionStage(G, 'siegeResolution');
      },
      moves: {
        restoreSnapshot: restoreSnapshotMove,
        resolveSieges: ({ G, playerID, events }) => {
          if (!ensureStage(G, 'siegeResolution')) return INVALID_MOVE;
          const result = applyDomainMove(G, (domain) => resolveSiegesForPlayer(domain, playerID));
          if (!result.ok) return INVALID_MOVE;
          transitionStage(G, 'movement');
          events.setPhase?.('movement');
        },
      },
    },
    movement: {
      turn: {
        order: TurnOrder.CONTINUE,
      },
      onBegin: ({ G }) => {
        transitionStage(G, 'movement');
      },
      moves: {
        restoreSnapshot: restoreSnapshotMove,
        moveUnit: ({ G, playerID }, unitId: string, col: number, row: number) => {
          if (!ensureStage(G, 'movement')) return INVALID_MOVE;
          const result = applyDomainMove(G, (domain) =>
            moveUnitForPlayer(domain, playerID, unitId, { col, row }),
          );
          if (!result.ok) return INVALID_MOVE;
        },
        toCombatPhase: ({ G, events }) => {
          if (!ensureStage(G, 'movement')) return INVALID_MOVE;
          transitionStage(G, 'combat');
          events.setPhase?.('combat');
        },
      },
    },
    combat: {
      turn: {
        order: TurnOrder.CONTINUE,
      },
      onBegin: ({ G }) => {
        transitionStage(G, 'combat');
      },
      moves: {
        restoreSnapshot: restoreSnapshotMove,
        declareCombat: ({ G, playerID }, attackerCol: number, attackerRow: number, defenderCol: number, defenderRow: number) => {
          if (!ensureStage(G, 'combat')) return INVALID_MOVE;
          const result = applyDomainMove(G, (domain) => declareCombatForPlayer(
            domain,
            playerID,
            { col: attackerCol, row: attackerRow },
            { col: defenderCol, row: defenderRow },
          ));
          if (!result.ok) return INVALID_MOVE;
        },
        resolveCombat: ({ G, playerID }) => {
          if (!ensureStage(G, 'combat')) return INVALID_MOVE;
          const result = applyDomainMove(G, (domain) => resolveNextCombatForPlayer(domain, playerID));
          if (!result.ok) return INVALID_MOVE;
        },
        endTurn: ({ G, events }) => {
          if (!ensureStage(G, 'combat')) return INVALID_MOVE;
          if (G.pendingCombats.length > 0) return INVALID_MOVE;
          events.setPhase?.('rollEvents');
          events.endTurn?.();
        },
      },
    },
  },
  turn: {
    order: TurnOrder.DEFAULT,
    onBegin: ({ G, ctx }) => {
      G.currentTurn = ctx.turn;
      G.activePlayerIndex = G.turnOrder.indexOf(ctx.currentPlayer);
      if (G.activePlayerIndex < 0) G.activePlayerIndex = 0;

      const domainState = toDomainState(G);
      for (const unit of Object.values(G.units)) {
        if (unit.isAlive && canControlUnitForPlayer(domainState, ctx.currentPlayer, unit)) {
          unit.movementRemaining = unit.movementPoints;
        }
      }
    },
  },
  endIf: ({ G }) => {
    if (G.currentTurn < G.maxTurns) return;
    const scores = scoreVictoryPointsFromFactionState(toDomainState(G));
    const ordered = Object.entries(scores).sort((a, b) => b[1] - a[1]);
    return { winner: ordered[0]?.[0] ?? null, scores };
  },
  events: {
    endTurn: true,
    endPhase: true,
    setPhase: true,
  },
  ai: {
    enumerate: (G, ctx, playerID) => {
      if (ctx.currentPlayer !== playerID) return [];
      const stage = (ctx.phase as TurnStage | null) ?? G.stage;
      const domainState = toDomainState(G);

      if (stage === 'rollEvents') return [{ move: 'rollRandomEvent' }];
      if (stage === 'drawCard') return [{ move: 'drawDiplomacyCard' }];
      if (stage === 'diplomacy') {
        const targetFactionId = Object.keys(G.factions).find(
          (id) => id !== G.players[playerID]?.homeFactionId,
        );
        if (!targetFactionId) return [];
        return [{ move: 'conductDiplomacy', args: [targetFactionId, 'activate'] }];
      }
      if (stage === 'siegeResolution') return [{ move: 'resolveSieges' }];
      if (stage === 'movement') {
        const legalMovements = findAllLegalMovements(domainState, playerID);
        if (legalMovements.length > 0) {
          return [
            ...legalMovements.map((movement) => ({
              move: 'moveUnit',
              args: [movement.unitId, movement.destination.col, movement.destination.row],
            })),
            { move: 'toCombatPhase' },
          ];
        }
        return [{ move: 'toCombatPhase' }];
      }
      if (stage === 'combat') {
        if (hasAnyPendingCombats(domainState)) return [{ move: 'resolveCombat' }];
        const pair = findFirstCombatPair(domainState, playerID);
        if (pair) {
          return [
            {
              move: 'declareCombat',
              args: [pair.attacker.col, pair.attacker.row, pair.defender.col, pair.defender.row],
            },
            { move: 'resolveCombat' },
            { move: 'endTurn' },
          ];
        }
        return [{ move: 'endTurn' }];
      }

      return [];
    },
  },
};
