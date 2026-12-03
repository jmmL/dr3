import type {
  CastleId,
  Counter,
  CounterId,
  DomainResult,
  GameState,
  PlayerId,
  ReferenceCatalog,
  VpAwardRecord,
} from '@/engine/types';
import { fail, hexKey, ok } from '@/engine/types';
import { getHex, getNeighborCoords, hasTerrain, hexDistance } from '@/engine/map/hex-grid';
import {
  canUnitCrossHexsideForCombat,
  isCoastalHex,
  isLandBoundaryBlockedForFleet,
  isPureWaterHex,
  isWaterBoundaryBlockedForLand,
} from '@/engine/map/terrain';
import { rollDie } from '@/engine/rng';
import { getActivePlayerId } from './turns';
import { PERSONALITY_IDS } from './personalities';
import { grantDeactivationGraceIfOccupied } from './diplomacy';

export interface SiegeValidation {
  readonly ok: boolean;
  readonly reason?: string;
  readonly besiegingCounterIds: readonly CounterId[];
  readonly insideDefenderIds: readonly CounterId[];
  readonly totalDefense: number;
}

/**
 * Evaluates Rule 17.1 (3 siege requirements) + Rule 17.3 (Zone of Siege) + Rule 17.11 (port fleet requirement).
 */
export function evaluateSiegeRequirements(
  state: Pick<GameState, 'castles' | 'counters' | 'turnState' | 'round'>,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  castleId: CastleId,
  options?: { readonly ignoreBadOmens?: boolean },
): SiegeValidation {
  const castle = state.castles[castleId];
  if (!castle) {
    return { ok: false, reason: 'Castle not found.', besiegingCounterIds: [], insideDefenderIds: [], totalDefense: 0 };
  }
  if (castle.plundered) {
    return { ok: false, reason: 'Plundered castles cannot be besieged.', besiegingCounterIds: [], insideDefenderIds: [], totalDefense: 0 };
  }
  if (castle.controlledByPlayerId === playerId) {
    return { ok: false, reason: 'You already control this castle.', besiegingCounterIds: [], insideDefenderIds: [], totalDefense: 0 };
  }

  const castleHex = getHex(catalog.map, castle.col, castle.row);
  if (!castleHex) {
    return { ok: false, reason: 'Castle hex not found.', besiegingCounterIds: [], insideDefenderIds: [], totalDefense: 0 };
  }
  const castleNeighbors = getNeighborCoords(catalog.map, castle.col, castle.row);
  const neighborKeySet = new Set(castleNeighbors.map((n) => hexKey(n.col, n.row)));

  const insideDefenderIds: CounterId[] = [];
  let outsideDefenderCount = 0;
  const besiegingCounters: Counter[] = [];

  for (const c of Object.values(state.counters)) {
    if (c.location.kind !== 'hex') continue;
    if (c.type !== 'army' && c.type !== 'fleet') continue;

    if (c.location.col === castle.col && c.location.row === castle.row) {
      if (c.ownerPlayerId !== playerId) {
        if (c.location.insideCastle) {
          insideDefenderIds.push(c.id);
        } else {
          outsideDefenderCount += 1;
        }
      }
      continue;
    }

    if (c.ownerPlayerId === playerId && neighborKeySet.has(hexKey(c.location.col, c.location.row))) {
      if (c.cannotActUntilRound !== null && state.round < c.cannotActUntilRound) continue;
      if (
        !options?.ignoreBadOmens &&
        c.factionId !== 'mercenary' &&
        state.turnState.badOmensFactionId === c.factionId
      ) {
        continue;
      }
      const unitHex = getHex(catalog.map, c.location.col, c.location.row);
      if (!unitHex || !canUnitCrossHexsideForCombat(catalog.map, state, c.type, unitHex, castleHex, playerId)) {
        continue;
      }
      besiegingCounters.push(c);
    }
  }

  // Requirement 2 (Rule 17.1.2): No defending combat units outside the castle
  if (outsideDefenderCount > 0) {
    return {
      ok: false,
      reason: 'Defending units outside the castle must be eliminated or driven inside first.',
      besiegingCounterIds: [],
      insideDefenderIds,
      totalDefense: castle.intrinsicDefense + insideDefenderIds.length,
    };
  }

  // Requirement 3 (Rule 17.1.3): Besieging strength >= intrinsic defense + inside defenders
  const totalDefense = castle.intrinsicDefense + insideDefenderIds.length;
  if (besiegingCounters.length < totalDefense) {
    return {
      ok: false,
      reason: `Insufficient besieging force (${besiegingCounters.length} vs ${totalDefense} required).`,
      besiegingCounterIds: besiegingCounters.map((c) => c.id),
      insideDefenderIds,
      totalDefense,
    };
  }

  // Rule 17.11.3: Port castles require at least one besieging fleet
  if (castle.isPort && !besiegingCounters.some((c) => c.type === 'fleet')) {
    return {
      ok: false,
      reason: 'Besieging a port castle requires at least one adjacent fleet.',
      besiegingCounterIds: besiegingCounters.map((c) => c.id),
      insideDefenderIds,
      totalDefense,
    };
  }

  // Requirement 1 (Rule 17.1.1 & 17.3): Every adjacent hex around castle covered by besieging unit or Zone of Siege
  const coveredKeys = new Set<string>();
  for (const unit of besiegingCounters) {
    if (unit.location.kind !== 'hex') continue;
    const uCoord = { col: unit.location.col, row: unit.location.row };
    const unitHex = getHex(catalog.map, uCoord.col, uCoord.row);
    if (!unitHex) continue;
    coveredKeys.add(hexKey(uCoord.col, uCoord.row));

    // Zone of Siege extends 1 hex around castle in either direction from adjacent unit
    for (const adj of castleNeighbors) {
      if (hexDistance(uCoord, adj) !== 1) continue;
      const adjHex = getHex(catalog.map, adj.col, adj.row);
      if (!adjHex) continue;
      if (unit.type === 'fleet') {
        if (
          (hasTerrain(adjHex, 'sea') || isCoastalHex(adjHex)) &&
          !isLandBoundaryBlockedForFleet(catalog.map, unitHex, adjHex)
        ) {
          coveredKeys.add(hexKey(adj.col, adj.row));
        }
      } else {
        // Rule 17.3: Land ZOS covers land and coastal hexes (and inland lake hexes are not inhibited),
        // but does not cross all-sea hexsides or enter open sea.
        const isOpenSea = hasTerrain(adjHex, 'sea') && isPureWaterHex(adjHex);
        if (!isOpenSea && (!isWaterBoundaryBlockedForLand(catalog.map, unitHex, adjHex) || hasTerrain(adjHex, 'lake'))) {
          coveredKeys.add(hexKey(adj.col, adj.row));
        }
      }
    }
  }

  const uncovered = castleNeighbors.filter((n) => !coveredKeys.has(hexKey(n.col, n.row)));
  if (uncovered.length > 0) {
    return {
      ok: false,
      reason: `Castle is not completely surrounded (${uncovered.length} adjacent hex(es) uncovered).`,
      besiegingCounterIds: besiegingCounters.map((c) => c.id),
      insideDefenderIds,
      totalDefense,
    };
  }

  return {
    ok: true,
    besiegingCounterIds: besiegingCounters.map((c) => c.id),
    insideDefenderIds,
    totalDefense,
  };
}

