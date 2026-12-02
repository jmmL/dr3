import type { GameAction, GameState, PlayerId, ReferenceCatalog } from '@/engine/types';
import { getActivePlayerId } from './rules/turns';
import { computeRemainingZornHexes, listLegalZornPlacementHexes } from './rules/deployment';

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
    if (pending.kind === 'zorn_deployment') {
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
  }

  if (state.phase !== 'playing') {
    return [];
  }

  if (state.stage === 'combat') {
    return [{ type: 'endPlayerTurn', playerId }];
  }

  return [{ type: 'advanceStage', playerId }];
}
