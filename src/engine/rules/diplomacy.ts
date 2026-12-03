import type {
  CardId,
  Counter,
  CounterId,
  DiplomacyFunctionKind,
  DomainResult,
  FactionId,
  FactionState,
  GameState,
  HexCoord,
  PlayerId,
  ReferenceCatalog,
} from '@/engine/types';
import { fail, ok } from '@/engine/types';
import { rollDie, shuffle } from '@/engine/rng';
import { evacuateOrphanedPassenger, getActivePlayerId } from './turns';
import {
  PERSONALITY_IDS,
  evaluateDiplomacyFailureConsequence,
  evaluateDiplomacyModifiers,
} from './personalities';
import { getHex, getNeighborCoords, isCastleHex } from '@/engine/map/hex-grid';
import { canUnitRetreatAcrossHexside, isLandPassableHex } from '@/engine/map/terrain';
import {
  computeRemainingZornHexes,
  listAllZornNithmereHexes,
  listLegalZornPlacementHexes,
} from './deployment';
import { reconcileActiveSieges } from './siege';

function hasDeploymentConflictAtHex(
  counters: Readonly<Record<CounterId, Counter>>,
  playerId: PlayerId,
  factionId: FactionId,
  coord: HexCoord,
): boolean {
  for (const other of Object.values(counters)) {
    if (other.location.kind !== 'hex') continue;
    if (other.location.col !== coord.col || other.location.row !== coord.row) continue;
    if (
      other.ownerPlayerId !== null &&
      other.ownerPlayerId !== playerId &&
      (other.type === 'army' || other.type === 'fleet')
    ) {
      return true;
    }
    if (
      other.ownerPlayerId === playerId &&
      !other.isMercenary &&
      other.factionId !== 'mercenary' &&
      other.factionId !== factionId &&
      other.type !== 'ambassador'
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether a hex currently holds any combat units belonging to an enemy of `playerId`.
 */
export function hasEnemyCombatUnitAtHex(
  state: Pick<GameState, 'counters'>,
  playerId: PlayerId,
  coord: HexCoord,
): boolean {
  for (const counter of Object.values(state.counters)) {
    if (counter.location.kind !== 'hex') continue;
    if (counter.location.col !== coord.col || counter.location.row !== coord.row) continue;
    if (counter.type !== 'army' && counter.type !== 'fleet') continue;
    if (counter.ownerPlayerId !== null && counter.ownerPlayerId !== playerId) {
      return true;
    }
  }
  return false;
}

/**
 * Step B: Draw Diplomacy Card (Rule 7.2.3, 13.6).
 * Reshuffles discard pile when deck is exhausted; legal no-op if both deck and discard are empty.
 */
export function drawDiplomacyCard(
  state: GameState,
  playerId: PlayerId,
  catalog: ReferenceCatalog,
): DomainResult<GameState> {
  if (state.phase !== 'playing' || state.stage !== 'drawCard') {
    return fail('Can only draw a diplomacy card during Step B (Draw Diplomacy Card).', '7.2.3');
  }
  if (state.pendingDecisions.length > 0) {
    return fail('Resolve the pending decision first.', '7.2.3');
  }
  if (getActivePlayerId(state) !== playerId) {
    return fail('Only the active player may draw a diplomacy card.', '7.2.3');
  }
  if (state.turnState.cardDrawn) {
    return fail('You have already drawn a diplomacy card this turn.', '7.2.3');
  }

  let deck = [...state.diplomacyDeck];
  let discard = [...state.diplomacyDiscard];
  let rng = state.rng;
  let reshuffled = false;

  if (deck.length === 0 && discard.length > 0) {
    const shuf = shuffle(rng, discard);
    rng = shuf.rng;
    deck = shuf.value;
    discard = [];
    reshuffled = true;
  }

  const player = state.players[playerId]!;

  if (deck.length === 0) {
    const logEntry = {
      id: state.nextLogId,
      round: state.round,
      playerId,
      stage: 'drawCard' as const,
      message: `${player.name} could not draw a diplomacy card (deck and discard empty).`,
      ruleRef: '13.6',
    };
    return ok({
      ...state,
      revision: state.revision + 1,
      rng,
      turnState: { ...state.turnState, cardDrawn: true },
      log: [...state.log, logEntry],
      nextLogId: state.nextLogId + 1,
    });
  }

  const drawnId = deck[0]!;
  const nextDeck = deck.slice(1);
  const cardDef = catalog.diplomacyById.get(drawnId);

  const logEntry = {
    id: state.nextLogId,
    round: state.round,
    playerId,
    stage: 'drawCard' as const,
    message: `${player.name} drew a diplomacy card${reshuffled ? ' (after reshuffling discards)' : ''}.${!player.isCpu && cardDef ? ` (${cardDef.name})` : ''}`,
    ruleRef: '13.3',
  };

  return ok({
    ...state,
    revision: state.revision + 1,
    rng,
    players: {
      ...state.players,
      [playerId]: {
        ...player,
        hand: [...player.hand, drawnId],
      },
    },
    diplomacyDeck: nextDeck,
    diplomacyDiscard: discard,
    turnState: {
      ...state.turnState,
      cardDrawn: true,
    },
    log: [...state.log, logEntry],
    nextLogId: state.nextLogId + 1,
  });
}

/**
 * Helper to activate a neutral kingdom into a player's alliance and deploy its forces on the map.
 * Supports delayed diplomatic activation (`canActImmediately = false` -> Rule 12.3.1.5.3)
 * and immediate event activation (`canActImmediately = true` -> Rule 8.3.7 Help From Afar).
 */
export function activateFactionForPlayer(
  state: GameState,
  catalog: ReferenceCatalog,
  factionId: FactionId,
  playerId: PlayerId,
  canActImmediately: boolean,
  usedBlackmail = false,
  curedCurse = false,
): GameState {
  const faction = state.factions[factionId]!;
  const pid = faction.personalityCardId;
  const cannotActUntilRound = canActImmediately ? null : state.round + 1;

  // Determine regular limit for Mad (#14: half rounded down) or Incompetent (#10: max 2 on initial activation)
  const factionCounters = Object.values(state.counters).filter(
    (c) => c.factionId === factionId && c.location.kind === 'reserve',
  );
  const regularArmies = factionCounters.filter((c) => c.type === 'army' || c.type === 'fleet');
  let maxRegularsToDeploy = regularArmies.length;
  if (pid === PERSONALITY_IDS.MAD) {
    maxRegularsToDeploy = Math.floor(regularArmies.length / 2);
  } else if (pid === PERSONALITY_IDS.INCOMPETENT) {
    maxRegularsToDeploy = Math.min(2, regularArmies.length);
  }

  const nextCounters: Record<CounterId, Counter> = { ...state.counters };
  let regularsDeployed = 0;

  // Precompute valid Zorn Nithmere placement if activating Zorn
  const nithmereCounters = factionCounters.filter((c) => c.definitionId === 'nithmere_unit');
  const nithmereHexes =
    nithmereCounters.length > 0
      ? (computeRemainingZornHexes(catalog, [], nithmereCounters.length) ?? [])
      : [];
  let nithmereIdx = 0;

  const factionDef = catalog.factions.get(factionId)!;
  const regularMp =
    factionCounters.find((c) => c.type === 'army')?.movementAllowance ?? 5;

  for (const counter of factionCounters) {
    if (counter.type === 'ambassador') {
      // Non-player ambassadors don't deploy independently
      continue;
    }

    if (counter.type === 'army' || counter.type === 'fleet') {
      if (regularsDeployed >= maxRegularsToDeploy) {
        continue;
      }
      regularsDeployed += 1;
    }

    let targetCoord: HexCoord | null = counter.startingHex;
    if (counter.definitionId === 'nithmere_unit') {
      targetCoord = nithmereHexes[nithmereIdx++] ?? null;
    }
    if (!targetCoord) continue;

    // Rule 15.3 & 24.2.2: if starting hex is enemy-occupied or has different allied kingdom, place on adjacent valid hex
    if (hasDeploymentConflictAtHex(nextCounters, playerId, factionId, targetCoord)) {
      const originHex = getHex(catalog.map, targetCoord.col, targetCoord.row);
      const alt = getNeighborCoords(catalog.map, targetCoord.col, targetCoord.row).find((n) => {
        const nbHex = getHex(catalog.map, n.col, n.row);
        if (!nbHex || !originHex) return false;
        const terrainOk =
          counter.type === 'ambassador'
            ? isLandPassableHex(nbHex)
            : canUnitRetreatAcrossHexside(catalog.map, state, counter.type, originHex, nbHex, playerId);
        return terrainOk && !hasDeploymentConflictAtHex(nextCounters, playerId, factionId, n);
      });
      if (alt) {
        targetCoord = alt;
      } else {
        continue;
      }
    }

    const hexData = getHex(catalog.map, targetCoord.col, targetCoord.row);
    const insideCastle = hexData ? isCastleHex(hexData) : false;
    const adjustedMp =
      counter.type === 'monarch' && pid === PERSONALITY_IDS.INCOMPETENT
        ? regularMp
        : counter.movementAllowance;

    nextCounters[counter.id] = {
      ...counter,
      ownerPlayerId: playerId,
      movementAllowance: adjustedMp,
      movementRemaining: adjustedMp,
      hasMoved: false,
      hasAttacked: false,
      hasRetreated: false,
      usedLeaderBonus: false,
      leaderAssistMonarchId: null,
      transportedThisTurn: false,
      madeSiegeAttackThisTurn: false,
      location: {
        kind: 'hex',
        col: targetCoord.col,
        row: targetCoord.row,
        insideCastle,
      },
      cannotActUntilRound,
    };
  }

  // Update castle ownership for unplundered castles of this faction
  const nextCastles = { ...state.castles };
  for (const castle of Object.values(state.castles)) {
    if (castle.originalFactionId === factionId && !castle.plundered) {
      nextCastles[castle.id] = {
        ...castle,
        controlledByPlayerId: playerId,
      };
    }
  }

  for (const cid of Object.keys(nextCounters)) {
    const c = nextCounters[cid]!;
    if (c.factionId === factionId && c.location.kind === 'hex') {
      const hexData = getHex(catalog.map, c.location.col, c.location.row);
      const cas = hexData?.cityId ? nextCastles[hexData.cityId] : undefined;
      const insideCastle = Boolean(
        cas && !cas.plundered && cas.controlledByPlayerId === playerId && !state.activeSieges[cas.id],
      );
      if (c.location.insideCastle !== insideCastle) {
        nextCounters[cid] = {
          ...c,
          location: { ...c.location, insideCastle },
        };
      }
    }
  }

  const nextFaction: typeof faction = {
    ...faction,
    status: 'allied',
    controllerPlayerId: playerId,
    personalityRevealed: true,
    blackmailedByPlayerId: usedBlackmail ? playerId : faction.blackmailedByPlayerId,
    curedByPlayerId: curedCurse ? playerId : faction.curedByPlayerId,
    deactivationGracePlayerIds: [],
  };

  void factionDef;

  return {
    ...state,
    factions: {
      ...state.factions,
      [factionId]: nextFaction,
    },
    counters: nextCounters,
    castles: nextCastles,
  };
}

/**
 * Personality #10 (Incompetent): On each subsequent turn of the controlling player,
 * mobilize up to 2 additional reserve regulars until the kingdom's forces are fully deployed.
 */
export function deployIncompetentReserveRegulars(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
): GameState {
  const nextCounters = { ...state.counters };
  const logs: GameState['log'][number][] = [];
  let nextLogId = state.nextLogId;
  let deployedAny = false;

  for (const faction of Object.values(state.factions)) {
    if (
      faction.status !== 'allied' ||
      faction.controllerPlayerId !== playerId ||
      faction.personalityCardId !== PERSONALITY_IDS.INCOMPETENT
    ) {
      continue;
    }

    const reserveRegulars = Object.values(nextCounters).filter(
      (c) =>
        c.factionId === faction.id &&
        (c.type === 'army' || c.type === 'fleet') &&
        c.location.kind === 'reserve',
    );
    if (reserveRegulars.length === 0) continue;

    const toDeploy = reserveRegulars.slice(0, 2);
    const placedNames: string[] = [];

    const existingNithmereHexes: HexCoord[] = Object.values(nextCounters)
      .filter((c) => c.definitionId === 'nithmere_unit' && c.location.kind === 'hex')
      .map((c) => ({
        col: (c.location as Extract<Counter['location'], { kind: 'hex' }>).col,
        row: (c.location as Extract<Counter['location'], { kind: 'hex' }>).row,
      }));

    for (const unit of toDeploy) {
      let targetCoord: HexCoord | null = null;
      if (unit.definitionId === 'nithmere_unit') {
        const nonAdj = listLegalZornPlacementHexes(catalog, existingNithmereHexes).find(
          (h) => !hasDeploymentConflictAtHex(nextCounters, playerId, faction.id, h),
        );
        const fallbackZorn =
          nonAdj ??
          listAllZornNithmereHexes(catalog).find(
            (h) => !hasDeploymentConflictAtHex(nextCounters, playerId, faction.id, h),
          );
        if (fallbackZorn) {
          targetCoord = fallbackZorn;
          existingNithmereHexes.push(fallbackZorn);
        }
      } else if (unit.startingHex) {
        const startBlockedBySiege = Boolean(
          unit.startingCityId && state.activeSieges[unit.startingCityId],
        );
        if (
          !startBlockedBySiege &&
          !hasDeploymentConflictAtHex(nextCounters, playerId, faction.id, unit.startingHex)
        ) {
          targetCoord = unit.startingHex;
        } else {
          const originHex = getHex(catalog.map, unit.startingHex.col, unit.startingHex.row);
          const alt = getNeighborCoords(
            catalog.map,
            unit.startingHex.col,
            unit.startingHex.row,
          ).find((n) => {
            const nbHex = getHex(catalog.map, n.col, n.row);
            if (!nbHex || !originHex) return false;
            if (nbHex.cityId && state.activeSieges[nbHex.cityId]) return false;
            return (
              canUnitRetreatAcrossHexside(
                catalog.map,
                state,
                unit.type,
                originHex,
                nbHex,
                playerId,
              ) && !hasDeploymentConflictAtHex(nextCounters, playerId, faction.id, n)
            );
          });
          if (alt) {
            targetCoord = alt;
          }
        }
      }

      if (!targetCoord) continue;
      const destHex = getHex(catalog.map, targetCoord.col, targetCoord.row);
      const destCastle = destHex?.cityId ? state.castles[destHex.cityId] : undefined;
      const insideCastle = Boolean(
        destCastle &&
          !destCastle.plundered &&
          destCastle.controlledByPlayerId === playerId &&
          !state.activeSieges[destCastle.id],
      );

      nextCounters[unit.id] = {
        ...unit,
        ownerPlayerId: playerId,
        movementRemaining: unit.movementAllowance,
        hasMoved: false,
        hasAttacked: false,
        hasRetreated: false,
        usedLeaderBonus: false,
        leaderAssistMonarchId: null,
        transportedThisTurn: false,
        madeSiegeAttackThisTurn: false,
        cannotActUntilRound: null,
        location: {
          kind: 'hex',
          col: targetCoord.col,
          row: targetCoord.row,
          insideCastle,
        },
      };
      placedNames.push(unit.name);
      deployedAny = true;
    }

    if (placedNames.length > 0) {
      const remainingCount = reserveRegulars.length - placedNames.length;
      const factionName = catalog.factions.get(faction.id)?.name ?? faction.id;
      logs.push({
        id: nextLogId++,
        round: state.round,
        playerId,
        stage: 'rollEvents',
        message: `Incompetent Mobilization (${factionName}): deployed ${placedNames.join(', ')} (${remainingCount} remaining in reserve).`,
        ruleRef: '14.4',
      });
    }
  }

  if (!deployedAny) return state;
  return {
    ...state,
    counters: nextCounters,
    log: [...state.log, ...logs],
    nextLogId,
  };
}

/**
 * Rule 12.6.5: Grants 1 movement phase of grace to a former controller whose non-native units
 * are inside a newly deactivated kingdom's territory when it leaves their alliance.
 */
export function grantDeactivationGraceIfOccupied(
  state: Pick<GameState, 'counters' | 'factions' | 'players'>,
  catalog: ReferenceCatalog,
  factionId: FactionId,
  formerControllerId: PlayerId | null,
): readonly PlayerId[] {
  const existing = state.factions[factionId]?.deactivationGracePlayerIds ?? [];
  if (!formerControllerId || state.players[formerControllerId]?.eliminated) {
    return existing;
  }
  const occupiesTerritory = Object.values(state.counters).some((c) => {
    if (
      c.ownerPlayerId !== formerControllerId ||
      c.type === 'ambassador' ||
      c.factionId === factionId ||
      c.location.kind !== 'hex'
    ) {
      return false;
    }
    const hex = getHex(catalog.map, c.location.col, c.location.row);
    return hex?.kingdom === factionId;
  });
  if (!occupiesTerritory) return existing;
  return existing.includes(formerControllerId) ? existing : [...existing, formerControllerId];
}

/**
 * Rule 12.6.5: Evaluates expired deactivation grace periods when `playerId` finishes Step E (Movement).
 * Any deactivated kingdom still occupied by `playerId`'s units applies a -1 diplomatic penalty.
 */
export function evaluateExpiredDeactivationGracePeriods(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
): GameState {
  const nextFactions = { ...state.factions };
  const logs: GameState['log'][number][] = [];
  let nextLogId = state.nextLogId;
  let changed = false;

  for (const faction of Object.values(state.factions)) {
    const graceList = faction.deactivationGracePlayerIds ?? [];
    if (!graceList.includes(playerId)) continue;

    changed = true;
    const remainingGrace = graceList.filter((pid) => pid !== playerId);
    let updatedFaction: FactionState = {
      ...faction,
      deactivationGracePlayerIds: remainingGrace,
    };

    if (faction.status === 'neutral' || faction.status === 'confused') {
      const stillInside = Object.values(state.counters).some((c) => {
        if (
          c.ownerPlayerId !== playerId ||
          c.type === 'ambassador' ||
          c.factionId === faction.id ||
          c.location.kind !== 'hex'
        ) {
          return false;
        }
        const hex = getHex(catalog.map, c.location.col, c.location.row);
        return hex?.kingdom === faction.id;
      });

      const factionName = catalog.factions.get(faction.id)?.name ?? faction.id;
      const playerName = state.players[playerId]?.name ?? playerId;

      if (stillInside) {
        const existingPen = faction.diplomaticPenalties[playerId] ?? 0;
        const wasConfused = faction.status === 'confused';
        updatedFaction = {
          ...updatedFaction,
          status: wasConfused ? 'neutral' : faction.status,
          confusionUntilRound: wasConfused ? null : faction.confusionUntilRound,
          diplomaticPenalties: {
            ...faction.diplomaticPenalties,
            [playerId]: Math.max(1, existingPen),
          },
        };
        logs.push({
          id: nextLogId++,
          round: state.round,
          playerId,
          stage: 'movement',
          message: `${playerName} failed to evacuate ${factionName} during the deactivation grace period (-1 diplomatic penalty${wasConfused ? ', new monarch crowned' : ''}).`,
          ruleRef: '12.6.5',
        });
      } else {
        logs.push({
          id: nextLogId++,
          round: state.round,
          playerId,
          stage: 'movement',
          message: `${playerName} evacuated ${factionName} before the deactivation grace period expired (no diplomatic penalty).`,
          ruleRef: '12.6.5',
        });
      }
    }

    nextFactions[faction.id] = updatedFaction;
  }

  if (!changed) return state;
  return {
    ...state,
    factions: nextFactions,
    log: [...state.log, ...logs],
    nextLogId,
  };
}

/**
 * Marks a player's ambassador as killed and scheduled to return after 2 full game turns.
 */
export function markAmbassadorKilled(
  state: GameState,
  playerId: PlayerId,
  recoveryRound: number,
): GameState {
  const player = state.players[playerId];
  if (!player) return state;
  const home = state.factions[player.homeFactionId];
  if (!home) return state;

  const amb = Object.values(state.counters).find(
    (c) => c.type === 'ambassador' && c.factionId === player.homeFactionId,
  );
  const nextCounters = amb
    ? {
        ...state.counters,
        [amb.id]: {
          ...amb,
          ownerPlayerId: playerId,
          location: {
            kind: 'scheduledReturn' as const,
            returnRound: recoveryRound,
            returnPlayerId: playerId,
          },
        },
      }
    : state.counters;

  return {
    ...state,
    factions: {
      ...state.factions,
      [player.homeFactionId]: {
        ...home,
        ambassadorRecoveryRound: recoveryRound,
      },
    },
    counters: nextCounters,
  };
}

/**
 * Rule 12.1.4-12.1.5: Places a returning ambassador at the player's royal castle;
 * if enemy-occupied or under siege, falls back to the player monarch's hex, or holds off-map.
 */
export function placeReturningAmbassador(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
): { readonly state: GameState; readonly note: string } {
  const player = state.players[playerId];
  if (!player || player.eliminated) return { state, note: '' };
  const amb = Object.values(state.counters).find(
    (c) => c.type === 'ambassador' && c.factionId === player.homeFactionId,
  );
  if (!amb) return { state, note: '' };

  const royalCastle = Object.values(state.castles).find(
    (cas) => cas.originalFactionId === player.homeFactionId && cas.isRoyal,
  );

  const primaryBlocked = royalCastle
    ? Boolean(state.activeSieges[royalCastle.id]) ||
      royalCastle.controlledByPlayerId !== playerId ||
      hasEnemyCombatUnitAtHex(state, playerId, royalCastle)
    : !amb.startingHex || hasEnemyCombatUnitAtHex(state, playerId, amb.startingHex);

  if (!primaryBlocked) {
    const dest = royalCastle
      ? { col: royalCastle.col, row: royalCastle.row, insideCastle: !royalCastle.plundered }
      : { col: amb.startingHex!.col, row: amb.startingHex!.row, insideCastle: false };
    return {
      state: {
        ...state,
        counters: {
          ...state.counters,
          [amb.id]: {
            ...amb,
            ownerPlayerId: playerId,
            location: { kind: 'hex', ...dest },
          },
        },
      },
      note: '',
    };
  }

  // Fallback 1: player monarch's current hex (if not at the blocked royal castle or inside an active siege)
  const monarch = Object.values(state.counters).find(
    (c) => c.type === 'monarch' && c.factionId === player.homeFactionId,
  );
  if (monarch && monarch.location.kind === 'hex') {
    const atBlockedRoyal = Boolean(
      royalCastle &&
        monarch.location.col === royalCastle.col &&
        monarch.location.row === royalCastle.row,
    );
    const monarchHex = getHex(catalog.map, monarch.location.col, monarch.location.row);
    const insideBesiegedCastle = Boolean(
      monarchHex?.cityId && state.activeSieges[monarchHex.cityId] && monarch.location.insideCastle,
    );
    const hasEnemyAtMonarch = hasEnemyCombatUnitAtHex(state, playerId, monarch.location);
    if (!atBlockedRoyal && !insideBesiegedCastle && !hasEnemyAtMonarch) {
      return {
        state: {
          ...state,
          counters: {
            ...state.counters,
            [amb.id]: {
              ...amb,
              ownerPlayerId: playerId,
              location: {
                kind: 'hex',
                col: monarch.location.col,
                row: monarch.location.row,
                insideCastle: monarch.location.insideCastle,
              },
            },
          },
        },
        note: `royal castle blocked — ambassador returned to ${monarch.name} at (${monarch.location.col}, ${monarch.location.row})`,
      };
    }
  }

  // Fallback 2: held off-map in reserve while remaining available for diplomacy
  return {
    state: {
      ...state,
      counters: {
        ...state.counters,
        [amb.id]: {
          ...amb,
          ownerPlayerId: playerId,
          location: { kind: 'reserve' },
        },
      },
    },
    note: 'royal castle blocked and monarch unavailable — ambassador held off map',
  };
}

export function isAmbassadorAvailable(state: GameState, playerId: PlayerId): boolean {
  const player = state.players[playerId];
  if (!player || player.eliminated) return false;
  const home = state.factions[player.homeFactionId];
  if (!home) return false;
  if (home.ambassadorRecoveryRound !== null && state.round < home.ambassadorRecoveryRound) {
    return false;
  }
  return true;
}

export function isBanishedFromFaction(
  state: GameState,
  playerId: PlayerId,
  factionId: FactionId,
): boolean {
  const f = state.factions[factionId];
  if (!f) return true;
  if (f.permanentlyBanishedPlayerIds.includes(playerId)) return true;
  const until = f.banishedUntilRound[playerId];
  return until !== undefined && state.round < until;
}

export function skipDiplomacy(state: GameState, playerId: PlayerId): DomainResult<GameState> {
  if (state.phase !== 'playing' || state.stage !== 'diplomacy') {
    return fail('Can only skip diplomacy during Step C (Conduct Diplomacy).', '7.2.4');
  }
  if (state.pendingDecisions.length > 0) {
    return fail('Resolve the pending decision first.', '7.2.4');
  }
  if (getActivePlayerId(state) !== playerId) {
    return fail('Only the active player may act during diplomacy.', '7.2.4');
  }
  if (state.turnState.diplomacyDone) {
    return fail('Diplomacy has already been completed this turn.', '7.2.4');
  }

  const player = state.players[playerId]!;
  return ok({
    ...state,
    revision: state.revision + 1,
    turnState: { ...state.turnState, diplomacyDone: true },
    log: [
      ...state.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId,
        stage: 'diplomacy',
        message: `${player.name} skipped diplomatic action.`,
        ruleRef: '7.2.4',
      },
    ],
    nextLogId: state.nextLogId + 1,
  });
}

export function attemptDiplomacy(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  fn: DiplomacyFunctionKind,
  targetFactionId?: FactionId,
  targetPlayerId?: PlayerId,
  cardId?: CardId,
): DomainResult<GameState> {
  if (state.phase !== 'playing' || state.stage !== 'diplomacy') {
    return fail('Diplomacy can only be conducted during Step C (Conduct Diplomacy).', '7.2.4');
  }
  if (state.pendingDecisions.length > 0) {
    return fail('Resolve the pending decision first.', '12.1');
  }
  if (getActivePlayerId(state) !== playerId) {
    return fail('Only the active player may conduct diplomacy.', '12.1');
  }
  if (state.turnState.diplomacyDone) {
    return fail('Your ambassador has already performed a diplomatic function this turn.', '7.2.4');
  }
  if (!isAmbassadorAvailable(state, playerId)) {
    return fail('Your ambassador is currently recovering and cannot conduct diplomacy.', '12.4.3');
  }

  const player = state.players[playerId]!;

  // Ambassador Duel (Rule 12.3.4)
  if (fn === 'duel') {
    if (cardId) {
      return fail('Diplomacy cards may not be played in an ambassador duel.', '12.3.4.3');
    }
    if (!targetPlayerId || targetPlayerId === playerId) {
      return fail('Choose an enemy player to duel.', '12.3.4');
    }
    const enemy = state.players[targetPlayerId];
    if (!enemy || enemy.eliminated) {
      return fail('Target player is invalid or eliminated.', '12.3.4');
    }
    if (!isAmbassadorAvailable(state, targetPlayerId)) {
      return fail('Enemy ambassador is not currently available to duel.', '12.3.4');
    }
    if (player.duelledPlayerIds.includes(targetPlayerId)) {
      return fail('These ambassadors have already duelled once this game.', '12.3.4.1');
    }

    const r1 = rollDie(state.rng, 6);
    const r2 = rollDie(r1.rng, 6);
    const recoveryRound = state.round + 3; // Rule 12.4.4: available on 3rd game turn after death

    let duelState: GameState = {
      ...state,
      revision: state.revision + 1,
      rng: r2.rng,
      players: {
        ...state.players,
        [playerId]: { ...player, duelledPlayerIds: [...player.duelledPlayerIds, targetPlayerId] },
        [targetPlayerId]: { ...enemy, duelledPlayerIds: [...enemy.duelledPlayerIds, playerId] },
      },
      turnState: { ...state.turnState, diplomacyDone: true },
    };

    let outcomeText = '';
    if (r1.value > r2.value) {
      duelState = markAmbassadorKilled(duelState, targetPlayerId, recoveryRound);
      const ret = placeReturningAmbassador(duelState, catalog, playerId);
      duelState = ret.state;
      outcomeText = `${player.name} (${r1.value}) slew ${enemy.name}'s ambassador (${r2.value})!${ret.note ? ` (${ret.note})` : ''}`;
    } else if (r2.value > r1.value) {
      duelState = markAmbassadorKilled(duelState, playerId, recoveryRound);
      outcomeText = `${enemy.name} (${r2.value}) slew ${player.name}'s ambassador (${r1.value})!`;
    } else {
      duelState = markAmbassadorKilled(duelState, playerId, recoveryRound);
      duelState = markAmbassadorKilled(duelState, targetPlayerId, recoveryRound);
      outcomeText = `Tie (${r1.value} vs ${r2.value}) — both ambassadors perished!`;
    }

    return ok({
      ...duelState,
      log: [
        ...duelState.log,
        {
          id: duelState.nextLogId,
          round: duelState.round,
          playerId,
          stage: 'diplomacy',
          message: `Ambassador Duel: ${outcomeText}`,
          ruleRef: '12.3.4',
        },
      ],
      nextLogId: duelState.nextLogId + 1,
    });
  }

  // Remaining functions target a non-player kingdom
  if (!targetFactionId) {
    return fail('Select a target non-player kingdom.', '12.1.1');
  }
  const targetFaction = state.factions[targetFactionId];
  if (!targetFaction) {
    return fail(`Unknown faction "${targetFactionId}".`, '12.1.1');
  }
  if (targetFaction.status === 'player') {
    return fail('Diplomacy is not allowed with player monarchs.', '12.1.1');
  }
  if (targetFaction.status === 'confused') {
    return fail('No ambassador may work in a kingdom currently in confusion.', '28.1.3.5');
  }
  if (
    targetFaction.forcedPeaceUntilRound !== undefined &&
    targetFaction.forcedPeaceUntilRound !== null &&
    state.round < targetFaction.forcedPeaceUntilRound
  ) {
    return fail('No ambassador may work in a kingdom under Forced Peace.', '17.13.9.2');
  }
  if (isBanishedFromFaction(state, playerId, targetFactionId)) {
    return fail('Your ambassador is currently banished from that kingdom.', '12.5.4');
  }

  const targetDef = catalog.factions.get(targetFactionId)!;

  // Assassination (Rule 12.3.3)
  if (fn === 'assassinate') {
    if (cardId) {
      return fail('Diplomacy cards may not be played on an assassination attempt.', '12.3.3.3');
    }
    if (player.usedAssassination) {
      return fail('Each player monarch may attempt assassination only once per game.', '12.3.3.1');
    }
    if (targetFaction.status !== 'allied' || targetFaction.controllerPlayerId === playerId) {
      return fail('Assassination may only target an enemy-allied non-player monarch.', '12.3.3');
    }

    const rAtt = rollDie(state.rng, 6);
    const rDef = rollDie(rAtt.rng, 6);
    let assnState: GameState = {
      ...state,
      revision: state.revision + 1,
      rng: rDef.rng,
      players: {
        ...state.players,
        [playerId]: { ...player, usedAssassination: true },
      },
      turnState: {
        ...state.turnState,
        diplomacyDone: true,
      },
    };
    let msg = '';

    if (rAtt.value > rDef.value) {
      // Monarch killed -> kingdom deactivates (no VP per Rule 12.3.3.5 / 29.4.1)
      const gracePlayers = grantDeactivationGraceIfOccupied(
        assnState,
        catalog,
        targetFactionId,
        targetFaction.controllerPlayerId,
      );
      assnState = {
        ...assnState,
        factions: {
          ...assnState.factions,
          [targetFactionId]: {
            ...targetFaction,
            status: 'neutral',
            controllerPlayerId: null,
            personalityRevealed: true,
            deactivationGracePlayerIds: gracePlayers,
          },
        },
        turnState: {
          ...assnState.turnState,
          deactivatedFactionIds: [...assnState.turnState.deactivatedFactionIds, targetFactionId],
        },
      };
      const ret = placeReturningAmbassador(assnState, catalog, playerId);
      assnState = ret.state;
      msg = `${player.name} assassinated ${targetDef.name}'s monarch (${rAtt.value} vs ${rDef.value})! ${targetDef.name} deactivates (0 VP).${ret.note ? ` (${ret.note})` : ''}`;
    } else if (rDef.value > rAtt.value) {
      assnState = markAmbassadorKilled(assnState, playerId, state.round + 3);
      assnState = {
        ...assnState,
        factions: {
          ...assnState.factions,
          [targetFactionId]: {
            ...targetFaction,
            permanentlyBanishedPlayerIds: [...targetFaction.permanentlyBanishedPlayerIds, playerId],
          },
        },
      };
      msg = `Assassination of ${targetDef.name} failed (${rAtt.value} vs ${rDef.value})! ${player.name}'s ambassador was killed and permanently banished from ${targetDef.name}.`;
    } else {
      assnState = {
        ...assnState,
        factions: {
          ...assnState.factions,
          [targetFactionId]: {
            ...targetFaction,
            permanentlyBanishedPlayerIds: [...targetFaction.permanentlyBanishedPlayerIds, playerId],
          },
        },
      };
      const ret = placeReturningAmbassador(assnState, catalog, playerId);
      assnState = ret.state;
      msg = `Assassination of ${targetDef.name} tied (${rAtt.value} vs ${rDef.value}) — no deaths, ambassador banished.${ret.note ? ` (${ret.note})` : ''}`;
    }

    return ok({
      ...assnState,
      log: [
        ...assnState.log,
        {
          id: assnState.nextLogId,
          round: assnState.round,
          playerId,
          stage: 'diplomacy',
          message: msg,
          ruleRef: '12.3.3',
        },
      ],
      nextLogId: assnState.nextLogId + 1,
    });
  }

  // Activate Neutral (Rule 12.3.1) or Deactivate Enemy Ally (Rule 12.3.2)
  if (fn === 'activate' && targetFaction.status !== 'neutral') {
    return fail(`${targetDef.name} is not a neutral non-player kingdom.`, '12.3.1');
  }
  if (
    fn === 'deactivate' &&
    (targetFaction.status !== 'allied' || targetFaction.controllerPlayerId === playerId)
  ) {
    return fail(`${targetDef.name} is not an enemy-allied kingdom.`, '12.3.2');
  }

  let playedCard = null;
  let nextHand = player.hand;
  let nextDiscard = state.diplomacyDiscard;

  if (cardId !== undefined) {
    if (!player.hand.includes(cardId)) {
      return fail('You do not hold that diplomacy card in your hand.', '13.4');
    }
    playedCard = catalog.diplomacyById.get(cardId) ?? null;
    if (!playedCard) {
      return fail(`Unknown diplomacy card "${cardId}".`, '13.3');
    }
    nextHand = player.hand.filter((id) => id !== cardId);
    nextDiscard = [...state.diplomacyDiscard, cardId];
  }

  const threshold = fn === 'activate' ? 6 : 7;
  const mod = evaluateDiplomacyModifiers(state, playerId, targetFaction, fn, playedCard);

  // Personality card is ALWAYS revealed aloud when an ambassador visits (Rule 12.3.1.2.1 / 14.3)
  const personalityCard =
    targetFaction.personalityCardId !== null
      ? catalog.personalityById.get(targetFaction.personalityCardId)
      : undefined;
  const personalityLabel = personalityCard ? personalityCard.name : 'Unknown';

  if (mod.blockedReason) {
    const blockedBase: GameState = {
      ...state,
      revision: state.revision + 1,
      players: {
        ...state.players,
        [playerId]: { ...player, hand: nextHand },
      },
      factions: {
        ...state.factions,
        [targetFactionId]: { ...targetFaction, personalityRevealed: true },
      },
      diplomacyDiscard: nextDiscard,
      turnState: { ...state.turnState, diplomacyDone: true },
    };
    const ret = placeReturningAmbassador(blockedBase, catalog, playerId);
    return ok({
      ...ret.state,
      log: [
        ...ret.state.log,
        {
          id: ret.state.nextLogId,
          round: ret.state.round,
          playerId,
          stage: 'diplomacy',
          message: `${player.name} visited ${targetDef.name} (${personalityLabel}): ${mod.blockedReason}${ret.note ? ` (${ret.note})` : ''}`,
          ruleRef: '14.3',
        },
      ],
      nextLogId: ret.state.nextLogId + 1,
    });
  }

  // Rule 12.2.4: automatic success if modifiers guarantee threshold on a 1
  const autoSuccess = 1 + mod.totalModifier >= threshold;
  let rng = state.rng;
  let dieRoll: number | null = null;
  let succeeded = autoSuccess;

  if (!autoSuccess) {
    const roll = rollDie(rng, 6);
    rng = roll.rng;
    dieRoll = roll.value;
    succeeded = roll.value + mod.totalModifier >= threshold;
  }

  let nextState: GameState = {
    ...state,
    revision: state.revision + 1,
    rng,
    players: {
      ...state.players,
      [playerId]: { ...player, hand: nextHand },
    },
    factions: {
      ...state.factions,
      [targetFactionId]: { ...targetFaction, personalityRevealed: true },
    },
    diplomacyDiscard: nextDiscard,
    turnState: { ...state.turnState, diplomacyDone: true },
  };

  const fmtMod = (n: number) => `${n >= 0 ? '+' : ''}${n}`;
  const breakdownDesc = `[card ${fmtMod(mod.cardModifier)}, personality ${fmtMod(mod.personalityModifier)}, penalty ${fmtMod(mod.penaltyModifier)} = ${fmtMod(mod.totalModifier)}]`;
  const rollDesc = autoSuccess
    ? `auto-success ${breakdownDesc} vs ${threshold}+`
    : `rolled ${dieRoll} ${fmtMod(mod.totalModifier)} = ${dieRoll! + mod.totalModifier} vs ${threshold}+ ${breakdownDesc}`;
  const cardDesc = playedCard ? ` with ${playedCard.name}` : '';

  if (succeeded) {
    if (fn === 'activate') {
      const cured =
        targetFaction.personalityCardId === PERSONALITY_IDS.CURSED &&
        targetFaction.curedByPlayerId === null &&
        playedCard?.kind === 'white_magic';
      nextState = activateFactionForPlayer(
        nextState,
        catalog,
        targetFactionId,
        playerId,
        false,
        playedCard?.kind === 'blackmail',
        cured,
      );
      const ret = placeReturningAmbassador(nextState, catalog, playerId);
      return ok({
        ...ret.state,
        log: [
          ...ret.state.log,
          {
            id: state.nextLogId,
            round: state.round,
            playerId,
            stage: 'diplomacy',
            message: `${player.name} activated ${targetDef.name} (${personalityLabel})${cardDesc} — ${rollDesc}! Forces deployed (active next round).${ret.note ? ` (${ret.note})` : ''}`,
            ruleRef: '12.3.1',
          },
        ],
        nextLogId: state.nextLogId + 1,
      });
    } else {
      // Deactivate enemy ally (Rule 12.3.2), or switch immediately if Treacherous (#12)
      if (targetFaction.personalityCardId === PERSONALITY_IDS.TREACHEROUS) {
        const switchedCounters: Record<CounterId, Counter> = { ...nextState.counters };
        const switchedHexKeys = new Set<string>();

        for (const c of Object.values(switchedCounters)) {
          if (c.factionId !== targetFactionId || c.location.kind !== 'hex') continue;
          switchedHexKeys.add(`${c.location.col},${c.location.row}`);
          switchedCounters[c.id] = {
            ...c,
            ownerPlayerId: playerId,
            cannotActUntilRound: state.round + 1,
          };
        }

        for (const c of Object.values(switchedCounters)) {
          if (c.location.kind !== 'aboardFleet') continue;
          const parentFleet = switchedCounters[c.location.fleetId];
          if (c.factionId === targetFactionId) {
            if (parentFleet && parentFleet.location.kind === 'hex' && parentFleet.ownerPlayerId === playerId) {
              switchedCounters[c.id] = {
                ...c,
                ownerPlayerId: playerId,
                cannotActUntilRound: state.round + 1,
              };
            } else {
              switchedCounters[c.id] = {
                ...c,
                ownerPlayerId: null,
                location: { kind: 'reserve' },
                cannotActUntilRound: null,
              };
            }
          } else if (
            !parentFleet ||
            parentFleet.location.kind !== 'hex' ||
            parentFleet.ownerPlayerId !== c.ownerPlayerId
          ) {
            const fleetCoord =
              parentFleet?.location.kind === 'hex'
                ? { col: parentFleet.location.col, row: parentFleet.location.row }
                : null;
            switchedCounters[c.id] = evacuateOrphanedPassenger(
              nextState,
              catalog,
              switchedCounters,
              c,
              fleetCoord,
            );
          }
        }

        // Resolve any co-location or allied-stacking conflicts created by switching sides in place
        for (const hKey of switchedHexKeys) {
          const [cs, rs] = hKey.split(',');
          const coord: HexCoord = { col: Number(cs), row: Number(rs) };
          const nonTargetCounters: Record<CounterId, Counter> = {};
          for (const [id, c] of Object.entries(switchedCounters)) {
            if (c.factionId !== targetFactionId) nonTargetCounters[id] = c;
          }
          if (!hasDeploymentConflictAtHex(nonTargetCounters, playerId, targetFactionId, coord)) {
            continue;
          }
          const trapped = Object.values(switchedCounters).filter(
            (c) =>
              c.factionId === targetFactionId &&
              c.location.kind === 'hex' &&
              c.location.col === coord.col &&
              c.location.row === coord.row,
          );
          for (const unit of trapped) {
            const originHex = getHex(catalog.map, coord.col, coord.row);
            const alt = getNeighborCoords(catalog.map, coord.col, coord.row).find((n) => {
              const nbHex = getHex(catalog.map, n.col, n.row);
              if (!nbHex || !originHex) return false;
              const terrainOk =
                unit.type === 'ambassador'
                  ? isLandPassableHex(nbHex)
                  : canUnitRetreatAcrossHexside(
                      catalog.map,
                      nextState,
                      unit.type,
                      originHex,
                      nbHex,
                      playerId,
                    );
              return terrainOk && !hasDeploymentConflictAtHex(switchedCounters, playerId, targetFactionId, n);
            });
            if (alt) {
              const altHex = getHex(catalog.map, alt.col, alt.row);
              const altCastle = altHex?.cityId ? nextState.castles[altHex.cityId] : undefined;
              const insideCastle = Boolean(
                altCastle && !altCastle.plundered && altCastle.controlledByPlayerId === playerId,
              );
              switchedCounters[unit.id] = {
                ...unit,
                location: { kind: 'hex', col: alt.col, row: alt.row, insideCastle },
              };
            } else if (
              unit.startingHex &&
              !hasDeploymentConflictAtHex(switchedCounters, playerId, targetFactionId, unit.startingHex)
            ) {
              const startHexData = getHex(catalog.map, unit.startingHex.col, unit.startingHex.row);
              switchedCounters[unit.id] = {
                ...unit,
                location: {
                  kind: 'hex',
                  col: unit.startingHex.col,
                  row: unit.startingHex.row,
                  insideCastle: Boolean(startHexData && isCastleHex(startHexData)),
                },
              };
            } else {
              switchedCounters[unit.id] = {
                ...unit,
                ownerPlayerId: null,
                location: { kind: 'reserve' },
                cannotActUntilRound: null,
              };
            }
          }
        }

        const nextCastles = { ...nextState.castles };
        const changedCastleIds = new Set<string>();
        for (const castle of Object.values(nextCastles)) {
          if (castle.originalFactionId === targetFactionId && !castle.plundered) {
            const occupiedByOther = Object.values(switchedCounters).some(
              (c) =>
                c.location.kind === 'hex' &&
                c.location.col === castle.col &&
                c.location.row === castle.row &&
                c.ownerPlayerId !== null &&
                c.ownerPlayerId !== playerId &&
                (c.type === 'army' || c.type === 'fleet'),
            );
            if (!occupiedByOther) {
              nextCastles[castle.id] = { ...castle, controlledByPlayerId: playerId };
              changedCastleIds.add(castle.id);
            }
          }
        }

        nextState = {
          ...nextState,
          counters: switchedCounters,
          castles: nextCastles,
          factions: {
            ...nextState.factions,
            [targetFactionId]: {
              ...nextState.factions[targetFactionId]!,
              status: 'allied',
              controllerPlayerId: playerId,
              deactivationGracePlayerIds: [],
            },
          },
        };

        // Rule 28.3.5.2: Prisoners held inside transferred castles by the former controller are released
        for (const c of Object.values(nextState.counters)) {
          if (
            c.location.kind === 'prison' &&
            changedCastleIds.has(c.location.castleId) &&
            c.location.captorPlayerId !== playerId
          ) {
            const rel = releasePrisonerMonarch(nextState, catalog, c.id, `${targetDef.name} switched sides`);
            nextState = rel.state;
          }
        }
        const ret = placeReturningAmbassador(nextState, catalog, playerId);
        return ok({
          ...ret.state,
          log: [
            ...ret.state.log,
            {
              id: state.nextLogId,
              round: state.round,
              playerId,
              stage: 'diplomacy',
              message: `${player.name} deactivated Treacherous ${targetDef.name}${cardDesc} — ${rollDesc}! ${targetDef.name} immediately switched to ${player.name}'s alliance!${ret.note ? ` (${ret.note})` : ''}`,
              ruleRef: '14.4',
            },
          ],
          nextLogId: state.nextLogId + 1,
        });
      }

      // Normal deactivation: forces stay to defend until end of current player turn (Rule 12.3.2.5.2)
      const gracePlayers = grantDeactivationGraceIfOccupied(
        nextState,
        catalog,
        targetFactionId,
        targetFaction.controllerPlayerId,
      );
      nextState = {
        ...nextState,
        factions: {
          ...nextState.factions,
          [targetFactionId]: {
            ...nextState.factions[targetFactionId]!,
            status: 'neutral',
            controllerPlayerId: null,
            deactivationGracePlayerIds: gracePlayers,
          },
        },
        turnState: {
          ...nextState.turnState,
          deactivatedFactionIds: [...nextState.turnState.deactivatedFactionIds, targetFactionId],
        },
      };
      const ret = placeReturningAmbassador(nextState, catalog, playerId);

      return ok({
        ...ret.state,
        log: [
          ...ret.state.log,
          {
            id: state.nextLogId,
            round: state.round,
            playerId,
            stage: 'diplomacy',
            message: `${player.name} deactivated ${targetDef.name} (${personalityLabel})${cardDesc} — ${rollDesc}! Forces withdraw at end of turn.${ret.note ? ` (${ret.note})` : ''}`,
            ruleRef: '12.3.2',
          },
        ],
        nextLogId: state.nextLogId + 1,
      });
    }
  }

  // Diplomacy failed: apply banishment / Mad execution consequences (Rule 12.5)
  const consequence = evaluateDiplomacyFailureConsequence(targetFaction, playedCard);
  const updatedFactions = { ...nextState.factions };
  const notes: string[] = [];

  if (consequence.banishTurns > 0) {
    const existingUntil = targetFaction.banishedUntilRound[playerId] ?? state.round;
    const newUntil = Math.max(existingUntil, state.round) + consequence.banishTurns;
    updatedFactions[targetFactionId] = {
      ...updatedFactions[targetFactionId]!,
      banishedUntilRound: {
        ...updatedFactions[targetFactionId]!.banishedUntilRound,
        [playerId]: newUntil,
      },
    };
    notes.push(`banished for ${consequence.banishTurns} turns`);
  }

  nextState = {
    ...nextState,
    factions: updatedFactions,
  };

  if (consequence.executeAmbassador) {
    nextState = markAmbassadorKilled(nextState, playerId, state.round + 3);
    notes.push('ambassador executed by Mad monarch (2-turn recovery)');
  } else {
    const ret = placeReturningAmbassador(nextState, catalog, playerId);
    nextState = ret.state;
    if (ret.note) notes.push(ret.note);
  }

  return ok({
    ...nextState,
    log: [
      ...nextState.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId,
        stage: 'diplomacy',
        message: `${player.name} failed to ${fn} ${targetDef.name} (${personalityLabel})${cardDesc} — ${rollDesc}${notes.length > 0 ? ` (${notes.join('; ')})` : ''}.`,
        ruleRef: '12.2',
      },
    ],
    nextLogId: state.nextLogId + 1,
  });
}

/**
 * Releases a captured monarch back to their active kingdom or reserve (Rule 28.3.5).
 */
export function releasePrisonerMonarch(
  state: GameState,
  catalog: ReferenceCatalog,
  monarchId: CounterId,
  reason: string,
): { readonly state: GameState; readonly note: string } {
  void catalog;
  const monarch = state.counters[monarchId];
  if (!monarch || monarch.type !== 'monarch' || monarch.factionId === 'mercenary') {
    return { state, note: '' };
  }

  const faction = state.factions[monarch.factionId];
  if (!faction || (faction.status !== 'allied' && faction.status !== 'player') || !faction.controllerPlayerId) {
    return {
      state: {
        ...state,
        counters: {
          ...state.counters,
          [monarchId]: {
            ...monarch,
            ownerPlayerId: null,
            location: { kind: 'reserve' },
          },
        },
      },
      note: `${monarch.name} released to reserve (${reason}).`,
    };
  }

  const ownerId = faction.controllerPlayerId;
  const castles = Object.values(state.castles);
  const royalHome = castles.find(
    (c) =>
      c.originalFactionId === faction.id &&
      c.isRoyal &&
      c.controlledByPlayerId === ownerId &&
      !c.plundered &&
      !hasDeploymentConflictAtHex(state.counters, ownerId, faction.id, { col: c.col, row: c.row }),
  );
  const anyFriendlyCastle =
    royalHome ??
    castles.find(
      (c) =>
        c.controlledByPlayerId === ownerId &&
        !c.plundered &&
        !hasDeploymentConflictAtHex(state.counters, ownerId, faction.id, { col: c.col, row: c.row }),
    );

  if (anyFriendlyCastle) {
    return {
      state: {
        ...state,
        counters: {
          ...state.counters,
          [monarchId]: {
            ...monarch,
            ownerPlayerId: ownerId,
            location: {
              kind: 'hex',
              col: anyFriendlyCastle.col,
              row: anyFriendlyCastle.row,
              insideCastle: true,
            },
          },
        },
      },
      note: `${monarch.name} released to ${anyFriendlyCastle.name} (${reason}).`,
    };
  }

  const friendlyUnit = Object.values(state.counters).find(
    (c) =>
      c.factionId === faction.id &&
      c.id !== monarchId &&
      c.location.kind === 'hex' &&
      !hasDeploymentConflictAtHex(state.counters, ownerId, faction.id, {
        col: c.location.col,
        row: c.location.row,
      }),
  );

  if (friendlyUnit && friendlyUnit.location.kind === 'hex') {
    return {
      state: {
        ...state,
        counters: {
          ...state.counters,
          [monarchId]: {
            ...monarch,
            ownerPlayerId: ownerId,
            location: {
              kind: 'hex',
              col: friendlyUnit.location.col,
              row: friendlyUnit.location.row,
              insideCastle: false,
            },
          },
        },
      },
      note: `${monarch.name} released to friendly field force (${reason}).`,
    };
  }

  return {
    state: {
      ...state,
      counters: {
        ...state.counters,
        [monarchId]: {
          ...monarch,
          ownerPlayerId: ownerId,
          location: { kind: 'reserve' },
        },
      },
    },
    note: `${monarch.name} released to reserve (${reason}).`,
  };
}

function performPrisonerExecution(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  monarchId: CounterId,
  ruleRef: string,
): GameState {
  const monarch = state.counters[monarchId]!;
  const factionId = monarch.factionId;
  const faction = factionId !== 'mercenary' ? state.factions[factionId] : undefined;
  let rng = state.rng;

  const nextCounters: Record<CounterId, Counter> = {
    ...state.counters,
    [monarchId]: {
      ...monarch,
      ownerPlayerId: null,
      location: { kind: 'eliminated' },
    },
  };

  const nextFactions: Record<FactionId, FactionState> = { ...state.factions };
  let nextDeactivated = [...state.turnState.deactivatedFactionIds];

  if (monarch.factionId !== 'mercenary' && faction && faction.status === 'allied') {
    const fId = monarch.factionId;
    const confRoll = rollDie(rng, 6);
    rng = confRoll.rng;
    const gracePlayers = grantDeactivationGraceIfOccupied(
      { ...state, counters: nextCounters, factions: nextFactions },
      catalog,
      fId,
      faction.controllerPlayerId,
    );
    nextFactions[fId] = {
      ...faction,
      status: 'confused',
      controllerPlayerId: null,
      confusionUntilRound: state.round + confRoll.value,
      deactivationGracePlayerIds: gracePlayers,
    };
    if (!nextDeactivated.includes(fId)) {
      nextDeactivated = [...nextDeactivated, fId];
    }
  }

  // Rule 28.4.4: Permanent -1 modifier on player's future diplomacy across all non-player kingdoms
  for (const f of Object.values(nextFactions)) {
    if (f.status !== 'player') {
      nextFactions[f.id] = {
        ...f,
        diplomaticPenalties: {
          ...f.diplomaticPenalties,
          [playerId]: (f.diplomaticPenalties[playerId] ?? 0) + 1,
        },
      };
    }
  }

  const player = state.players[playerId]!;
  return {
    ...state,
    revision: state.revision + 1,
    rng,
    counters: nextCounters,
    factions: nextFactions,
    turnState: {
      ...state.turnState,
      deactivatedFactionIds: nextDeactivated,
    },
    log: [
      ...state.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId,
        stage: state.stage,
        message: `${player.name} executed captive ${monarch.name} (0 extra VP; permanent -1 diplomacy penalty across non-player kingdoms).`,
        ruleRef,
      },
    ],
    nextLogId: state.nextLogId + 1,
  };
}

