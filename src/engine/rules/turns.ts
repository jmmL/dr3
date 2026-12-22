import type {
  Counter,
  CounterId,
  DomainResult,
  FactionId,
  GameOverSummary,
  GameState,
  HexCoord,
  PendingDecision,
  PlayerId,
  ReferenceCatalog,
  TurnStage,
  VpAwardRecord,
} from '@/engine/types';
import { MAX_ROUNDS, TURN_STAGES, createFreshTurnStepState, fail, ok } from '@/engine/types';
import { nextInt, shuffle } from '@/engine/rng';
import { getHex } from '@/engine/map/hex-grid';
import { canEndMovementAtHex } from '@/engine/map/pathfinding';
import {
  ISLE_OF_FRIGHT_COORD,
  isIntactNonFriendlyCastle,
  isLandPassableHex,
} from '@/engine/map/terrain';
import {
  activateFactionForPlayer,
  deployIncompetentReserveRegulars,
  evaluateExpiredDeactivationGracePeriods,
  placeReturningAmbassador,
  releasePrisonerMonarch,
} from './diplomacy';
import { crownNewMonarch, returnCastlesToNeutral } from './succession';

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

  const survivors = rankings.filter((r) => !r.eliminated);
  if (survivors.length === 1) {
    // Rulebook p. 17: eliminating all opponents wins outright, whatever the Victory Points.
    const winner = survivors[0]!;
    const others = rankings.filter((r) => r !== winner);
    return {
      reason: 'opponents_eliminated',
      finalRound: state.round,
      rankings: [
        { ...winner, rank: 1 },
        ...others.map((r) => ({
          ...r,
          rank: 2 + others.filter((o) => o.victoryPoints > r.victoryPoints).length,
        })),
      ],
      winnerIds: [winner.playerId],
    };
  }

  const topScore = rankings[0]?.victoryPoints ?? 0;
  const winnerIds = rankings
    .filter((r) => r.victoryPoints === topScore)
    .map((r) => r.playerId);

  return {
    reason: survivors.length === 0 ? 'all_players_eliminated' : 'round_limit_reached',
    finalRound: state.round,
    rankings,
    winnerIds,
  };
}

/**
 * Rulebook p. 4 & 17: the game ends as soon as one player has eliminated every other player.
 * With optional re-entry (Rule 28.2.7), it first waits for the vote on the turn after elimination.
 */
export function endGameIfOnePlayerRemains(state: GameState): GameState {
  if (state.phase !== 'playing') return state;
  const survivors = state.playerIds.filter((pid) => !state.players[pid]!.eliminated);
  if (survivors.length !== 1) return state;
  if (state.options?.allowPlayerReentry) {
    const voteDue = state.playerIds.some((pid) => state.players[pid]!.eliminatedRound === state.round);
    const votePending = state.pendingDecisions.some((d) => d.kind === 'player_reentry_vote');
    if (voteDue || votePending) return state;
  }

  const winner = state.players[survivors[0]!]!;
  return {
    ...state,
    phase: 'gameover',
    pendingDecisions: [],
    gameOver: computeFinalRankings(state),
    log: [
      ...state.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId: null,
        stage: 'gameover',
        message: `${winner.name} has eliminated every opponent and wins the game in Round ${state.round}!`,
        ruleRef: '29.1',
      },
    ],
    nextLogId: state.nextLogId + 1,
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
        usedLeaderBonus: false,
        leaderAssistMonarchId: null,
        transportedThisTurn: false,
        madeSiegeAttackThisTurn: false,
        sortiedThisTurn: false,
      };
    }
  }
  return next;
}

/**
 * Evacuates a passenger stranded aboard a switched, withdrawn, or missing fleet
 * onto a legal landing hex, Isle of Fright (for monarchs), or reserve.
 */
