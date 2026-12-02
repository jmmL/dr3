import type {
  CardId,
  Counter,
  CounterId,
  DiplomacyFunctionKind,
  DomainResult,
  FactionId,
  GameState,
  HexCoord,
  PlayerId,
  ReferenceCatalog,
} from '@/engine/types';
import { fail, ok } from '@/engine/types';
import { rollDie, shuffle } from '@/engine/rng';
import { getActivePlayerId } from './turns';
import {
  PERSONALITY_IDS,
  evaluateDiplomacyFailureConsequence,
  evaluateDiplomacyModifiers,
} from './personalities';
import { getHex, getNeighborCoords, isCastleHex } from '@/engine/map/hex-grid';
import { canUnitRetreatAcrossHexside, isLandPassableHex } from '@/engine/map/terrain';
import { computeRemainingZornHexes } from './deployment';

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
  state: GameState,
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

  const nextFaction: typeof faction = {
    ...faction,
    status: 'allied',
    controllerPlayerId: playerId,
    personalityRevealed: true,
    blackmailedByPlayerId: usedBlackmail ? playerId : faction.blackmailedByPlayerId,
    curedByPlayerId: curedCurse ? playerId : faction.curedByPlayerId,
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
  const homeFaction = state.factions[player.homeFactionId]!;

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
    const enemyHome = state.factions[enemy.homeFactionId]!;

    const nextFactions = { ...state.factions };
    let outcomeText = '';
    if (r1.value > r2.value) {
      nextFactions[enemy.homeFactionId] = { ...enemyHome, ambassadorRecoveryRound: recoveryRound };
      outcomeText = `${player.name} (${r1.value}) slew ${enemy.name}'s ambassador (${r2.value})!`;
    } else if (r2.value > r1.value) {
      nextFactions[player.homeFactionId] = { ...homeFaction, ambassadorRecoveryRound: recoveryRound };
      outcomeText = `${enemy.name} (${r2.value}) slew ${player.name}'s ambassador (${r1.value})!`;
    } else {
      nextFactions[player.homeFactionId] = { ...homeFaction, ambassadorRecoveryRound: recoveryRound };
      nextFactions[enemy.homeFactionId] = { ...enemyHome, ambassadorRecoveryRound: recoveryRound };
      outcomeText = `Tie (${r1.value} vs ${r2.value}) — both ambassadors perished!`;
    }

    return ok({
      ...state,
      revision: state.revision + 1,
      rng: r2.rng,
      players: {
        ...state.players,
        [playerId]: { ...player, duelledPlayerIds: [...player.duelledPlayerIds, targetPlayerId] },
        [targetPlayerId]: { ...enemy, duelledPlayerIds: [...enemy.duelledPlayerIds, playerId] },
      },
      factions: nextFactions,
      turnState: { ...state.turnState, diplomacyDone: true },
      log: [
        ...state.log,
        {
          id: state.nextLogId,
          round: state.round,
          playerId,
          stage: 'diplomacy',
          message: `Ambassador Duel: ${outcomeText}`,
          ruleRef: '12.3.4',
        },
      ],
      nextLogId: state.nextLogId + 1,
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
    const nextFactions = { ...state.factions };
    let deactivatedList = [...state.turnState.deactivatedFactionIds];
    let msg = '';

    if (rAtt.value > rDef.value) {
      // Monarch killed -> kingdom deactivates (no VP per Rule 12.3.3.5 / 29.4.1)
      nextFactions[targetFactionId] = {
        ...targetFaction,
        status: 'neutral',
        controllerPlayerId: null,
        personalityRevealed: true,
      };
      deactivatedList = [...deactivatedList, targetFactionId];
      msg = `${player.name} assassinated ${targetDef.name}'s monarch (${rAtt.value} vs ${rDef.value})! ${targetDef.name} deactivates (0 VP).`;
    } else if (rDef.value > rAtt.value) {
      nextFactions[player.homeFactionId] = {
        ...homeFaction,
        ambassadorRecoveryRound: state.round + 3,
      };
      nextFactions[targetFactionId] = {
        ...targetFaction,
        permanentlyBanishedPlayerIds: [...targetFaction.permanentlyBanishedPlayerIds, playerId],
      };
      msg = `Assassination of ${targetDef.name} failed (${rAtt.value} vs ${rDef.value})! ${player.name}'s ambassador was killed and permanently banished from ${targetDef.name}.`;
    } else {
      nextFactions[targetFactionId] = {
        ...targetFaction,
        permanentlyBanishedPlayerIds: [...targetFaction.permanentlyBanishedPlayerIds, playerId],
      };
      msg = `Assassination of ${targetDef.name} tied (${rAtt.value} vs ${rDef.value}) — no deaths, ambassador banished.`;
    }

    return ok({
      ...state,
      revision: state.revision + 1,
      rng: rDef.rng,
      players: {
        ...state.players,
        [playerId]: { ...player, usedAssassination: true },
      },
      factions: nextFactions,
      turnState: {
        ...state.turnState,
        diplomacyDone: true,
        deactivatedFactionIds: deactivatedList,
      },
      log: [
        ...state.log,
        {
          id: state.nextLogId,
          round: state.round,
          playerId,
          stage: 'diplomacy',
          message: msg,
          ruleRef: '12.3.3',
        },
      ],
      nextLogId: state.nextLogId + 1,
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
    return ok({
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
      log: [
        ...state.log,
        {
          id: state.nextLogId,
          round: state.round,
          playerId,
          stage: 'diplomacy',
          message: `${player.name} visited ${targetDef.name} (${personalityLabel}): ${mod.blockedReason}`,
          ruleRef: '14.3',
        },
      ],
      nextLogId: state.nextLogId + 1,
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
      return ok({
        ...nextState,
        log: [
          ...nextState.log,
          {
            id: state.nextLogId,
            round: state.round,
            playerId,
            stage: 'diplomacy',
            message: `${player.name} activated ${targetDef.name} (${personalityLabel})${cardDesc} — ${rollDesc}! Forces deployed (active next round).`,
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
          if (c.factionId !== targetFactionId) continue;
          if (c.location.kind === 'hex') {
            switchedHexKeys.add(`${c.location.col},${c.location.row}`);
            switchedCounters[c.id] = {
              ...c,
              ownerPlayerId: playerId,
              cannotActUntilRound: state.round + 1,
            };
          } else if (c.location.kind === 'aboardFleet') {
            const parentFleet = switchedCounters[c.location.fleetId];
            if (parentFleet && parentFleet.ownerPlayerId !== playerId) {
              switchedCounters[c.id] = {
                ...c,
                ownerPlayerId: null,
                location: { kind: 'reserve' },
                cannotActUntilRound: null,
              };
            } else {
              switchedCounters[c.id] = {
                ...c,
                ownerPlayerId: playerId,
                cannotActUntilRound: state.round + 1,
              };
            }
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
            },
          },
        };
        return ok({
          ...nextState,
          log: [
            ...nextState.log,
            {
              id: state.nextLogId,
              round: state.round,
              playerId,
              stage: 'diplomacy',
              message: `${player.name} deactivated Treacherous ${targetDef.name}${cardDesc} — ${rollDesc}! ${targetDef.name} immediately switched to ${player.name}'s alliance!`,
              ruleRef: '14.4',
            },
          ],
          nextLogId: state.nextLogId + 1,
        });
      }

      // Normal deactivation: forces stay to defend until end of current player turn (Rule 12.3.2.5.2)
      nextState = {
        ...nextState,
        factions: {
          ...nextState.factions,
          [targetFactionId]: {
            ...nextState.factions[targetFactionId]!,
            status: 'neutral',
            controllerPlayerId: null,
          },
        },
        turnState: {
          ...nextState.turnState,
          deactivatedFactionIds: [...nextState.turnState.deactivatedFactionIds, targetFactionId],
        },
      };

      return ok({
        ...nextState,
        log: [
          ...nextState.log,
          {
            id: state.nextLogId,
            round: state.round,
            playerId,
            stage: 'diplomacy',
            message: `${player.name} deactivated ${targetDef.name} (${personalityLabel})${cardDesc} — ${rollDesc}! Forces withdraw at end of turn.`,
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

  if (consequence.executeAmbassador) {
    updatedFactions[player.homeFactionId] = {
      ...updatedFactions[player.homeFactionId]!,
      ambassadorRecoveryRound: state.round + 3,
    };
    notes.push('ambassador executed by Mad monarch (2-turn recovery)');
  }

  return ok({
    ...nextState,
    factions: updatedFactions,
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