export interface SiegeMathBreakdown {
  readonly castleId: CastleId;
  readonly castleName: string;
  readonly intrinsicDefense: number;
  readonly insideDefenderCount: number;
  readonly totalDefense: number;
  readonly besiegingCount: number;
  readonly ratioModifier: number;
  readonly threshold: 6;
  readonly neededRoll: number;
  readonly isPort: boolean;
  readonly plunderVp: number;
  readonly valid: boolean;
  readonly reason?: string;
}

/**
 * Glass-Box siege odds & VP breakdown (compatible with both GameState and PlayerView).
 */
export function computeSiegeMath(
  state: Pick<GameState, 'castles' | 'counters' | 'turnState' | 'round'>,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  castleId: CastleId,
): SiegeMathBreakdown | null {
  const castle = state.castles[castleId];
  if (!castle) return null;
  const check = evaluateSiegeRequirements(state, catalog, playerId, castleId);
  const totalDefense = Math.max(1, check.totalDefense);
  const besiegingCount = check.besiegingCounterIds.length;
  const ratioModifier = check.ok
    ? Math.max(0, Math.floor(besiegingCount / totalDefense) - 1)
    : 0;
  const neededRoll = Math.max(1, 6 - ratioModifier);
  const plunderVp = castle.intrinsicDefense * (castle.isRoyal ? 10 : 5);

  return {
    castleId,
    castleName: castle.name,
    intrinsicDefense: castle.intrinsicDefense,
    insideDefenderCount: check.insideDefenderIds.length,
    totalDefense: check.totalDefense,
    besiegingCount,
    ratioModifier,
    threshold: 6,
    neededRoll,
    isPort: castle.isPort,
    plunderVp,
    valid: check.ok,
    ...(check.reason ? { reason: check.reason } : {}),
  };
}