/**
 * Resolves a pending prisoner_capture_choice when captor has no unbesieged prison castle (Rule 28.3.2).
 */
export function resolvePrisonerCaptureChoice(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  execute: boolean,
): DomainResult<GameState> {
  if (state.phase !== 'playing') {
    return fail('Prisoner capture decisions only occur during play.', '28.3.2');
  }
  const decision = state.pendingDecisions[0];
  if (!decision || decision.kind !== 'prisoner_capture_choice' || decision.playerId !== playerId) {
    return fail('No prisoner capture decision is pending for you.', '28.3.2');
  }

  const nextPending = state.pendingDecisions.slice(1);
  const baseState: GameState = { ...state, pendingDecisions: nextPending };

  if (execute) {
    return ok(performPrisonerExecution(baseState, catalog, playerId, decision.monarchId, '28.3.2'));
  }

  const rel = releasePrisonerMonarch(baseState, catalog, decision.monarchId, 'freed by captor');
  const player = state.players[playerId]!;
  return ok({
    ...rel.state,
    revision: rel.state.revision + 1,
    log: [
      ...rel.state.log,
      {
        id: rel.state.nextLogId,
        round: rel.state.round,
        playerId,
        stage: rel.state.stage,
        message: `${player.name} chose to free captive monarch. ${rel.note}`,
        ruleRef: '28.3.2',
      },
    ],
    nextLogId: rel.state.nextLogId + 1,
  });
}

