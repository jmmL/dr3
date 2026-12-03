import type { FactionId, GameState, PlayerId, PlayerView } from '@/engine/types';
import { getActivePlayerId } from './rules/turns';

/**
 * Produces an information-safe PlayerView for a given player (human or CPU).
 * - Other players' diplomacy card hands are masked (`hand: null`, only `handCount` exposed).
 * - Unrevealed non-player monarch personality cards are masked (`personalityCardId: null`).
 * - Remaining diplomacy deck order, unused personalities, and PRNG internal state are omitted.
 */
export function getPlayerView(state: GameState, viewerPlayerId: PlayerId): PlayerView {
  const players: Record<PlayerId, PlayerView['players'][PlayerId]> = {};

  for (const pid of state.playerIds) {
    const p = state.players[pid]!;
    const { hand, ...rest } = p;
    players[pid] = {
      ...rest,
      handCount: hand.length,
      hand: pid === viewerPlayerId ? hand : null,
    };
  }

  const factions = {} as Record<FactionId, PlayerView['factions'][FactionId]>;
  for (const fid of Object.keys(state.factions) as FactionId[]) {
    const f = state.factions[fid]!;
    factions[fid] = {
      ...f,
      personalityCardId: f.personalityRevealed ? f.personalityCardId : null,
    };
  }

  const pending = state.pendingDecisions[0] ?? null;

  return {
    viewerPlayerId,
    revision: state.revision,
    ...(state.options ? { options: state.options } : {}),
    phase: state.phase,
    round: state.round,
    roundOrder: state.roundOrder,
    activePlayerId: getActivePlayerId(state),
    stage: state.stage,
    turnState: state.turnState,
    players,
    playerIds: state.playerIds,
    factions,
    counters: state.counters,
    castles: state.castles,
    activeSieges: state.activeSieges,
    diplomacyDeckCount: state.diplomacyDeck.length,
    diplomacyDiscard: state.diplomacyDiscard,
    pendingDecision: pending,
    log: state.log,
    gameOver: state.gameOver,
  };
}
