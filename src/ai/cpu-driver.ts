import type { GameAction, GameState, PlayerId, PlayerView, ReferenceCatalog } from '@/engine/types';
import { getLegalActions } from '@/engine/legal';
import { getPlayerView } from '@/engine/view';

/**
 * Information-safe CPU decision selector.
 * Reads ONLY PlayerView and the legal actions for cpuPlayerId — never inspects
 * opponent hands, concealed personalities, deck order, or game RNG state.
 */
export function chooseCpuAction(
  view: PlayerView,
  legalActions: readonly GameAction[],
): GameAction | null {
  if (view.phase === 'gameover' || view.activePlayerId !== view.viewerPlayerId) {
    return null;
  }
  if (legalActions.length === 0) {
    return null;
  }

  // During Zorn setup, prefer deterministic batch placement when available
  const autoZorn = legalActions.find((a) => a.type === 'autoPlaceZornUnits');
  if (autoZorn) {
    return autoZorn;
  }

  return legalActions[0] ?? null;
}

/**
 * Convenience helper to query the CPU's next legal action from an engine state
 * while strictly enforcing the PlayerView observation boundary.
 */
export function pickCpuActionFromState(
  state: GameState,
  cpuPlayerId: PlayerId,
  catalog: ReferenceCatalog,
): GameAction | null {
  const view = getPlayerView(state, cpuPlayerId);
  const legal = getLegalActions(state, cpuPlayerId, catalog);
  return chooseCpuAction(view, legal);
}
