import type {
  Counter,
  CounterId,
  DomainResult,
  GameOverSummary,
  GameState,
  PlayerId,
  TurnStage,
} from '@/engine/types';
import { MAX_ROUNDS, TURN_STAGES, fail, ok } from '@/engine/types';
import { shuffle } from '@/engine/rng';

export function getActivePlayerId(state: GameState): PlayerId | null {
  if (state.phase === 'gameover') {
    return null;
  }
  const pending = state.pendingDecisions[0];
  if (pending) {
    return pending.playerId;
  }
  return state.roundOrder[state.turnOrderIndex] ?? null;
}

export function computeFinalRankings(state: GameState): GameOverSummary {
  const entries = state.playerIds.map((pid) => {
    const p = state.players[pid]!;
    return {
      playerId: pid,
      factionId: p.homeFactionId,
      victoryPoints: p.victoryPoints,
      eliminated: p.eliminated,
    };
  });

  // Sort strictly by Victory Points descending; ties share the same rank (never decided by iteration order).
  const sorted = [...entries].sort((a, b) => b.victoryPoints - a.victoryPoints);
  const rankings: GameOverSummary['rankings'][number][] = [];
  let currentRank = 1;
  for (let i = 0; i < sorted.length; i += 1) {
    const item = sorted[i]!;
    if (i > 0 && item.victoryPoints < sorted[i - 1]!.victoryPoints) {
      currentRank = i + 1;
    }
    rankings.push({
      rank: currentRank,
      ...item,
    });
  }

  const topScore = rankings[0]?.victoryPoints ?? 0;
  const winnerIds = rankings
    .filter((r) => r.victoryPoints === topScore)
    .map((r) => r.playerId);

  const allEliminated = state.playerIds.every((pid) => state.players[pid]!.eliminated);

  return {
    reason: allEliminated ? 'all_players_eliminated' : 'round_limit_reached',
    finalRound: state.round,
    rankings,
    winnerIds,
  };
}

function resetPlayerCountersForTurn(
  counters: Readonly<Record<CounterId, Counter>>,
  playerId: PlayerId,
): Record<CounterId, Counter> {
  const next: Record<CounterId, Counter> = { ...counters };
  for (const id of Object.keys(counters)) {
    const counter = counters[id]!;
    if (counter.ownerPlayerId === playerId) {
      next[id] = {
        ...counter,
        movementRemaining: counter.movementAllowance,
        hasMoved: false,
        hasAttacked: false,
        hasRetreated: false,
      };
    }
  }
  return next;
}

export function advanceStage(state: GameState, playerId: PlayerId): DomainResult<GameState> {
  if (state.phase !== 'playing') {
    return fail(`Cannot advance stage while game phase is "${state.phase}".`, '7.2');
  }
  if (state.pendingDecisions.length > 0) {
    return fail('Resolve the pending decision before advancing the turn stage.', '7.2');
  }
  const activePlayer = getActivePlayerId(state);
  if (activePlayer !== playerId) {
    return fail(`It is not player "${playerId}"'s turn.`, '7.2');
  }

  const currentIdx = TURN_STAGES.indexOf(state.stage);
  if (currentIdx === -1) {
    throw new Error(`Invalid stage: ${state.stage}`);
  }
  if (currentIdx === TURN_STAGES.length - 1) {
    return endPlayerTurn(state, playerId);
  }

  const nextStage: TurnStage = TURN_STAGES[currentIdx + 1]!;
  const logEntry = {
    id: state.nextLogId,
    round: state.round,
    playerId,
    stage: nextStage,
    message: `${state.players[playerId]!.name} advanced to ${nextStage}.`,
    ruleRef: '7.2',
  };

  return ok({
    ...state,
    revision: state.revision + 1,
    stage: nextStage,
    log: [...state.log, logEntry],
    nextLogId: state.nextLogId + 1,
  });
}

export function endPlayerTurn(state: GameState, playerId: PlayerId): DomainResult<GameState> {
  if (state.phase !== 'playing') {
    return fail(`Cannot end turn while game phase is "${state.phase}".`, '7.2');
  }
  if (state.pendingDecisions.length > 0) {
    return fail('Resolve the pending decision before ending the turn.', '7.2');
  }
  const activePlayer = getActivePlayerId(state);
  if (activePlayer !== playerId) {
    return fail(`It is not player "${playerId}"'s turn.`, '7.2');
  }
  if (state.stage !== 'combat') {
    return fail('Player turn can only end after reaching the combat stage (Step F).', '7.2.7');
  }

  // Advance to the next non-eliminated player in this round's order
  let nextTurnIndex = state.turnOrderIndex + 1;
  while (
    nextTurnIndex < state.roundOrder.length &&
    state.players[state.roundOrder[nextTurnIndex]!]!.eliminated
  ) {
    nextTurnIndex += 1;
  }

  if (nextTurnIndex < state.roundOrder.length) {
    const nextPlayerId = state.roundOrder[nextTurnIndex]!;
    const nextCounters = resetPlayerCountersForTurn(state.counters, nextPlayerId);
    const logEntry = {
      id: state.nextLogId,
      round: state.round,
      playerId: nextPlayerId,
      stage: 'rollEvents' as const,
      message: `${state.players[playerId]!.name} ended their turn. Now ${state.players[nextPlayerId]!.name}'s turn (Round ${state.round}).`,
      ruleRef: '7.2',
    };

    return ok({
      ...state,
      revision: state.revision + 1,
      turnOrderIndex: nextTurnIndex,
      stage: 'rollEvents',
      counters: nextCounters,
      log: [...state.log, logEntry],
      nextLogId: state.nextLogId + 1,
    });
  }

  // All eligible players completed this round (Rule 7.3)
  const eligiblePlayers = state.playerIds.filter((pid) => !state.players[pid]!.eliminated);
  if (state.round >= MAX_ROUNDS || eligiblePlayers.length === 0) {
    const summary = computeFinalRankings(state);
    const logEntry = {
      id: state.nextLogId,
      round: state.round,
      playerId: null,
      stage: 'gameover' as const,
      message: `Game over after Round ${state.round}. Winner(s): ${summary.winnerIds.map((id) => state.players[id]!.name).join(', ')}.`,
      ruleRef: '1.7',
    };

    return ok({
      ...state,
      revision: state.revision + 1,
      phase: 'gameover',
      gameOver: summary,
      log: [...state.log, logEntry],
      nextLogId: state.nextLogId + 1,
    });
  }

  // Start next round with fresh randomizer chit draw (Rule 7.1, 7.3)
  const nextRound = state.round + 1;
  const orderDraw = shuffle(state.rng, eligiblePlayers);
  const firstPlayerId = orderDraw.value[0]!;
  const nextCounters = resetPlayerCountersForTurn(state.counters, firstPlayerId);
  const orderLabel = orderDraw.value.map((pid) => state.players[pid]!.name).join(' → ');

  const logEntry = {
    id: state.nextLogId,
    round: nextRound,
    playerId: firstPlayerId,
    stage: 'rollEvents' as const,
    message: `Round ${nextRound} begins. Turn order: ${orderLabel}.`,
    ruleRef: '7.1',
  };

  return ok({
    ...state,
    revision: state.revision + 1,
    rng: orderDraw.rng,
    round: nextRound,
    roundOrder: orderDraw.value,
    turnOrderIndex: 0,
    stage: 'rollEvents',
    counters: nextCounters,
    log: [...state.log, logEntry],
    nextLogId: state.nextLogId + 1,
  });
}