/**
 * Step C: Execute a prisoner monarch currently held by `playerId` (Rule 28.4).
 */
export function executePrisoner(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  monarchId: CounterId,
): DomainResult<GameState> {
  if (state.phase !== 'playing' || state.stage !== 'diplomacy') {
    return fail('Prisoner execution may only be performed during Step C (Diplomacy).', '28.4');
  }
  if (state.pendingDecisions.length > 0) {
    return fail('Resolve the pending decision first.', '28.4');
  }
  if (getActivePlayerId(state) !== playerId) {
    return fail('Only the active player may execute a prisoner.', '28.4');
  }

  const monarch = state.counters[monarchId];
  if (!monarch || monarch.type !== 'monarch' || monarch.location.kind !== 'prison') {
    return fail('Target is not a held prisoner monarch.', '28.4');
  }
  if (monarch.location.captorPlayerId !== playerId) {
    return fail('You are not the captor of that prisoner.', '28.4');
  }

  return ok(performPrisonerExecution(state, catalog, playerId, monarchId, '28.4'));
}

export interface ForcedPeaceTargetInfo {
  readonly factionId: FactionId;
  readonly targetRoll: 5 | 6;
  readonly viaPrisoner: boolean;
  readonly viaRoyalCastle: boolean;
}

/**
 * Lists non-player allied kingdoms eligible for a Forced Peace roll by `playerId` this turn (Rules 17.13, 28.5).
 */