export function evacuateOrphanedPassenger(
  state: GameState,
  catalog: ReferenceCatalog,
  counters: Readonly<Record<CounterId, Counter>>,
  passenger: Counter,
  primaryHex: HexCoord | null,
): Counter {
  const probeState: GameState = { ...state, counters };
  const candidates: HexCoord[] = [];
  if (primaryHex) candidates.push(primaryHex);
  if (
    passenger.startingHex &&
    (!primaryHex ||
      passenger.startingHex.col !== primaryHex.col ||
      passenger.startingHex.row !== primaryHex.row)
  ) {
    candidates.push(passenger.startingHex);
  }

  if (passenger.ownerPlayerId !== null) {
    for (const coord of candidates) {
      const hex = getHex(catalog.map, coord.col, coord.row);
      if (
        !hex ||
        !isLandPassableHex(hex) ||
        isIntactNonFriendlyCastle(hex, state, passenger.ownerPlayerId)
      ) {
        continue;
      }
      if (!canEndMovementAtHex(probeState, passenger.ownerPlayerId, [passenger], coord.col, coord.row).ok) {
        continue;
      }
      const castleHere = hex.cityId ? state.castles[hex.cityId] : undefined;
      const insideCastle = Boolean(
        castleHere &&
          !castleHere.plundered &&
          castleHere.controlledByPlayerId === passenger.ownerPlayerId &&
          !state.activeSieges[castleHere.id],
      );
      return {
        ...passenger,
        location: { kind: 'hex', col: coord.col, row: coord.row, insideCastle },
      };
    }
  }

  if (passenger.type === 'monarch') {
    return {
      ...passenger,
      location: { kind: 'castaway', col: ISLE_OF_FRIGHT_COORD.col, row: ISLE_OF_FRIGHT_COORD.row },
    };
  }

  return {
    ...passenger,
    ownerPlayerId: null,
    location: { kind: 'reserve' },
    cannotActUntilRound: null,
  };
}

/**
 * Rule 12.3.2.5.2 & 28.1.3.3: Remove units of deactivated/confused kingdoms back to reserve
 * at the end of the current player turn (eliminated units stay eliminated; mercenaries stay with owner).
 */
function withdrawDeactivatedFactions(state: GameState, catalog: ReferenceCatalog): GameState {
  const withdrawing = new Set<FactionId>(state.turnState.deactivatedFactionIds);
  const nextCounters: Record<CounterId, Counter> = { ...state.counters };
  const withdrawnFleetCoord = new Map<CounterId, HexCoord>();
  let changed = false;

  if (withdrawing.size > 0) {
    for (const c of Object.values(state.counters)) {
      if (c.factionId === 'mercenary' || !withdrawing.has(c.factionId)) continue;
      if (
        c.location.kind === 'hex' ||
        c.location.kind === 'aboardFleet' ||
        c.location.kind === 'castaway'
      ) {
        if (c.type === 'fleet' && c.location.kind === 'hex') {
          withdrawnFleetCoord.set(c.id, { col: c.location.col, row: c.location.row });
        }
        nextCounters[c.id] = {
          ...c,
          ownerPlayerId: null,
          location: { kind: 'reserve' },
          cannotActUntilRound: null,
          sortiedThisTurn: false,
        };
        changed = true;
      }
    }
  }

  for (const c of Object.values(nextCounters)) {
    if (c.location.kind !== 'aboardFleet') continue;
    const parentFleet = nextCounters[c.location.fleetId];
    if (
      !parentFleet ||
      parentFleet.location.kind !== 'hex' ||
      parentFleet.ownerPlayerId !== c.ownerPlayerId
    ) {
      nextCounters[c.id] = evacuateOrphanedPassenger(
        state,
        catalog,
        nextCounters,
        c,
        withdrawnFleetCoord.get(c.location.fleetId) ?? null,
      );
      changed = true;
    }
  }

  let nextState: GameState = changed ? { ...state, counters: nextCounters } : state;

  const leaving = new Set(
    [...withdrawing].filter((id) => {
      const status = state.factions[id]?.status;
      return status !== 'allied' && status !== 'player';
    }),
  );
  nextState = returnCastlesToNeutral(nextState, leaving);

  // Rule 28.3.5.2: Release prisoners whose prison castle is lost, plundered, or captor eliminated
  for (const c of Object.values(nextState.counters)) {
    if (c.location.kind !== 'prison') continue;
    const castle = nextState.castles[c.location.castleId];
    const captorEliminated = nextState.players[c.location.captorPlayerId]?.eliminated ?? true;
    if (
      !castle ||
      castle.plundered ||
      castle.controlledByPlayerId !== c.location.captorPlayerId ||
      withdrawing.has(castle.originalFactionId) ||
      captorEliminated
    ) {
      const rel = releasePrisonerMonarch(nextState, catalog, c.id, 'captor lost prison castle');
      nextState = rel.state;
    }
  }

  return nextState;
}

