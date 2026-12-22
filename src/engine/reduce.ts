import type { DomainResult, GameAction, GameState, PlayerId, ReferenceCatalog } from '@/engine/types';
import { ok } from '@/engine/types';
import { autoPlaceZornUnits, placeZornUnit } from './rules/deployment';
import { rollRandomEvent, resolveEventLoss, resolveEventReplacement } from './rules/events';
import {
  attemptDiplomacy,
  attemptForcedPeace,
  drawDiplomacyCard,
  executePrisoner,
  resolvePrisonerCaptureChoice,
  skipDiplomacy,
} from './rules/diplomacy';
import { declareSiege, declareSiegeSortie, reconcileActiveSieges, resolveSiege } from './rules/siege';
import { debarkCounter, embarkCounter, moveCounters, toggleCastlePosition } from './rules/movement';
import {
  closeAttackDeclarations,
  declareAttack,
  resolveAdvanceChoice,
  resolveBattle,
  resolveCasualtyChoice,
  resolveRetreatChoice,
} from './rules/combat';
import { reconcilePlunderedCastles } from './rules/succession';
import {
  advanceStage,
  endGameIfOnePlayerRemains,
  endPlayerTurn,
  resolvePlayerReentryVote,
} from './rules/turns';

function applyActionCore(
  state: GameState,
  action: GameAction,
  catalog: ReferenceCatalog,
): DomainResult<GameState> {
  switch (action.type) {
    case 'placeZornUnit':
      return placeZornUnit(state, catalog, action.playerId, {
        col: action.col,
        row: action.row,
      });
    case 'autoPlaceZornUnits':
      return autoPlaceZornUnits(state, catalog, action.playerId);
    case 'rollRandomEvent':
      return rollRandomEvent(state, catalog, action.playerId);
    case 'resolveEventLoss':
      return resolveEventLoss(state, action.playerId, action.counterId);
    case 'resolveEventReplacement':
      return resolveEventReplacement(state, action.playerId, action.choice);
    case 'drawDiplomacyCard':
      return drawDiplomacyCard(state, action.playerId, catalog);
    case 'attemptDiplomacy':
      return attemptDiplomacy(
        state,
        catalog,
        action.playerId,
        action.fn,
        action.targetFactionId,
        action.targetPlayerId,
        action.cardId,
      );
    case 'skipDiplomacy':
      return skipDiplomacy(state, action.playerId);
    case 'attemptForcedPeace':
      return attemptForcedPeace(state, catalog, action.playerId, action.targetFactionId);
    case 'executePrisoner':
      return executePrisoner(state, catalog, action.playerId, action.monarchId);
    case 'resolvePrisonerCaptureChoice':
      return resolvePrisonerCaptureChoice(state, catalog, action.playerId, action.execute);
    case 'resolvePlayerReentryVote':
      return resolvePlayerReentryVote(state, catalog, action.playerId, action.approve);
    case 'declareSiege':
      return declareSiege(state, catalog, action.playerId, action.castleId);
    case 'resolveSiege':
      return resolveSiege(state, catalog, action.playerId, action.castleId);
    case 'declareSiegeSortie':
      return declareSiegeSortie(state, catalog, action.playerId, action.castleId);
    case 'moveCounters':
      return moveCounters(
        state,
        catalog,
        action.playerId,
        action.counterIds,
        action.to,
        action.enterCastle,
      );
    case 'toggleCastlePosition':
      return toggleCastlePosition(
        state,
        catalog,
        action.playerId,
        action.counterIds,
        action.insideCastle,
      );
    case 'embarkCounter':
      return embarkCounter(state, action.playerId, action.counterId, action.fleetId);
    case 'debarkCounter':
      return debarkCounter(state, catalog, action.playerId, action.counterId, action.to);
    case 'declareAttack':
      return declareAttack(
        state,
        catalog,
        action.playerId,
        action.attackerCounterIds,
        action.targetHex,
        action.additionalTargetHexes,
      );
    case 'closeAttackDeclarations':
      return closeAttackDeclarations(state, catalog, action.playerId);
    case 'resolveBattle':
      return resolveBattle(state, catalog, action.playerId, action.attackId);
    case 'resolveRetreatChoice':
      return resolveRetreatChoice(
        state,
        catalog,
        action.playerId,
        action.attemptRetreat,
        action.destination,
      );
    case 'resolveCasualtyChoice':
      return resolveCasualtyChoice(state, catalog, action.playerId, action.counterIds);
    case 'resolveAdvanceChoice':
      return resolveAdvanceChoice(
        state,
        catalog,
        action.playerId,
        action.counterIds,
        action.enterReliefCastle,
        action.reliefInsideCastle,
      );
    case 'advanceStage':
      return advanceStage(state, catalog, action.playerId);
    case 'endPlayerTurn':
      return endPlayerTurn(state, catalog, action.playerId);
  }
}

/** Remembers who has struck at whom, so that a friendly CPU knows when to fight back. */
function recordAggression(state: GameState, action: GameAction): GameState {
  let victims: readonly PlayerId[] = [];
  if (action.type === 'declareSiege') {
    const owner = state.castles[action.castleId]?.controlledByPlayerId;
    victims = owner ? [owner] : [];
  } else if (action.type === 'declareAttack') {
    victims = state.turnState.declaredAttacks
      .filter((a) => a.attackerCounterIds.some((id) => action.attackerCounterIds.includes(id)))
      .map((a) => a.defenderPlayerId);
  }
  let players = state.players;
  for (const pid of victims) {
    const victim = players[pid];
    if (!victim || victim.attackedBy?.includes(action.playerId)) continue;
    players = {
      ...players,
      [pid]: { ...victim, attackedBy: [...(victim.attackedBy ?? []), action.playerId] },
    };
  }
  return players === state.players ? state : { ...state, players };
}

export function applyAction(
  state: GameState,
  action: GameAction,
  catalog: ReferenceCatalog,
): DomainResult<GameState> {
  const result = applyActionCore(state, action, catalog);
  if (!result.ok) {
    return result;
  }
  let next = reconcilePlunderedCastles(recordAggression(result.value, action));
  if (Object.keys(next.activeSieges).length > 0) {
    next = reconcileActiveSieges(next, catalog);
  }
  return ok(endGameIfOnePlayerRemains(next));
}