export function declareSiege(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  castleId: CastleId,
): DomainResult<GameState> {
  if (state.phase !== 'playing') {
    return fail('Cannot declare a siege outside active play.', '17.6');
  }
  if (state.pendingDecisions.length > 0) {
    return fail('Resolve the pending decision first.', '17.6');
  }
  if (getActivePlayerId(state) !== playerId) {
    return fail('Only the active player may declare a siege now.', '17.6');
  }
  if (state.activeSieges[castleId]?.besiegerPlayerId === playerId) {
    return fail('You already have an active siege on this castle.', '17.6');
  }

  const check = evaluateSiegeRequirements(state, catalog, playerId, castleId);
  if (!check.ok) {
    return fail(check.reason ?? 'Siege requirements are not met.', '17.1');
  }

  const castle = state.castles[castleId]!;
  return ok({
    ...state,
    revision: state.revision + 1,
    activeSieges: {
      ...state.activeSieges,
      [castleId]: {
        castleId,
        besiegerPlayerId: playerId,
        declaredRound: state.round,
      },
    },
    log: [
      ...state.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId,
        stage: state.stage,
        message: `${state.players[playerId]!.name} declared siege on ${castle.name} (${check.besiegingCounterIds.length} vs defense ${check.totalDefense}).`,
        ruleRef: '17.6',
      },
    ],
    nextLogId: state.nextLogId + 1,
  });
}

/**
 * Resolves a monarch's Fate Die Roll (Rule 26.6, 28.1-28.3, 29.3).
 * Exported so both Combat and Siege resolution share the exact same leader-fate & VP logic.
 */
