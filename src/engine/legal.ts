import type {
  FactionId,
  GameAction,
  GameState,
  PlayerId,
  ReferenceCatalog,
} from '@/engine/types';
import { getActivePlayerId } from './rules/turns';
import { computeRemainingZornHexes, listLegalZornPlacementHexes } from './rules/deployment';
import {
  listEligibleMercenaryReserves,
  listEligibleRegularReplacements,
  listFriendlyMercenaryPlacementHexes,
} from './rules/events';
import { isAmbassadorAvailable, isBanishedFromFaction } from './rules/diplomacy';
import { evaluateSiegeRequirements } from './rules/siege';
import { findUnassignedMandatoryAttackers } from './rules/combat';

/**
 * Generates legal actions for `playerId` in the current state (used by UI and CPU).
 * Note: For movement and combat declarations, high-level stage actions and helper queries
 * are combined with movement/attack candidates so both UI and CPU share one authoritative contract.
 */
export function getLegalActions(
  state: GameState,
  playerId: PlayerId,
  catalog: ReferenceCatalog,
): GameAction[] {
  if (state.phase === 'gameover') {
    return [];
  }

  const active = getActivePlayerId(state);
  if (active !== playerId) {
    return [];
  }

  const pending = state.pendingDecisions[0];
  if (pending) {
    switch (pending.kind) {
      case 'zorn_deployment': {
        const remaining = pending.counterIds.length - pending.placedHexes.length;
        const hexes = listLegalZornPlacementHexes(catalog, pending.placedHexes).filter((coord) => {
          if (remaining <= 1) return true;
          return computeRemainingZornHexes(catalog, [...pending.placedHexes, coord], remaining - 1) !== null;
        });
        const actions: GameAction[] = hexes.map((coord) => ({
          type: 'placeZornUnit',
          playerId,
          col: coord.col,
          row: coord.row,
        }));
        if (actions.length > 0) {
          actions.push({ type: 'autoPlaceZornUnits', playerId });
        }
        return actions;
      }

      case 'event_loss_choice':
        return pending.eligibleCounterIds.map((counterId) => ({
          type: 'resolveEventLoss',
          playerId,
          counterId,
        }));

      case 'event_replacement_choice': {
        const actions: GameAction[] = [];
        if (pending.allowRegular) {
          for (const counterId of listEligibleRegularReplacements(state, playerId)) {
            actions.push({
              type: 'resolveEventReplacement',
              playerId,
              choice: { kind: 'regular', counterId },
            });
          }
        }
        if (pending.allowMercenary) {
          const mercs = listEligibleMercenaryReserves(state, playerId);
          const castleHexes = listFriendlyMercenaryPlacementHexes(state, playerId, false);
          const portHexes = listFriendlyMercenaryPlacementHexes(state, playerId, true);
          for (const counterId of mercs) {
            const c = state.counters[counterId]!;
            const hexes = c.type === 'fleet' ? portHexes : castleHexes;
            for (const h of hexes) {
              actions.push({
                type: 'resolveEventReplacement',
                playerId,
                choice: { kind: 'mercenary', counterId, col: h.col, row: h.row },
              });
            }
          }
        }
        actions.push({
          type: 'resolveEventReplacement',
          playerId,
          choice: { kind: 'skip' },
        });
        return actions;
      }

      case 'combat_retreat_choice': {
        const actions: GameAction[] = [{ type: 'resolveRetreatChoice', playerId, attemptRetreat: false }];
        for (const destination of pending.legalDestinations) {
          actions.push({
            type: 'resolveRetreatChoice',
            playerId,
            attemptRetreat: true,
            destination,
          });
        }
        return actions;
      }

      case 'combat_casualty_choice': {
        // Return a canonical selection (first `requiredLosses` eligible counters) as baseline legal action
        return [
          {
            type: 'resolveCasualtyChoice',
            playerId,
            counterIds: pending.eligibleCounterIds.slice(0, pending.requiredLosses),
          },
        ];
      }

      case 'combat_advance_choice':
        return [
          {
            type: 'resolveAdvanceChoice',
            playerId,
            counterIds: [...pending.eligibleCounterIds],
          },
          {
            type: 'resolveAdvanceChoice',
            playerId,
            counterIds: [],
          },
        ];
    }
  }

  if (state.phase !== 'playing') {
    return [];
  }

  switch (state.stage) {
    case 'rollEvents':
      return state.turnState.eventRolled
        ? [{ type: 'advanceStage', playerId }]
        : [{ type: 'rollRandomEvent', playerId }];

    case 'drawCard':
      return state.turnState.cardDrawn
        ? [{ type: 'advanceStage', playerId }]
        : [{ type: 'drawDiplomacyCard', playerId }];

    case 'diplomacy': {
      if (state.turnState.diplomacyDone) {
        return [{ type: 'advanceStage', playerId }];
      }
      const actions: GameAction[] = [{ type: 'skipDiplomacy', playerId }];
      if (isAmbassadorAvailable(state, playerId)) {
        const hand = state.players[playerId]!.hand;
        for (const fid of catalog.factionOrder) {
          const f = state.factions[fid as FactionId]!;
          if (f.status === 'player' || f.status === 'confused') continue;
          if (isBanishedFromFaction(state, playerId, f.id)) continue;

          if (f.status === 'neutral') {
            actions.push({ type: 'attemptDiplomacy', playerId, fn: 'activate', targetFactionId: f.id });
            for (const cardId of hand) {
              actions.push({
                type: 'attemptDiplomacy',
                playerId,
                fn: 'activate',
                targetFactionId: f.id,
                cardId,
              });
            }
          } else if (f.status === 'allied' && f.controllerPlayerId !== playerId) {
            actions.push({ type: 'attemptDiplomacy', playerId, fn: 'deactivate', targetFactionId: f.id });
            for (const cardId of hand) {
              actions.push({
                type: 'attemptDiplomacy',
                playerId,
                fn: 'deactivate',
                targetFactionId: f.id,
                cardId,
              });
            }
          }
        }
      }
      return actions;
    }

    case 'siegeResolution': {
      const actions: GameAction[] = [];
      for (const siege of Object.values(state.activeSieges)) {
        if (
          siege.besiegerPlayerId === playerId &&
          !state.turnState.resolvedSiegeCastleIds.includes(siege.castleId)
        ) {
          actions.push({ type: 'resolveSiege', playerId, castleId: siege.castleId });
        }
      }
      actions.push({ type: 'advanceStage', playerId });
      return actions;
    }

    case 'movement': {
      const actions: GameAction[] = [];
      for (const castle of Object.values(state.castles)) {
        if (
          !castle.plundered &&
          castle.controlledByPlayerId !== playerId &&
          !state.activeSieges[castle.id] &&
          evaluateSiegeRequirements(state, catalog, playerId, castle.id).ok
        ) {
          actions.push({ type: 'declareSiege', playerId, castleId: castle.id });
        }
      }
      actions.push({ type: 'advanceStage', playerId });
      return actions;
    }

    case 'combat': {
      const unresolved = state.turnState.declaredAttacks.filter((a) => !a.resolved);
      if (state.turnState.declarationsClosed) {
        if (unresolved.length > 0) {
          return unresolved.map((a) => ({
            type: 'resolveBattle',
            playerId,
            attackId: a.id,
          }));
        }
        return [{ type: 'endPlayerTurn', playerId }];
      }

      const actions: GameAction[] = [];
      if (state.turnState.declaredAttacks.length > 0) {
        if (findUnassignedMandatoryAttackers(state, catalog, playerId).length === 0) {
          actions.push({ type: 'closeAttackDeclarations', playerId });
        }
      } else {
        actions.push({ type: 'endPlayerTurn', playerId });
      }
      return actions;
    }
  }
}