/**
 * Rule 30.1.4: Troll regeneration — at start of a Troll-controlling player's turn,
 * automatically restore 1 eliminated Troll regular to its unblocked starting hex.
 */
function applyTrollRegeneration(state: GameState, nextPlayerId: PlayerId): GameState {
  const trollsFaction = state.factions.trolls;
  if (!trollsFaction || trollsFaction.controllerPlayerId !== nextPlayerId) {
    return state;
  }
  const eliminated = Object.values(state.counters).find(
    (c) =>
      c.factionId === 'trolls' &&
      c.type === 'army' &&
      c.location.kind === 'eliminated' &&
      c.startingHex !== null &&
      !Object.values(state.counters).some(
        (other) =>
          other.location.kind === 'hex' &&
          other.location.col === c.startingHex!.col &&
          other.location.row === c.startingHex!.row &&
          ((other.ownerPlayerId !== null &&
            other.ownerPlayerId !== nextPlayerId &&
            (other.type === 'army' || other.type === 'fleet')) ||
            (other.ownerPlayerId === nextPlayerId &&
              !other.isMercenary &&
              other.factionId !== 'mercenary' &&
              other.factionId !== 'trolls' &&
              other.type !== 'ambassador')),
      ),
  );
  if (!eliminated || !eliminated.startingHex) return state;

  return {
    ...state,
    counters: {
      ...state.counters,
      [eliminated.id]: {
        ...eliminated,
        ownerPlayerId: nextPlayerId,
        location: {
          kind: 'hex',
          col: eliminated.startingHex.col,
          row: eliminated.startingHex.row,
          insideCastle: false,
        },
        movementRemaining: eliminated.movementAllowance,
        hasMoved: false,
        hasAttacked: false,
      },
    },
    log: [
      ...state.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId: nextPlayerId,
        stage: 'rollEvents',
        message: `Troll Regeneration: ${eliminated.name} returned at (${eliminated.startingHex.col}, ${eliminated.startingHex.row}).`,
        ruleRef: '30.1.4',
      },
    ],
    nextLogId: state.nextLogId + 1,
  };
}

/**
 * Rule 28.1.4 & 17.13.9.4: At round start, recover kingdoms whose confusion or Forced Peace duration
 * has elapsed, dealing a fresh face-down personality card if available.
 */
function recoverConfusedKingdoms(
  state: GameState,
  catalog: ReferenceCatalog,
  nextRound: number,
): GameState {
  let next = state;
  for (const f of Object.values(state.factions)) {
    if (f.status === 'confused' && f.confusionUntilRound !== null && nextRound >= f.confusionUntilRound) {
      next = crownNewMonarch(next, catalog, f.id);
    } else if (f.forcedPeaceUntilRound && nextRound >= f.forcedPeaceUntilRound) {
      // Rule 17.13.9.4: the same monarch, with the same personality, returns to the neutral pool.
      next = {
        ...next,
        factions: { ...next.factions, [f.id]: { ...next.factions[f.id]!, forcedPeaceUntilRound: null } },
      };
    }
  }
  return next;
}