export function listEligibleForcedPeaceTargets(
  state: Pick<GameState, 'factions' | 'counters' | 'castles' | 'activeSieges' | 'turnState' | 'round'>,
  playerId: PlayerId,
): readonly ForcedPeaceTargetInfo[] {
  const results: ForcedPeaceTargetInfo[] = [];

  for (const faction of Object.values(state.factions)) {
    if (
      faction.status !== 'allied' ||
      !faction.controllerPlayerId ||
      faction.controllerPlayerId === playerId
    ) {
      continue;
    }
    if ((state.turnState.forcedPeaceRolledFactionIds ?? []).includes(faction.id)) {
      continue;
    }

    const prisoner = Object.values(state.counters).find(
      (c) =>
        c.type === 'monarch' &&
        c.factionId === faction.id &&
        c.location.kind === 'prison' &&
        c.location.captorPlayerId === playerId,
    );
    const occupiedRoyal = Object.values(state.castles).find(
      (c) =>
        c.originalFactionId === faction.id &&
        c.isRoyal &&
        c.plundered &&
        c.controlledByPlayerId === playerId,
    );

    if (!prisoner && !occupiedRoyal) continue;

    const prisonerTarget: 5 | 6 | null =
      prisoner && prisoner.location.kind === 'prison'
        ? state.activeSieges[prisoner.location.castleId]
          ? 6
          : 5
        : null;
    const royalContested = Boolean(
      occupiedRoyal &&
        occupiedRoyal.occupiedRoyalContestedRound !== undefined &&
        occupiedRoyal.occupiedRoyalContestedRound !== null &&
        occupiedRoyal.occupiedRoyalContestedRound >= state.round - 1,
    );
    const royalTarget: 5 | 6 | null = occupiedRoyal ? (royalContested ? 6 : 5) : null;
    const targetRoll: 5 | 6 = prisonerTarget === 5 || royalTarget === 5 ? 5 : 6;

    results.push({
      factionId: faction.id,
      targetRoll,
      viaPrisoner: Boolean(prisoner),
      viaRoyalCastle: Boolean(occupiedRoyal),
    });
  }

  return results;
}

