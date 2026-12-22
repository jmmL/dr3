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
import {
  isAmbassadorAvailable,
  isBanishedFromFaction,
  listEligibleForcedPeaceTargets,
} from './rules/diplomacy';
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

      case 'combat_advance_choice': {
        const actions: GameAction[] = [
          {
            type: 'resolveAdvanceChoice',
            playerId,
            counterIds: [...pending.eligibleCounterIds],
          },
        ];
        if (pending.reliefCastleId) {
          actions.push({
            type: 'resolveAdvanceChoice',
            playerId,
            counterIds: [...pending.eligibleCounterIds],
            enterReliefCastle: true,
            reliefInsideCastle: true,
          });
        }
        actions.push({
          type: 'resolveAdvanceChoice',
          playerId,
          counterIds: [],
        });
        return actions;
      }

      case 'prisoner_capture_choice':
        return [
          { type: 'resolvePrisonerCaptureChoice', playerId, execute: false },
          { type: 'resolvePrisonerCaptureChoice', playerId, execute: true },
        ];

      case 'player_reentry_vote':
        return [
          { type: 'resolvePlayerReentryVote', playerId, approve: true },
          { type: 'resolvePlayerReentryVote', playerId, approve: false },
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
      const actions: GameAction[] = [];

      // Rules 17.13 & 28.5: Forced Peace (no ambassador required)
      for (const fp of listEligibleForcedPeaceTargets(state, playerId)) {
        actions.push({ type: 'attemptForcedPeace', playerId, targetFactionId: fp.factionId });
      }

      // Rule 28.4: Execute held prisoner monarch (no ambassador required)
      for (const c of Object.values(state.counters)) {
        if (
          c.type === 'monarch' &&
          c.location.kind === 'prison' &&
          c.location.captorPlayerId === playerId
        ) {
          actions.push({ type: 'executePrisoner', playerId, monarchId: c.id });
        }
      }

      if (state.turnState.diplomacyDone) {
        actions.push({ type: 'advanceStage', playerId });
        return actions;
      }

      actions.push({ type: 'skipDiplomacy', playerId });
      if (isAmbassadorAvailable(state, playerId)) {
        const hand = state.players[playerId]!.hand;
        for (const fid of catalog.factionOrder) {
          const f = state.factions[fid as FactionId]!;
          if (f.status === 'player' || f.status === 'confused') continue;
          if (
            f.forcedPeaceUntilRound !== undefined &&
            f.forcedPeaceUntilRound !== null &&
            state.round < f.forcedPeaceUntilRound
          ) {
            continue;
          }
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
        } else if (
          siege.besiegerPlayerId !== playerId &&
          !(state.turnState.sortiedCastleIds ?? []).includes(siege.castleId)
        ) {
          const castle = state.castles[siege.castleId];
          if (castle && !castle.plundered && castle.controlledByPlayerId === playerId) {
            const hasGarrison = Object.values(state.counters).some(
              (c) =>
                c.ownerPlayerId === playerId &&
                c.location.kind === 'hex' &&
                c.location.col === castle.col &&
                c.location.row === castle.row &&
                c.location.insideCastle &&
                (c.type === 'army' || c.type === 'fleet') &&
                !c.hasAttacked &&
                (c.cannotActUntilRound === null || state.round >= c.cannotActUntilRound) &&
                (c.factionId === 'mercenary' ||
                  (state.turnState.badOmensFactionId !== c.factionId &&
                    state.factions[c.factionId]?.status !== 'confused')),
            );
            if (hasGarrison) {
              actions.push({ type: 'declareSiegeSortie', playerId, castleId: siege.castleId });
            }
          }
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
      // A siege may be declared as soon as it qualifies, e.g. once retreated units count again.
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
      return actions;
    }
  }
}