function reconcileAmbassadorAtTurnStart(
  state: GameState,
  catalog: ReferenceCatalog,
  nextPlayerId: PlayerId,
): GameState {
  const player = state.players[nextPlayerId];
  if (!player || player.eliminated) return state;
  const home = state.factions[player.homeFactionId];
  if (!home) return state;

  let next = state;
  const amb = Object.values(next.counters).find(
    (c) => c.type === 'ambassador' && c.factionId === player.homeFactionId,
  );
  const recoveryReady =
    home.ambassadorRecoveryRound !== null && next.round >= home.ambassadorRecoveryRound;

  if (recoveryReady) {
    next = {
      ...next,
      factions: {
        ...next.factions,
        [player.homeFactionId]: {
          ...home,
          ambassadorRecoveryRound: null,
        },
      },
    };
  }

  if (!amb) return next;

  const isScheduledReady =
    amb.location.kind === 'scheduledReturn' && next.round >= amb.location.returnRound;
  const isHeldOffMap = amb.location.kind === 'reserve' && amb.ownerPlayerId === nextPlayerId;

  if (isScheduledReady || recoveryReady || isHeldOffMap) {
    const ret = placeReturningAmbassador(next, catalog, nextPlayerId);
    next = ret.state;
    const placedAmb = next.counters[amb.id];
    if (isScheduledReady || (isHeldOffMap && placedAmb?.location.kind === 'hex')) {
      next = {
        ...next,
        log: [
          ...next.log,
          {
            id: next.nextLogId,
            round: next.round,
            playerId: nextPlayerId,
            stage: 'rollEvents',
            message: `${player.name}'s ambassador returned to active service${ret.note ? ` (${ret.note})` : ''}.`,
            ruleRef: '12.1.5',
          },
        ],
        nextLogId: next.nextLogId + 1,
      };
    }
  }

  return next;
}

function applyTurnStartHooks(
  state: GameState,
  catalog: ReferenceCatalog,
  nextPlayerId: PlayerId,
): GameState {
  let next = applyTrollRegeneration(state, nextPlayerId);
  next = deployIncompetentReserveRegulars(next, catalog, nextPlayerId);
  next = reconcileAmbassadorAtTurnStart(next, catalog, nextPlayerId);
  return next;
}

export function advanceStage(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
): DomainResult<GameState> {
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

  // Enforce mandatory Steps A, B, and C before moving forward
  if (state.stage === 'rollEvents' && !state.turnState.eventRolled) {
    return fail('Roll for Random Events (Step A) before advancing to Step B.', '7.2.2');
  }
  if (state.stage === 'drawCard' && !state.turnState.cardDrawn) {
    return fail('Draw a Diplomacy Card (Step B) before advancing to Step C.', '7.2.3');
  }
  if (state.stage === 'diplomacy' && !state.turnState.diplomacyDone) {
    return fail('Conduct a diplomatic action or skip diplomacy (Step C) before advancing.', '7.2.4');
  }

  const currentIdx = TURN_STAGES.indexOf(state.stage);
  if (currentIdx === -1) {
    throw new Error(`Invalid stage: ${state.stage}`);
  }
  if (currentIdx === TURN_STAGES.length - 1) {
    return endPlayerTurn(state, catalog, playerId);
  }

  let baseState = state;
  if (state.stage === 'movement') {
    baseState = evaluateExpiredDeactivationGracePeriods(baseState, catalog, playerId);
    // Retreated units count in sieges again once their owner's movement step is over (p. 9).
    baseState = {
      ...baseState,
      counters: Object.fromEntries(
        Object.entries(baseState.counters).map(([id, c]) => [
          id,
          c.ownerPlayerId === playerId && c.heldFromSiege ? { ...c, heldFromSiege: false } : c,
        ]),
      ),
    };
  }

  const nextStage: TurnStage = TURN_STAGES[currentIdx + 1]!;
  const logEntry = {
    id: baseState.nextLogId,
    round: baseState.round,
    playerId,
    stage: nextStage,
    message: `${baseState.players[playerId]!.name} advanced to ${nextStage}.`,
    ruleRef: '7.2',
  };

  return ok({
    ...baseState,
    revision: baseState.revision + 1,
    stage: nextStage,
    log: [...baseState.log, logEntry],
    nextLogId: baseState.nextLogId + 1,
  });
}