export function resolveMonarchFateRoll(
  state: GameState,
  catalog: ReferenceCatalog,
  monarchId: CounterId,
  opposingPlayerId: PlayerId,
): { readonly state: GameState; readonly summary: string; readonly vpAward?: VpAwardRecord } {
  const monarch = state.counters[monarchId];
  if (!monarch || monarch.type !== 'monarch') {
    return { state, summary: '' };
  }
  if (state.turnState.leaderFateRolledIds.includes(monarchId)) {
    return { state, summary: '' }; // Rule 26.6.3: max 1 fate roll per player turn
  }

  const roll = rollDie(state.rng, 6);
  let rng = roll.rng;
  const nextFateRolled = [...state.turnState.leaderFateRolledIds, monarchId];

  let nextState: GameState = {
    ...state,
    rng,
    turnState: {
      ...state.turnState,
      leaderFateRolledIds: nextFateRolled,
    },
  };

  // Rolls 2-5: No effect (Rule 26.6.2.2)
  if (roll.value >= 2 && roll.value <= 5) {
    return {
      state: nextState,
      summary: `${monarch.name} survived leader fate roll (${roll.value}).`,
    };
  }

  const isKill = roll.value === 1;
  const factionId = monarch.factionId;
  if (factionId === 'mercenary') {
    return { state: nextState, summary: '' };
  }
  const faction = nextState.factions[factionId]!;
  const isPlayerMonarch = faction.status === 'player';
  const captor = nextState.players[opposingPlayerId]!;

  // Award Victory Points per Rule 29.3.3-29.3.5
  const vpAward = isPlayerMonarch ? 70 : isKill ? 40 : 30;
  let nextPlayers = {
    ...nextState.players,
    [opposingPlayerId]: {
      ...captor,
      victoryPoints: captor.victoryPoints + vpAward,
    },
  };

  const nextFactions = { ...nextState.factions };
  const nextCounters = { ...nextState.counters };
  let nextDeactivated = [...nextState.turnState.deactivatedFactionIds];

  // Put kingdom into confusion (or eliminate owning player if player monarch)
  const confRoll = rollDie(rng, 6);
  rng = confRoll.rng;

  if (isPlayerMonarch && faction.controllerPlayerId) {
    const victimPid = faction.controllerPlayerId;
    nextPlayers = {
      ...nextPlayers,
      [victimPid]: {
        ...nextPlayers[victimPid]!,
        eliminated: true,
      },
    };
    // Deactivate all allies of eliminated player (Rule 28.2.2)
    for (const f of Object.values(nextFactions)) {
      if (f.status === 'allied' && f.controllerPlayerId === victimPid) {
        nextFactions[f.id] = { ...f, status: 'neutral', controllerPlayerId: null };
        nextDeactivated = [...nextDeactivated, f.id];
      }
    }
  } else if (isKill && faction.controllerPlayerId) {
    // Check Cowardly (#2) allies in the same alliance: auto-deactivate when any monarch in alliance is killed
    for (const f of Object.values(nextFactions)) {
      if (
        f.id !== factionId &&
        f.status === 'allied' &&
        f.controllerPlayerId === faction.controllerPlayerId &&
        f.personalityCardId === PERSONALITY_IDS.COWARDLY
      ) {
        const gracePlayers = grantDeactivationGraceIfOccupied(
          { ...nextState, players: nextPlayers, factions: nextFactions },
          catalog,
          f.id,
          faction.controllerPlayerId,
        );
        nextFactions[f.id] = {
          ...f,
          status: 'neutral',
          controllerPlayerId: null,
          deactivationGracePlayerIds: gracePlayers,
        };
        nextDeactivated = [...nextDeactivated, f.id];
      }
    }
  }

  if (isKill) {
    nextCounters[monarchId] = {
      ...monarch,
      ownerPlayerId: null,
      location: { kind: 'eliminated' },
    };
    const gracePlayers = grantDeactivationGraceIfOccupied(
      { ...nextState, players: nextPlayers, factions: nextFactions },
      catalog,
      factionId,
      faction.controllerPlayerId,
    );
    nextFactions[factionId] = {
      ...faction,
      status: 'confused',
      controllerPlayerId: null,
      confusionUntilRound: nextState.round + confRoll.value,
      deactivationGracePlayerIds: gracePlayers,
    };
    nextDeactivated = [...nextDeactivated, factionId];
  } else {
    // Captured (roll === 6): place in nearest unbesieged captor castle (Rule 28.3.1)
    const captorCastles = Object.values(nextState.castles).filter(
      (c) => c.controlledByPlayerId === opposingPlayerId && !c.plundered && !nextState.activeSieges[c.id],
    );
    const prisonCastle = captorCastles[0];
    nextCounters[monarchId] = {
      ...monarch,
      location: prisonCastle
        ? { kind: 'prison', captorPlayerId: opposingPlayerId, castleId: prisonCastle.id }
        : { kind: 'eliminated' },
    };
    if (isPlayerMonarch) {
      nextFactions[factionId] = {
        ...faction,
        status: 'confused',
        controllerPlayerId: null,
        confusionUntilRound: nextState.round + confRoll.value,
      };
      nextDeactivated = [...nextDeactivated, factionId];
    }
  }

  nextState = {
    ...nextState,
    rng,
    players: nextPlayers,
    factions: nextFactions,
    counters: nextCounters,
    turnState: {
      ...nextState.turnState,
      deactivatedFactionIds: nextDeactivated,
    },
  };

  void catalog;
  return {
    state: nextState,
    summary: isKill
      ? `${monarch.name} was KILLED (fate roll 1)! ${captor.name} earned +${vpAward} VP.`
      : `${monarch.name} was CAPTURED (fate roll 6)! ${captor.name} earned +${vpAward} VP.`,
    vpAward: {
      playerId: opposingPlayerId,
      amount: vpAward,
      cause: isKill ? 'monarch_kill' : 'monarch_capture',
      targetId: monarchId,
    },
  };
}

