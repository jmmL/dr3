import type {
  CastleId,
  Counter,
  CounterId,
  DomainResult,
  GameState,
  PlayerId,
  PlayerState,
  ReferenceCatalog,
  VpAwardRecord,
} from '@/engine/types';
import { fail, hexKey, ok } from '@/engine/types';
import { getHex, getNeighborCoords, hasTerrain, hexDistance } from '@/engine/map/hex-grid';
import {
  ISLE_OF_FRIGHT_COORD,
  canUnitCrossHexsideForCombat,
  canUnitRetreatAcrossHexside,
  isCoastalHex,
  isLandBoundaryBlockedForFleet,
  isPureWaterHex,
  isWaterBoundaryBlockedForLand,
} from '@/engine/map/terrain';
import { getCountersAtHex } from '@/engine/map/pathfinding';
import { nextInt, rollDie } from '@/engine/rng';
import { getActivePlayerId } from './turns';
import { PERSONALITY_IDS, explainPersonalityCombatModifier } from './personalities';
import { activateFactionForPlayer, grantDeactivationGraceIfOccupied, releasePrisonerMonarch } from './diplomacy';
import { firstRoundAfterFullTurns } from './succession';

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
  const canCountInSiege = (c: Counter): boolean =>
    !c.heldFromSiege &&
    !(c.cannotActUntilRound !== null && state.round < c.cannotActUntilRound) &&
    (Boolean(options?.ignoreBadOmens) ||
      c.factionId === 'mercenary' ||
      state.turnState.badOmensFactionId !== c.factionId);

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
      if (!canCountInSiege(c)) continue;
      const unitHex = getHex(catalog.map, c.location.col, c.location.row);
      if (!unitHex || !canUnitCrossHexsideForCombat(catalog.map, state, c.type, unitHex, castleHex, playerId)) {
        continue;
      }
      besiegingCounters.push(c);
    }
  }

  // Rulebook p. 10: armies aboard besieging fleets count, but exert no zone of siege.
  const besiegingFleetIds = new Set(
    besiegingCounters.filter((c) => c.type === 'fleet').map((c) => c.id),
  );
  for (const c of Object.values(state.counters)) {
    if (
      c.type === 'army' &&
      c.ownerPlayerId === playerId &&
      c.location.kind === 'aboardFleet' &&
      besiegingFleetIds.has(c.location.fleetId) &&
      canCountInSiege(c)
    ) {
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
  readonly castawayPenalty: number;
  readonly threshold: 6;
  readonly neededRoll: number;
  readonly isPort: boolean;
  readonly plunderVp: number;
  readonly valid: boolean;
  readonly reason?: string;
}

/**
 * Rule 27.4: Returns true if any combat unit in `counterIds` belongs to a kingdom whose monarch
 * is currently castaway on the Isle of Fright (or a mercenary whose owner's home monarch is castaway).
 */
export function hasCastawayMonarchPenalty(
  state: Pick<GameState, 'counters'> & {
    readonly players: Readonly<Record<PlayerId, Pick<PlayerState, 'homeFactionId'>>>;
  },
  counterIds: readonly CounterId[],
): boolean {
  const castawayFactions = new Set<string>();
  for (const c of Object.values(state.counters)) {
    if (c.type === 'monarch' && c.location.kind === 'castaway') {
      castawayFactions.add(c.factionId);
    }
  }
  if (castawayFactions.size === 0) return false;

  for (const id of counterIds) {
    const c = state.counters[id];
    if (!c || (c.type !== 'army' && c.type !== 'fleet')) continue;
    if (c.isMercenary || c.factionId === 'mercenary') {
      const homeFaction = c.ownerPlayerId ? state.players[c.ownerPlayerId]?.homeFactionId : undefined;
      if (homeFaction && castawayFactions.has(homeFaction)) return true;
    } else if (castawayFactions.has(c.factionId)) {
      return true;
    }
  }
  return false;
}

/**
 * Glass-Box siege odds & VP breakdown (compatible with both GameState and PlayerView).
 */
export function computeSiegeMath(
  state: Pick<GameState, 'castles' | 'counters' | 'turnState' | 'round'> & {
    readonly players: Readonly<Record<PlayerId, Pick<PlayerState, 'homeFactionId'>>>;
  },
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
  const castawayPenalty =
    check.ok && hasCastawayMonarchPenalty(state, check.besiegingCounterIds) ? -1 : 0;
  const netModifier = ratioModifier + castawayPenalty;
  const neededRoll = Math.max(1, 6 - netModifier);
  const plunderVp = castle.intrinsicDefense * (castle.isRoyal ? 10 : 5);

  return {
    castleId,
    castleName: castle.name,
    intrinsicDefense: castle.intrinsicDefense,
    insideDefenderCount: check.insideDefenderIds.length,
    totalDefense: check.totalDefense,
    besiegingCount,
    ratioModifier,
    castawayPenalty,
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

  // Rule 15.4: Besieging a neutral castle immediately activates that kingdom for a random opponent
  const originalFaction = state.factions[castle.originalFactionId];
  if (castle.controlledByPlayerId === null && originalFaction?.status === 'neutral') {
    const opponents = state.playerIds.filter(
      (pid) => pid !== playerId && !state.players[pid]?.eliminated,
    );
    if (opponents.length > 0) {
      const pick = nextInt(state.rng, opponents.length);
      const oppId = opponents[pick.value]!;
      const activatedState = activateFactionForPlayer(
        { ...state, rng: pick.rng, revision: state.revision + 1 },
        catalog,
        castle.originalFactionId,
        oppId,
        true,
      );
      const fName = catalog.factions.get(castle.originalFactionId)?.name ?? castle.originalFactionId;
      const oppName = activatedState.players[oppId]?.name ?? oppId;
      const recheck = evaluateSiegeRequirements(activatedState, catalog, playerId, castleId);

      if (!recheck.ok) {
        return ok({
          ...activatedState,
          log: [
            ...activatedState.log,
            {
              id: activatedState.nextLogId,
              round: activatedState.round,
              playerId,
              stage: activatedState.stage,
              message: `Siege on neutral ${castle.name} immediately activated ${fName} for ${oppName}! Siege broken on re-evaluation: ${recheck.reason}`,
              ruleRef: '15.4',
            },
          ],
          nextLogId: activatedState.nextLogId + 1,
        });
      }

      return ok({
        ...activatedState,
        activeSieges: {
          ...activatedState.activeSieges,
          [castleId]: {
            castleId,
            besiegerPlayerId: playerId,
            declaredRound: activatedState.round,
          },
        },
        log: [
          ...activatedState.log,
          {
            id: activatedState.nextLogId,
            round: activatedState.round,
            playerId,
            stage: activatedState.stage,
            message: `Siege on neutral ${castle.name} immediately activated ${fName} for ${oppName}, and siege holds (${recheck.besiegingCounterIds.length} vs defense ${recheck.totalDefense}).`,
            ruleRef: '15.4',
          },
        ],
        nextLogId: activatedState.nextLogId + 1,
      });
    }
  }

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
  options?: { readonly adriftAtSea?: boolean; readonly noEnemyPresent?: boolean },
): { readonly state: GameState; readonly summary: string; readonly vpAward?: VpAwardRecord } {
  const monarch = state.counters[monarchId];
  if (!monarch || monarch.type !== 'monarch') {
    return { state, summary: '' };
  }

  // Rule 27.3: Event fleet destruction (no enemy fleet present) immediately places monarch on Isle of Fright
  if (options?.adriftAtSea && options?.noEnemyPresent) {
    return {
      state: {
        ...state,
        counters: {
          ...state.counters,
          [monarchId]: {
            ...monarch,
            location: {
              kind: 'castaway',
              col: ISLE_OF_FRIGHT_COORD.col,
              row: ISLE_OF_FRIGHT_COORD.row,
            },
          },
        },
      },
      summary: `${monarch.name} washed ashore on the Isle of Fright (${ISLE_OF_FRIGHT_COORD.col}, ${ISLE_OF_FRIGHT_COORD.row}).`,
    };
  }

  if (state.turnState.leaderFateRolledIds.includes(monarchId)) {
    // Rule 26.6.3: max 1 fate roll per player turn (if adrift from destroyed fleet, still move to Isle of Fright)
    if (options?.adriftAtSea) {
      return {
        state: {
          ...state,
          counters: {
            ...state.counters,
            [monarchId]: {
              ...monarch,
              location: {
                kind: 'castaway',
                col: ISLE_OF_FRIGHT_COORD.col,
                row: ISLE_OF_FRIGHT_COORD.row,
              },
            },
          },
        },
        summary: `${monarch.name} survived adrift at sea and washed ashore on the Isle of Fright (${ISLE_OF_FRIGHT_COORD.col}, ${ISLE_OF_FRIGHT_COORD.row}).`,
      };
    }
    return { state, summary: '' };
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

  // Rolls 2-5: No effect (or castaway on Isle of Fright if adrift at sea per Rule 27.2-27.3)
  if (roll.value >= 2 && roll.value <= 5) {
    if (options?.adriftAtSea) {
      nextState = {
        ...nextState,
        counters: {
          ...nextState.counters,
          [monarchId]: {
            ...monarch,
            location: {
              kind: 'castaway',
              col: ISLE_OF_FRIGHT_COORD.col,
              row: ISLE_OF_FRIGHT_COORD.row,
            },
          },
        },
      };
      return {
        state: nextState,
        summary: `${monarch.name} survived leader fate roll (${roll.value}) and washed ashore on the Isle of Fright (${ISLE_OF_FRIGHT_COORD.col}, ${ISLE_OF_FRIGHT_COORD.row}).`,
      };
    }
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
  let nextPending = [...nextState.pendingDecisions];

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
        eliminatedRound: nextState.round,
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
      confusionUntilRound: firstRoundAfterFullTurns(nextState.round, confRoll.value),
      deactivationGracePlayerIds: gracePlayers,
    };
    nextDeactivated = [...nextDeactivated, factionId];
  } else {
    // Captured (roll === 6): place in nearest unbesieged captor castle (Rule 28.3.1)
    let captureOrigin = { col: 18, row: 15 };
    if (monarch.location.kind === 'hex' || monarch.location.kind === 'castaway') {
      captureOrigin = { col: monarch.location.col, row: monarch.location.row };
    } else if (monarch.location.kind === 'aboardFleet') {
      const fleet = nextState.counters[monarch.location.fleetId];
      if (fleet && fleet.location.kind === 'hex') {
        captureOrigin = { col: fleet.location.col, row: fleet.location.row };
      }
    }
    const captorCastles = Object.values(nextState.castles)
      .filter((c) => c.controlledByPlayerId === opposingPlayerId && !c.plundered && !nextState.activeSieges[c.id])
      .sort((a, b) => {
        const dA = hexDistance(captureOrigin, { col: a.col, row: a.row });
        const dB = hexDistance(captureOrigin, { col: b.col, row: b.row });
        return dA !== dB ? dA - dB : a.id.localeCompare(b.id);
      });
    const prisonCastle = captorCastles[0];
    if (prisonCastle) {
      nextCounters[monarchId] = {
        ...monarch,
        location: { kind: 'prison', captorPlayerId: opposingPlayerId, castleId: prisonCastle.id },
      };
    } else if (isPlayerMonarch) {
      nextCounters[monarchId] = {
        ...monarch,
        ownerPlayerId: null,
        location: { kind: 'eliminated' },
      };
    } else {
      // Rule 28.3.2: No unbesieged prison castle available — captor must execute or free
      nextCounters[monarchId] = {
        ...monarch,
        location: { kind: 'reserve' },
      };
      nextPending = [
        ...nextPending,
        {
          id: `prisoner:${nextState.revision}:${nextFateRolled.length}:${monarchId}`,
          kind: 'prisoner_capture_choice',
          playerId: opposingPlayerId,
          monarchId,
          factionId,
          ruleRef: '28.3.2',
        },
      ];
    }
    if (isPlayerMonarch) {
      nextFactions[factionId] = {
        ...faction,
        status: 'confused',
        controllerPlayerId: null,
        confusionUntilRound: firstRoundAfterFullTurns(nextState.round, confRoll.value),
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
    pendingDecisions: nextPending,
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
  // Rule 17.9 & 27.4: modifier = floor(attacking / (defending + intrinsic)) - 1 + castaway penalty
  const modifier = siegeMath.ratioModifier + siegeMath.castawayPenalty;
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

  const castawayTag = siegeMath.castawayPenalty < 0 ? '; castaway -1' : '';
  const modFmt = `${modifier >= 0 ? '+' : ''}${modifier}`;
  const formulaDesc = `[${siegeMath.besiegingCount} besiegers vs ${siegeMath.intrinsicDefense} castle + ${siegeMath.insideDefenderCount} garrison = ${siegeMath.totalDefense} def; mod ${modFmt}${castawayTag}]`;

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
          message: `Siege of ${castle.name} ${formulaDesc}: rolled ${roll.value} ${modFmt} = ${modified} (needs 6+). Siege continues.`,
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
    const mAfter = nextState.counters[mid];
    if (mAfter && mAfter.location.kind === 'hex' && mAfter.location.insideCastle) {
      nextState = {
        ...nextState,
        counters: {
          ...nextState.counters,
          [mid]: {
            ...mAfter,
            location: { ...mAfter.location, insideCastle: false },
          },
        },
      };
    }
  }

  // Rule 28.3.5.1: Release any prisoners held inside the plundered castle
  const prisonersHere = Object.values(nextState.counters).filter(
    (c) => c.location.kind === 'prison' && c.location.castleId === castleId,
  );
  for (const prisoner of prisonersHere) {
    const released = releasePrisonerMonarch(nextState, catalog, prisoner.id, `${castle.name} plundered`);
    nextState = released.state;
    if (released.note) fateNotes.push(released.note);
  }

  // Rule 17.8.4.6: Post-siege advance choice into the plundered castle
  const castleHex = getHex(catalog.map, castle.col, castle.row);
  const eligibleAdvancers: CounterId[] = [];
  const advHexKeys = new Set<string>();
  for (const cid of check.besiegingCounterIds) {
    const c = nextState.counters[cid];
    if (!c || c.location.kind !== 'hex' || !castleHex) continue;
    const fromHex = getHex(catalog.map, c.location.col, c.location.row);
    if (
      fromHex &&
      canUnitRetreatAcrossHexside(catalog.map, nextState, c.type, fromHex, castleHex, playerId)
    ) {
      eligibleAdvancers.push(cid);
      advHexKeys.add(hexKey(c.location.col, c.location.row));
    }
  }
  for (const c of Object.values(nextState.counters)) {
    if (
      c.type === 'monarch' &&
      c.ownerPlayerId === playerId &&
      c.location.kind === 'hex' &&
      castleHex &&
      advHexKeys.has(hexKey(c.location.col, c.location.row))
    ) {
      const fromHex = getHex(catalog.map, c.location.col, c.location.row);
      if (
        fromHex &&
        canUnitRetreatAcrossHexside(catalog.map, nextState, c.type, fromHex, castleHex, playerId)
      ) {
        eligibleAdvancers.push(c.id);
      }
    }
  }
  const nextPending =
    eligibleAdvancers.length > 0
      ? [
          {
            id: `siege:advance:${castleId}:${state.round}`,
            kind: 'combat_advance_choice' as const,
            playerId,
            attackId: `siege:${castleId}:${state.round}`,
            targetHex: { col: castle.col, row: castle.row },
            eligibleCounterIds: eligibleAdvancers,
            ruleRef: '17.8.4.6',
          },
          ...nextState.pendingDecisions,
        ]
      : nextState.pendingDecisions;

  return ok({
    ...nextState,
    pendingDecisions: nextPending,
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
 * Step D (Rule 17.7.2): Besieged garrison sorties against all besieging units in order to break out.
 */
export function declareSiegeSortie(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  castleId: CastleId,
): DomainResult<GameState> {
  if (state.phase !== 'playing' || state.stage !== 'siegeResolution') {
    return fail('Siege sorties in Step D must be declared during Siege Resolution.', '17.7.2.2');
  }
  if (state.pendingDecisions.length > 0) {
    return fail('Resolve the pending decision first.', '17.7.2');
  }
  if (getActivePlayerId(state) !== playerId) {
    return fail('Only the active player may declare a siege sortie.', '17.7.2');
  }
  const siege = state.activeSieges[castleId];
  if (!siege || siege.besiegerPlayerId === playerId) {
    return fail('No enemy siege is active on that castle.', '17.7.2');
  }
  const castle = state.castles[castleId];
  if (!castle || castle.plundered || castle.controlledByPlayerId !== playerId) {
    return fail('You do not control this besieged castle.', '17.7.2');
  }
  if ((state.turnState.sortiedCastleIds ?? []).includes(castleId)) {
    return fail('This garrison has already sortied this turn.', '17.7.2');
  }

  const garrisonAll = getCountersAtHex(state, castle.col, castle.row).filter(
    (c) => c.ownerPlayerId === playerId && c.location.kind === 'hex' && c.location.insideCastle,
  );
  const garrisonCombat = garrisonAll.filter(
    (c) =>
      (c.type === 'army' || c.type === 'fleet') &&
      !c.hasAttacked &&
      (c.cannotActUntilRound === null || state.round >= c.cannotActUntilRound) &&
      (c.factionId === 'mercenary' ||
        (state.turnState.badOmensFactionId !== c.factionId &&
          state.factions[c.factionId]?.status !== 'confused')),
  );
  if (garrisonCombat.length === 0) {
    return fail('No eligible combat units inside the castle to sortie.', '17.7.2');
  }

  const besiegerCheck = evaluateSiegeRequirements(
    state,
    catalog,
    siege.besiegerPlayerId,
    castleId,
    { ignoreBadOmens: true },
  );
  const besiegerCombat = besiegerCheck.besiegingCounterIds
    .map((id) => state.counters[id])
    .filter((c): c is Counter => Boolean(c));
  if (besiegerCombat.length === 0) {
    return fail('No besieging units remain around this castle.', '17.7.2');
  }

  const besiegerHexKeys = new Set(
    besiegerCombat
      .filter((c) => c.location.kind === 'hex')
      .map((c) =>
        hexKey(
          (c.location as Extract<Counter['location'], { kind: 'hex' }>).col,
          (c.location as Extract<Counter['location'], { kind: 'hex' }>).row,
        ),
      ),
  );
  const besiegerMonarchs = Object.values(state.counters).filter(
    (c) =>
      c.type === 'monarch' &&
      c.ownerPlayerId === siege.besiegerPlayerId &&
      c.location.kind === 'hex' &&
      besiegerHexKeys.has(hexKey(c.location.col, c.location.row)),
  );

  const attStrength = garrisonCombat.length;
  const defStrength = besiegerCombat.length;
  let ratioAttMod = 0;
  let ratioDefMod = 0;
  if (attStrength > defStrength) {
    ratioAttMod = Math.floor(attStrength / defStrength) - 1;
  } else if (defStrength > attStrength) {
    ratioDefMod = Math.max(1, Math.floor(defStrength / attStrength) - 1);
  }

  const attPers = explainPersonalityCombatModifier(
    state,
    garrisonAll.map((c) => c.id),
  );
  const defPers = explainPersonalityCombatModifier(
    state,
    [...besiegerCombat, ...besiegerMonarchs].map((c) => c.id),
  );
  const attCastaway = hasCastawayMonarchPenalty(
    state,
    garrisonCombat.map((c) => c.id),
  )
    ? -1
    : 0;
  const defCastaway = hasCastawayMonarchPenalty(
    state,
    besiegerCombat.map((c) => c.id),
  )
    ? -1
    : 0;

  const attMod = ratioAttMod + attPers.total + attCastaway;
  const defMod = ratioDefMod + defPers.total + defCastaway;

  const attRoll = rollDie(state.rng, 6);
  const defRoll = rollDie(attRoll.rng, 6);
  const attTotal = attRoll.value + attMod;
  const defTotal = defRoll.value + defMod;

  let attLosses = 0;
  let defLosses = 0;
  if (attTotal > defTotal) {
    defLosses = Math.min(besiegerCombat.length, attTotal - defTotal);
  } else if (defTotal > attTotal) {
    attLosses = Math.min(garrisonCombat.length, defTotal - attTotal);
  } else {
    const tieLoss = Math.max(1, attTotal);
    attLosses = Math.min(garrisonCombat.length, tieLoss);
    defLosses = Math.min(besiegerCombat.length, tieLoss);
  }

  const sortLossOrder = (list: Counter[]) =>
    [...list].sort(
      (a, b) =>
        (a.isMercenary ? 0 : 1) - (b.isMercenary ? 0 : 1) ||
        a.abilities.length - b.abilities.length,
    );
  const attLost = sortLossOrder(garrisonCombat).slice(0, attLosses);
  const defLost = sortLossOrder(besiegerCombat).slice(0, defLosses);

  const nextCounters = { ...state.counters };
  const adriftMonarchRolls: Array<{ readonly mid: CounterId; readonly opp: PlayerId }> = [];
  for (const c of [...attLost, ...defLost]) {
    const opp = c.ownerPlayerId === playerId ? siege.besiegerPlayerId : playerId;
    nextCounters[c.id] = {
      ...c,
      ownerPlayerId: c.isMercenary ? null : c.ownerPlayerId,
      location: c.isMercenary ? { kind: 'reserve' } : { kind: 'eliminated' },
    };
    if (c.type === 'fleet') {
      for (const p of Object.values(nextCounters)) {
        if (p.location.kind === 'aboardFleet' && p.location.fleetId === c.id) {
          if (p.type === 'monarch') {
            adriftMonarchRolls.push({ mid: p.id, opp });
          } else {
            nextCounters[p.id] = {
              ...p,
              ownerPlayerId: p.isMercenary ? null : p.ownerPlayerId,
              location: p.isMercenary ? { kind: 'reserve' } : { kind: 'eliminated' },
            };
          }
        }
      }
    }
  }

  // Mark surviving garrison units as having sortied (may exit castle in Step E, no Step F attacks)
  for (const c of garrisonAll) {
    const after = nextCounters[c.id];
    if (after && after.location.kind === 'hex') {
      nextCounters[c.id] = {
        ...after,
        hasAttacked: true,
        sortiedThisTurn: true,
      };
    }
  }

  let nextState: GameState = {
    ...state,
    revision: state.revision + 1,
    rng: defRoll.rng,
    counters: nextCounters,
    turnState: {
      ...state.turnState,
      sortiedCastleIds: [...(state.turnState.sortiedCastleIds ?? []), castleId],
    },
  };

  const fateNotes: string[] = [];
  const vpAwards: VpAwardRecord[] = [];
  for (const { mid, opp } of adriftMonarchRolls) {
    const res = resolveMonarchFateRoll(nextState, catalog, mid, opp, { adriftAtSea: true });
    nextState = res.state;
    if (res.summary) fateNotes.push(res.summary);
    if (res.vpAward) vpAwards.push(res.vpAward);
  }
  if (attLosses > 0) {
    for (const m of garrisonAll.filter((c) => c.type === 'monarch')) {
      const res = resolveMonarchFateRoll(nextState, catalog, m.id, siege.besiegerPlayerId);
      nextState = res.state;
      if (res.summary) fateNotes.push(res.summary);
      if (res.vpAward) vpAwards.push(res.vpAward);
    }
  }
  if (defLosses > 0) {
    const defAffectedKeys = new Set(
      defLost
        .filter((c) => c.location.kind === 'hex')
        .map((c) =>
          hexKey(
            (c.location as Extract<Counter['location'], { kind: 'hex' }>).col,
            (c.location as Extract<Counter['location'], { kind: 'hex' }>).row,
          ),
        ),
    );
    for (const m of besiegerMonarchs) {
      if (
        m.location.kind === 'hex' &&
        defAffectedKeys.has(hexKey(m.location.col, m.location.row))
      ) {
        const res = resolveMonarchFateRoll(nextState, catalog, m.id, playerId);
        nextState = res.state;
        if (res.summary) fateNotes.push(res.summary);
        if (res.vpAward) vpAwards.push(res.vpAward);
      }
    }
  }

  return ok({
    ...nextState,
    log: [
      ...nextState.log,
      {
        id: nextState.nextLogId,
        round: nextState.round,
        playerId,
        stage: 'siegeResolution',
        message: `Siege Sortie from ${castle.name}: Garrison (${attStrength}) rolled ${attRoll.value}${attMod >= 0 ? `+${attMod}` : attMod}=${attTotal} vs Besiegers (${defStrength}) rolled ${defRoll.value}${defMod >= 0 ? `+${defMod}` : defMod}=${defTotal} → Losses: Garrison ${attLosses}, Besiegers ${defLosses}.${fateNotes.length > 0 ? ` ${fateNotes.join(' ')}` : ''}`,
        ruleRef: '17.7.2',
        ...(vpAwards.length > 0 ? { vpAwards } : {}),
      },
    ],
    nextLogId: nextState.nextLogId + 1,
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