export function endPlayerTurn(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
): DomainResult<GameState> {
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

  const unresolvedAttacks = state.turnState.declaredAttacks.filter((a) => !a.resolved);
  if (unresolvedAttacks.length > 0) {
    return fail(
      `Resolve all ${unresolvedAttacks.length} declared attack(s) before ending your turn.`,
      '25.5',
    );
  }

  // Withdraw any kingdoms deactivated during this turn
  const cleaned = withdrawDeactivatedFactions(state, catalog);

  // Advance to the next non-eliminated player in this round's order
  let nextTurnIndex = cleaned.turnOrderIndex + 1;
  while (
    nextTurnIndex < cleaned.roundOrder.length &&
    cleaned.players[cleaned.roundOrder[nextTurnIndex]!]!.eliminated
  ) {
    nextTurnIndex += 1;
  }

  if (nextTurnIndex < cleaned.roundOrder.length) {
    const nextPlayerId = cleaned.roundOrder[nextTurnIndex]!;
    const nextCounters = resetPlayerCountersForTurn(cleaned.counters, nextPlayerId);
    const logEntry = {
      id: cleaned.nextLogId,
      round: cleaned.round,
      playerId: nextPlayerId,
      stage: 'rollEvents' as const,
      message: `${cleaned.players[playerId]!.name} ended their turn. Now ${cleaned.players[nextPlayerId]!.name}'s turn (Round ${cleaned.round}).`,
      ruleRef: '7.2',
    };

    const nextState: GameState = {
      ...cleaned,
      revision: cleaned.revision + 1,
      turnOrderIndex: nextTurnIndex,
      stage: 'rollEvents',
      turnState: createFreshTurnStepState(),
      counters: nextCounters,
      log: [...cleaned.log, logEntry],
      nextLogId: cleaned.nextLogId + 1,
    };

    return ok(applyTurnStartHooks(nextState, catalog, nextPlayerId));
  }

  // All eligible players completed this round (Rule 7.3)
  const eligiblePlayers = cleaned.playerIds.filter((pid) => !cleaned.players[pid]!.eliminated);
  if (cleaned.round >= MAX_ROUNDS || eligiblePlayers.length === 0) {
    const summary = computeFinalRankings(cleaned);
    const logEntry = {
      id: cleaned.nextLogId,
      round: cleaned.round,
      playerId: null,
      stage: 'gameover' as const,
      message: `Game over after Round ${cleaned.round}. Winner(s): ${summary.winnerIds.map((id) => cleaned.players[id]!.name).join(', ')}.`,
      ruleRef: '1.7',
    };

    return ok({
      ...cleaned,
      revision: cleaned.revision + 1,
      phase: 'gameover',
      turnState: createFreshTurnStepState(),
      gameOver: summary,
      log: [...cleaned.log, logEntry],
      nextLogId: cleaned.nextLogId + 1,
    });
  }

  // Start next round with fresh randomizer chit draw (Rule 7.1, 7.3)
  const nextRound = cleaned.round + 1;
  const recovered = recoverConfusedKingdoms(cleaned, catalog, nextRound);
  const orderDraw = shuffle(recovered.rng, eligiblePlayers);
  const firstPlayerId = orderDraw.value[0]!;
  const nextCounters = resetPlayerCountersForTurn(recovered.counters, firstPlayerId);
  const orderLabel = orderDraw.value.map((pid) => recovered.players[pid]!.name).join(' → ');

  // Rule 28.2.7: Optional unanimous player re-entry vote for players eliminated in previous round
  const reentryDecisions: PendingDecision[] = [];
  if (recovered.options?.allowPlayerReentry && listAvailableReentryFactions(recovered, nextRound).length > 0) {
    for (const elimPid of recovered.playerIds) {
      const elimPlayer = recovered.players[elimPid]!;
      if (elimPlayer.eliminated && elimPlayer.eliminatedRound === cleaned.round) {
        reentryDecisions.push({
          id: `reentry:${nextRound}:${elimPid}`,
          kind: 'player_reentry_vote',
          playerId: eligiblePlayers[0]!,
          eliminatedPlayerId: elimPid,
          remainingVoterIds: eligiblePlayers.slice(1),
          ruleRef: '28.2.7',
        });
      }
    }
  }

  const logEntry = {
    id: recovered.nextLogId,
    round: nextRound,
    playerId: firstPlayerId,
    stage: 'rollEvents' as const,
    message: `Round ${nextRound} begins. Turn order: ${orderLabel}.`,
    ruleRef: '7.1',
  };

  const nextRoundState: GameState = {
    ...recovered,
    revision: recovered.revision + 1,
    rng: orderDraw.rng,
    round: nextRound,
    roundOrder: orderDraw.value,
    turnOrderIndex: 0,
    stage: 'rollEvents',
    turnState: createFreshTurnStepState(),
    counters: nextCounters,
    pendingDecisions: [...recovered.pendingDecisions, ...reentryDecisions],
    log: [...recovered.log, logEntry],
    nextLogId: recovered.nextLogId + 1,
  };

  return ok(applyTurnStartHooks(nextRoundState, catalog, firstPlayerId));
}