/**
 * Step C: Attempt Forced Peace on an eligible enemy non-player kingdom (Rules 17.13, 28.5).
 */
export function attemptForcedPeace(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  targetFactionId: FactionId,
): DomainResult<GameState> {
  if (state.phase !== 'playing' || state.stage !== 'diplomacy') {
    return fail('Forced Peace may only be attempted during Step C (Diplomacy).', '17.13');
  }
  if (state.pendingDecisions.length > 0) {
    return fail('Resolve the pending decision first.', '17.13');
  }
  if (getActivePlayerId(state) !== playerId) {
    return fail('Only the active player may attempt Forced Peace.', '17.13');
  }

  const info = listEligibleForcedPeaceTargets(state, playerId).find(
    (t) => t.factionId === targetFactionId,
  );
  if (!info) {
    return fail('Target kingdom is not currently eligible for Forced Peace.', '17.13');
  }

  const faction = state.factions[targetFactionId]!;
  const factionDef = catalog.factions.get(targetFactionId)!;
  const player = state.players[playerId]!;

  const roll = rollDie(state.rng, 6);
  let rng = roll.rng;
  const rolledTargets = [...(state.turnState.forcedPeaceRolledFactionIds ?? []), targetFactionId];

  if (roll.value < info.targetRoll) {
    return ok({
      ...state,
      revision: state.revision + 1,
      rng,
      turnState: {
        ...state.turnState,
        forcedPeaceRolledFactionIds: rolledTargets,
      },
      log: [
        ...state.log,
        {
          id: state.nextLogId,
          round: state.round,
          playerId,
          stage: 'diplomacy',
          message: `${player.name} failed Forced Peace against ${factionDef.name} (rolled ${roll.value}, needed ${info.targetRoll}+).`,
          ruleRef: info.viaPrisoner ? '28.5' : '17.13',
        },
      ],
      nextLogId: state.nextLogId + 1,
    });
  }

  // Succeeded: roll 1d6 duration, deactivate kingdom immediately, withdraw forces & release monarch (Rules 17.13.9, 28.5.4)
  const durRoll = rollDie(rng, 6);
  rng = durRoll.rng;
  const untilRound = state.round + durRoll.value;

  const nextCounters = { ...state.counters };
  for (const c of Object.values(nextCounters)) {
    if (c.factionId === targetFactionId && c.location.kind !== 'eliminated') {
      nextCounters[c.id] = {
        ...c,
        ownerPlayerId: null,
        location: { kind: 'reserve' },
        cannotActUntilRound: null,
        sortiedThisTurn: false,
      };
    }
  }

  const releasedCastleIds = new Set<string>();
  const nextCastles = { ...state.castles };
  for (const castle of Object.values(nextCastles)) {
    if (castle.originalFactionId === targetFactionId && !castle.plundered) {
      nextCastles[castle.id] = { ...castle, controlledByPlayerId: null };
      releasedCastleIds.add(castle.id);
    }
  }

  let nextState: GameState = {
    ...state,
    revision: state.revision + 1,
    rng,
    counters: nextCounters,
    castles: nextCastles,
    factions: {
      ...state.factions,
      [targetFactionId]: {
        ...faction,
        status: 'neutral',
        controllerPlayerId: null,
        confusionUntilRound: null,
        forcedPeaceUntilRound: untilRound,
        personalityRevealed: false,
        deactivationGracePlayerIds: [],
      },
    },
    turnState: {
      ...state.turnState,
      forcedPeaceRolledFactionIds: rolledTargets,
      deactivatedFactionIds: state.turnState.deactivatedFactionIds.filter((id) => id !== targetFactionId),
    },
  };

  for (const c of Object.values(nextState.counters)) {
    if (c.location.kind === 'prison' && releasedCastleIds.has(c.location.castleId)) {
      const rel = releasePrisonerMonarch(nextState, catalog, c.id, `${factionDef.name} entered Forced Peace`);
      nextState = rel.state;
    }
  }

  nextState = reconcileActiveSieges(nextState, catalog);

  return ok({
    ...nextState,
    log: [
      ...nextState.log,
      {
        id: nextState.nextLogId,
        round: nextState.round,
        playerId,
        stage: 'diplomacy',
        message: `${player.name} forced peace on ${factionDef.name} (rolled ${roll.value} vs ${info.targetRoll}+; duration ${durRoll.value} turns, through Round ${untilRound - 1}).`,
        ruleRef: info.viaPrisoner ? '28.5' : '17.13',
      },
    ],
    nextLogId: nextState.nextLogId + 1,
  });
}