/**
 * Step D: Resolve an active siege conducted by `playerId` (Rule 17.8-17.9).
 */
export function resolveSiege(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  castleId: CastleId,
): DomainResult<GameState> {
  if (state.phase !== 'playing' || state.stage !== 'siegeResolution') {
    return fail('Sieges can only be resolved during Step D (Resolve Sieges).', '7.2.5');
  }
  if (state.pendingDecisions.length > 0) {
    return fail('Resolve the pending decision first.', '17.8');
  }
  if (getActivePlayerId(state) !== playerId) {
    return fail('Only the active player may resolve sieges.', '17.8.1');
  }

  const siege = state.activeSieges[castleId];
  if (!siege || siege.besiegerPlayerId !== playerId) {
    return fail('You do not have an active siege on this castle.', '17.8.1');
  }
  if (state.turnState.resolvedSiegeCastleIds.includes(castleId)) {
    return fail('This siege has already been resolved this turn.', '17.8');
  }

  const check = evaluateSiegeRequirements(state, catalog, playerId, castleId);
  if (!check.ok) {
    const remainingSieges = { ...state.activeSieges };
    delete remainingSieges[castleId];
    return ok({
      ...state,
      revision: state.revision + 1,
      activeSieges: remainingSieges,
      log: [
        ...state.log,
        {
          id: state.nextLogId,
          round: state.round,
          playerId,
          stage: 'siegeResolution',
          message: `Siege of ${state.castles[castleId]?.name ?? castleId} broke: ${check.reason}`,
          ruleRef: '17.1',
        },
      ],
      nextLogId: state.nextLogId + 1,
    });
  }

  const castle = state.castles[castleId]!;
  const siegeMath = computeSiegeMath(state, catalog, playerId, castleId)!;
  // Rule 17.9: modifier = floor(attacking / (defending + intrinsic)) - 1
  const modifier = siegeMath.ratioModifier;
  const roll = rollDie(state.rng, 6);
  const modified = roll.value + modifier;

  // Rule 17.8.5: Besieging units cannot move or attack after making a siege attack
  const nextCounters = { ...state.counters };
  for (const cid of check.besiegingCounterIds) {
    nextCounters[cid] = { ...nextCounters[cid]!, madeSiegeAttackThisTurn: true };
  }

  let nextState: GameState = {
    ...state,
    revision: state.revision + 1,
    rng: roll.rng,
    counters: nextCounters,
    turnState: {
      ...state.turnState,
      resolvedSiegeCastleIds: [...state.turnState.resolvedSiegeCastleIds, castleId],
    },
  };

  const formulaDesc = `[${siegeMath.besiegingCount} besiegers vs ${siegeMath.intrinsicDefense} castle + ${siegeMath.insideDefenderCount} garrison = ${siegeMath.totalDefense} def; mod +${modifier}]`;

  if (modified < 6) {
    return ok({
      ...nextState,
      log: [
        ...nextState.log,
        {
          id: state.nextLogId,
          round: state.round,
          playerId,
          stage: 'siegeResolution',
          message: `Siege of ${castle.name} ${formulaDesc}: rolled ${roll.value} + ${modifier} = ${modified} (needs 6+). Siege continues.`,
          ruleRef: '17.8.3',
        },
      ],
      nextLogId: state.nextLogId + 1,
    });
  }

  // Siege succeeds (6+): eliminate defenders inside, fate roll monarchs inside, plunder castle, award VP!
  const updatedCounters = { ...nextState.counters };
  const insideMonarchs: CounterId[] = [];
  for (const c of Object.values(updatedCounters)) {
    if (
      c.location.kind === 'hex' &&
      c.location.col === castle.col &&
      c.location.row === castle.row &&
      c.location.insideCastle &&
      c.ownerPlayerId !== playerId
    ) {
      if (c.type === 'monarch') {
        insideMonarchs.push(c.id);
      } else if (c.type === 'army' || c.type === 'fleet') {
        updatedCounters[c.id] = {
          ...c,
          ownerPlayerId: c.isMercenary ? null : c.ownerPlayerId,
          location: c.isMercenary ? { kind: 'reserve' } : { kind: 'eliminated' },
        };
      }
    }
  }

  const vpAward = castle.intrinsicDefense * (castle.isRoyal ? 10 : 5); // Rule 29.3.1-29.3.2
  const remainingSieges = { ...nextState.activeSieges };
  delete remainingSieges[castleId];

  nextState = {
    ...nextState,
    counters: updatedCounters,
    castles: {
      ...nextState.castles,
      [castleId]: {
        ...castle,
        plundered: true,
        controlledByPlayerId: playerId,
      },
    },
    activeSieges: remainingSieges,
    players: {
      ...nextState.players,
      [playerId]: {
        ...nextState.players[playerId]!,
        victoryPoints: nextState.players[playerId]!.victoryPoints + vpAward,
      },
    },
  };

  const fateNotes: string[] = [];
  const vpAwards: VpAwardRecord[] = [
    {
      playerId,
      amount: vpAward,
      cause: 'castle_plunder',
      targetId: castleId,
    },
  ];
  for (const mid of insideMonarchs) {
    const res = resolveMonarchFateRoll(nextState, catalog, mid, playerId);
    nextState = res.state;
    if (res.summary) fateNotes.push(res.summary);
    if (res.vpAward) vpAwards.push(res.vpAward);
  }

  return ok({
    ...nextState,
    log: [
      ...nextState.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId,
        stage: 'siegeResolution',
        message: `Siege of ${castle.name} ${formulaDesc} SUCCEEDED (rolled ${roll.value} + ${modifier} = ${modified})! Castle plundered (+${vpAward} VP).${fateNotes.length > 0 ? ` ${fateNotes.join(' ')}` : ''}`,
        ruleRef: '17.8.4',
        vpAwards,
      },
    ],
    nextLogId: state.nextLogId + 1,
  });
}

