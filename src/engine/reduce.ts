import type { DomainResult, GameAction, GameState, ReferenceCatalog } from '@/engine/types';
import { autoPlaceZornUnits, placeZornUnit } from './rules/deployment';
import { advanceStage, endPlayerTurn } from './rules/turns';

export function applyAction(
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
    case 'advanceStage':
      return advanceStage(state, action.playerId);
    case 'endPlayerTurn':
      return endPlayerTurn(state, action.playerId);
  }
}
