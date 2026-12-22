import type {
  FactionId,
  GameAction,
  GameState,
  HexCoord,
  PlayerView,
  ReferenceCatalog,
} from '@/engine/types';
import { hexDistance } from '@/engine/map/hex-grid';
import { evaluateDiplomacyModifiers } from '@/engine/rules/personalities';

type Ploy = Extract<GameAction, { type: 'attemptDiplomacy' }>;

/** What a kingdom brings to whoever commands it: its forces, discounted by distance from the fight. */
function allyWorth(catalog: ReferenceCatalog, factionId: FactionId, fronts: readonly HexCoord[]): number {
  const units = (catalog.unitDefinitionsByFaction.get(factionId) ?? [])
    .filter((u) => u.type === 'army' || u.type === 'fleet')
    .reduce((sum, u) => sum + u.count, 0);
  const capital = catalog.factions.get(factionId)!.capitalCoord;
  const distance = Math.min(30, ...fronts.map((f) => hexDistance(capital, f)));
  return units / (1 + distance / 12);
}

/**
 * Picks the embassy with the best expected return: chance of success times the worth of the kingdom,
 * less the cost of spending a card. Also weighs the once-a-game assassination of an enemy's ally.
 * Reads only public information, so an unrevealed personality counts for nothing.
 */
export function chooseBestEmbassy(
  view: PlayerView,
  proj: GameState,
  catalog: ReferenceCatalog,
  legalActions: readonly GameAction[],
  fronts: readonly HexCoord[],
): GameAction | null {
  const me = view.viewerPlayerId;
  let best: { action: GameAction; utility: number } | null = null;
  const consider = (action: GameAction, utility: number) => {
    if (utility > 0 && (!best || utility > best.utility)) best = { action, utility };
  };

  const ploys = legalActions.filter((a): a is Ploy => a.type === 'attemptDiplomacy');
  for (const ploy of ploys) {
    if (!ploy.targetFactionId || (ploy.fn !== 'activate' && ploy.fn !== 'deactivate')) continue;
    const faction = proj.factions[ploy.targetFactionId]!;
    const card = ploy.cardId ? (catalog.diplomacyById.get(ploy.cardId) ?? null) : null;
    const mod = evaluateDiplomacyModifiers(proj, me, faction, ploy.fn, card);
    if (mod.blockedReason) continue;
    const threshold = ploy.fn === 'activate' ? 6 : 7;
    const chance = Math.max(0, Math.min(6, 7 - (threshold - mod.totalModifier))) / 6;
    const swing = ploy.fn === 'deactivate' ? 1.3 : 1;
    const worth = allyWorth(catalog, ploy.targetFactionId, fronts) * swing;
    consider(ploy, chance * worth - (card ? 0.25 + card.bonus * 0.15 : 0));
  }

  if (!view.players[me]!.usedAssassination) {
    for (const ploy of ploys) {
      if (ploy.fn !== 'deactivate' || ploy.cardId || !ploy.targetFactionId) continue;
      const worth = allyWorth(catalog, ploy.targetFactionId, fronts);
      // Saved for a strong ally: it can only be tried once.
      if (worth < 3) continue;
      consider({ ...ploy, fn: 'assassinate' }, (15 / 36) * worth * 1.3 - 1);
    }
  }

  return (best as { action: GameAction } | null)?.action ?? null;
}

/** Sends a new mercenary to whichever friendly site is closest to the fighting. */
export function chooseReinforcement(
  legalActions: readonly GameAction[],
  fronts: readonly HexCoord[],
): GameAction | null {
  let best: { action: GameAction; distance: number } | null = null;
  for (const action of legalActions) {
    if (action.type !== 'resolveEventReplacement' || action.choice.kind !== 'mercenary') continue;
    const at = { col: action.choice.col, row: action.choice.row };
    const distance = Math.min(...fronts.map((f) => hexDistance(at, f)));
    if (!best || distance < best.distance) best = { action, distance };
  }
  return best?.action ?? null;
}