export function listAvailableReentryFactions(
  state: Pick<GameState, 'factions' | 'round'>,
  atRound = state.round,
): FactionId[] {
  return Object.values(state.factions)
    .filter(
      (f) =>
        f.status === 'neutral' &&
        !f.confusionUntilRound &&
        (!f.forcedPeaceUntilRound || atRound >= f.forcedPeaceUntilRound),
    )
    .map((f) => f.id)
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Optional Rule 28.2.7: Resolve one voter's ballot for an eliminated player's re-entry.
 */
export function resolvePlayerReentryVote(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  approve: boolean,
): DomainResult<GameState> {
  if (state.phase !== 'playing') {
    return fail('Player re-entry votes only occur during active play.', '28.2.7');
  }
  const decision = state.pendingDecisions[0];
  if (!decision || decision.kind !== 'player_reentry_vote' || decision.playerId !== playerId) {
    return fail('No player re-entry vote is pending for you.', '28.2.7');
  }

  const voter = state.players[playerId]!;
  const elimPlayer = state.players[decision.eliminatedPlayerId]!;
  const restPending = state.pendingDecisions.slice(1);

  if (!approve) {
    return ok({
      ...state,
      revision: state.revision + 1,
      pendingDecisions: restPending,
      log: [
        ...state.log,
        {
          id: state.nextLogId,
          round: state.round,
          playerId,
          stage: state.stage,
          message: `${voter.name} vetoed ${elimPlayer.name}'s re-entry into the game.`,
          ruleRef: '28.2.7',
        },
      ],
      nextLogId: state.nextLogId + 1,
    });
  }

  if (decision.remainingVoterIds.length > 0) {
    const nextVoterId = decision.remainingVoterIds[0]!;
    const updatedDecision: PendingDecision = {
      ...decision,
      playerId: nextVoterId,
      remainingVoterIds: decision.remainingVoterIds.slice(1),
    };
    const nextPending = [updatedDecision, ...restPending];
    return ok({
      ...state,
      revision: state.revision + 1,
      pendingDecisions: nextPending,
      log: [
        ...state.log,
        {
          id: state.nextLogId,
          round: state.round,
          playerId,
          stage: state.stage,
          message: `${voter.name} approved ${elimPlayer.name}'s re-entry (awaiting remaining votes).`,
          ruleRef: '28.2.7',
        },
      ],
      nextLogId: state.nextLogId + 1,
    });
  }

  // Unanimous approval achieved — assign random available non-confused/non-forced-peace neutral kingdom
  const available = listAvailableReentryFactions(state);
  if (available.length === 0) {
    return ok({
      ...state,
      revision: state.revision + 1,
      pendingDecisions: restPending,
      log: [
        ...state.log,
        {
          id: state.nextLogId,
          round: state.round,
          playerId,
          stage: state.stage,
          message: `Unanimous approval for ${elimPlayer.name}, but no eligible neutral kingdom remains available.`,
          ruleRef: '28.2.7',
        },
      ],
      nextLogId: state.nextLogId + 1,
    });
  }

  const pick = nextInt(state.rng, available.length);
  const newFactionId = available[pick.value]!;
  const newFactionDef = catalog.factions.get(newFactionId)!;
  const oldVp = elimPlayer.victoryPoints;

  // Clear any leftover ambassador ownership from the player's old faction and strip personality before activation
  const cleanedCounters = { ...state.counters };
  for (const c of Object.values(cleanedCounters)) {
    if (c.type === 'ambassador' && c.ownerPlayerId === elimPlayer.id) {
      cleanedCounters[c.id] = {
        ...c,
        ownerPlayerId: null,
        location: { kind: 'reserve' },
      };
    }
  }

  const clearedState: GameState = {
    ...state,
    rng: pick.rng,
    pendingDecisions: restPending,
    counters: cleanedCounters,
    players: {
      ...state.players,
      [elimPlayer.id]: {
        ...elimPlayer,
        eliminated: false,
        eliminatedRound: null,
        homeFactionId: newFactionId,
        victoryPoints: 0,
      },
    },
    factions: {
      ...state.factions,
      [newFactionId]: {
        ...state.factions[newFactionId]!,
        personalityCardId: null,
        personalityRevealed: false,
        ambassadorLocation: { kind: 'home' },
        ambassadorRecoveryRound: null,
      },
    },
  };

  let nextState = activateFactionForPlayer(clearedState, catalog, newFactionId, elimPlayer.id, true);
  nextState = {
    ...nextState,
    factions: {
      ...nextState.factions,
      [newFactionId]: {
        ...nextState.factions[newFactionId]!,
        status: 'player',
        controllerPlayerId: elimPlayer.id,
        personalityCardId: null,
        personalityRevealed: false,
      },
    },
    roundOrder: nextState.roundOrder.includes(elimPlayer.id)
      ? nextState.roundOrder
      : [...nextState.roundOrder, elimPlayer.id],
  };

  // Place the new kingdom's ambassador on its home royal castle (or reserve if occupied)
  const newAmb = Object.values(nextState.counters).find(
    (c) => c.type === 'ambassador' && c.factionId === newFactionId,
  );
  if (newAmb) {
    nextState = {
      ...nextState,
      counters: {
        ...nextState.counters,
        [newAmb.id]: {
          ...newAmb,
          ownerPlayerId: elimPlayer.id,
        },
      },
    };
    const ambPlace = placeReturningAmbassador(nextState, catalog, elimPlayer.id);
    nextState = ambPlace.state;
  }

  const vpAwards: VpAwardRecord[] | undefined =
    oldVp > 0
      ? [
          {
            playerId: elimPlayer.id,
            amount: -oldVp,
            cause: 'reentry_reset',
            targetId: newFactionId,
          },
        ]
      : undefined;

  return ok({
    ...nextState,
    revision: nextState.revision + 1,
    log: [
      ...nextState.log,
      {
        id: nextState.nextLogId,
        round: nextState.round,
        playerId,
        stage: nextState.stage,
        message: `${elimPlayer.name} unanimously re-entered the game controlling ${newFactionDef.name} with 0 VP!`,
        ruleRef: '28.2.7',
        ...(vpAwards ? { vpAwards } : {}),
      },
    ],
    nextLogId: nextState.nextLogId + 1,
  });
}