/**
 * Re-evaluates all active sieges after state mutations (moves, retreats, casualties, deactivations)
 * and lifts any siege whose structural encirclement or ownership requirements no longer hold.
 */
export function reconcileActiveSieges(
  state: GameState,
  catalog: ReferenceCatalog,
): GameState {
  const entries = Object.entries(state.activeSieges);
  if (entries.length === 0) return state;

  let nextSieges: Record<CastleId, GameState['activeSieges'][CastleId]> | null = null;
  const liftedLogs: GameState['log'][number][] = [];
  let nextLogId = state.nextLogId;

  for (const [castleId, siege] of entries) {
    const castle = state.castles[castleId];
    const besieger = state.players[siege.besiegerPlayerId];
    const check =
      castle && besieger && !besieger.eliminated
        ? evaluateSiegeRequirements(state, catalog, siege.besiegerPlayerId, castleId, {
            ignoreBadOmens: true,
          })
        : { ok: false, reason: 'Besieger eliminated or castle missing.' };

    if (!check.ok) {
      if (!nextSieges) {
        nextSieges = { ...state.activeSieges };
      }
      delete nextSieges[castleId];
      liftedLogs.push({
        id: nextLogId++,
        round: state.round,
        playerId: siege.besiegerPlayerId,
        stage: state.phase === 'gameover' ? 'gameover' : state.stage,
        message: `Siege of ${castle?.name ?? castleId} lifted: ${check.reason ?? 'requirements no longer met'}.`,
        ruleRef: '17.1',
      });
    }
  }

  if (!nextSieges) return state;
  return {
    ...state,
    activeSieges: nextSieges,
    log: [...state.log, ...liftedLogs],
    nextLogId,
  };
}
