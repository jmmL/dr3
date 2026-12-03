import type {
  Counter,
  CounterId,
  DomainResult,
  FactionId,
  GameState,
  HexCoord,
  PlayerId,
  ReferenceCatalog,
} from '@/engine/types';
import { fail, ok } from '@/engine/types';
import { nextInt, roll2d6, rollDie } from '@/engine/rng';
import { getActivePlayerId } from './turns';
import {
  activateFactionForPlayer,
  grantDeactivationGraceIfOccupied,
  hasEnemyCombatUnitAtHex,
} from './diplomacy';
import { getHex, isCastleHex } from '@/engine/map/hex-grid';
import { ISLE_OF_FRIGHT_COORD } from '@/engine/map/terrain';

/**
 * Non-castle port hexes on the Basic Game map: Freeport (13, 20) and Bartertown (23, 25) (Rule 20.3-20.4).
 */
export const NON_CASTLE_PORT_COORDS: readonly HexCoord[] = [
  { col: 13, row: 20 },
  { col: 23, row: 25 },
];

/**
 * Rule 20.2.4 & 20.3.3: Fleets are sheltered from Storms if in a friendly non-plundered castle-port
 * (unlimited capacity) or in a non-castle port (Freeport/Bartertown) when only 1 fleet is present.
 */
export function isFleetShelteredFromStorm(
  state: Pick<GameState, 'counters' | 'castles'>,
  fleet: Counter,
): boolean {
  if (fleet.type !== 'fleet' || fleet.location.kind !== 'hex' || !fleet.ownerPlayerId) {
    return false;
  }
  const { col, row } = fleet.location;
  const castle = Object.values(state.castles).find((c) => c.col === col && c.row === row);
  if (castle && castle.isPort && !castle.plundered && castle.controlledByPlayerId === fleet.ownerPlayerId) {
    return true;
  }
  const isNonCastlePort = NON_CASTLE_PORT_COORDS.some((p) => p.col === col && p.row === row);
  if (isNonCastlePort) {
    const fleetCountHere = Object.values(state.counters).filter(
      (c) =>
        c.type === 'fleet' &&
        c.location.kind === 'hex' &&
        c.location.col === col &&
        c.location.row === row,
    ).length;
    return fleetCountHere === 1;
  }
  return false;
}

/**
 * Lists all friendly castle/port hexes where `playerId` may deploy mercenary reinforcements (Rules 8.3.4-8.3.5, 20.4).
 */
export function listFriendlyMercenaryPlacementHexes(
  state: Pick<GameState, 'counters' | 'castles' | 'activeSieges'>,
  playerId: PlayerId,
  forFleet: boolean,
): HexCoord[] {
  const result: HexCoord[] = [];
  for (const castle of Object.values(state.castles)) {
    if (castle.controlledByPlayerId !== playerId) continue;
    if (forFleet && !castle.isPort) continue;
    if (state.activeSieges[castle.id]) continue;
    const coord = { col: castle.col, row: castle.row };
    if (hasEnemyCombatUnitAtHex(state, playerId, coord)) continue;
    result.push(coord);
  }
  if (forFleet) {
    for (const portCoord of NON_CASTLE_PORT_COORDS) {
      if (result.some((h) => h.col === portCoord.col && h.row === portCoord.row)) continue;
      if (hasEnemyCombatUnitAtHex(state, playerId, portCoord)) continue;
      result.push(portCoord);
    }
  }
  return result;
}

/**
 * Lists eliminated regular units owned by `playerId` (or allied kingdoms) whose starting hex is unblocked (Rule 8.3.2-8.3.3).
 */
export function listEligibleRegularReplacements(
  state: GameState,
  playerId: PlayerId,
): CounterId[] {
  const player = state.players[playerId]!;
  const controlledFactions = new Set<FactionId>([player.homeFactionId]);
  for (const f of Object.values(state.factions)) {
    if (f.status === 'allied' && f.controllerPlayerId === playerId) {
      controlledFactions.add(f.id);
    }
  }

  return Object.values(state.counters)
    .filter((c) => {
      if (c.location.kind !== 'eliminated') return false;
      if (c.isMercenary || (c.type !== 'army' && c.type !== 'fleet')) return false;
      if (c.factionId === 'mercenary' || !controlledFactions.has(c.factionId)) return false;
      if (!c.startingHex) return false;
      if (c.startingCityId && state.activeSieges[c.startingCityId]) return false;
      if (hasEnemyCombatUnitAtHex(state, playerId, c.startingHex)) return false;
      const alliedConflict = Object.values(state.counters).some(
        (other) =>
          other.location.kind === 'hex' &&
          other.location.col === c.startingHex!.col &&
          other.location.row === c.startingHex!.row &&
          other.ownerPlayerId === playerId &&
          !other.isMercenary &&
          other.factionId !== 'mercenary' &&
          other.factionId !== c.factionId &&
          other.type !== 'ambassador',
      );
      if (alliedConflict) return false;
      return true;
    })
    .map((c) => c.id);
}

/**
 * Lists enemy-owned mercenary units on the map that may be stolen when the reserve pool of that type is empty (Rule 9.4).
 * Excludes fleets currently carrying passengers aboard (Rule 9.4.4).
 */
export function listStealableEnemyMercenaries(
  state: Pick<GameState, 'counters' | 'castles' | 'activeSieges'>,
  playerId: PlayerId,
  requiredType: 'army' | 'fleet' | 'any' = 'any',
): CounterId[] {
  const hasCastle = listFriendlyMercenaryPlacementHexes(state, playerId, false).length > 0;
  const hasPort = listFriendlyMercenaryPlacementHexes(state, playerId, true).length > 0;
  if (!hasCastle && !hasPort) return [];

  const reserveArmyExists = Object.values(state.counters).some(
    (c) => c.isMercenary && c.type === 'army' && c.location.kind === 'reserve',
  );
  const reserveFleetExists = Object.values(state.counters).some(
    (c) => c.isMercenary && c.type === 'fleet' && c.location.kind === 'reserve',
  );

  const loadedFleetIds = new Set<CounterId>();
  for (const c of Object.values(state.counters)) {
    if (c.location.kind === 'aboardFleet') {
      loadedFleetIds.add(c.location.fleetId);
    }
  }

  return Object.values(state.counters)
    .filter((c) => {
      if (!c.isMercenary || c.location.kind !== 'hex') return false;
      if (c.ownerPlayerId === null || c.ownerPlayerId === playerId) return false;
      if (c.type === 'army') {
        if (requiredType === 'fleet' || reserveArmyExists || !hasCastle) return false;
        return true;
      }
      if (c.type === 'fleet') {
        if (requiredType === 'army' || reserveFleetExists || !hasPort) return false;
        return !loadedFleetIds.has(c.id);
      }
      return false;
    })
    .map((c) => c.id);
}

/**
 * Lists mercenary reserve counters (and stealable enemy mercenaries of any type whose reserve pool is depleted, Rule 9.4).
 */
export function listEligibleMercenaryReserves(
  state: Pick<GameState, 'counters' | 'castles' | 'activeSieges'>,
  playerId: PlayerId,
): CounterId[] {
  const hasCastle = listFriendlyMercenaryPlacementHexes(state, playerId, false).length > 0;
  const hasPort = listFriendlyMercenaryPlacementHexes(state, playerId, true).length > 0;
  if (!hasCastle && !hasPort) return [];

  const reserveIds = Object.values(state.counters)
    .filter((c) => {
      if (!c.isMercenary || c.location.kind !== 'reserve') return false;
      if (c.type === 'army') return hasCastle;
      if (c.type === 'fleet') return hasPort;
      return false;
    })
    .map((c) => c.id);

  const stealableIds = listStealableEnemyMercenaries(state, playerId, 'any');
  return [...reserveIds, ...stealableIds];
}

/**
 * Step A: Roll 2d6 on the Random Events Table (Rule 8).
 */
export function rollRandomEvent(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
): DomainResult<GameState> {
  if (state.phase !== 'playing' || state.stage !== 'rollEvents') {
    return fail('Random events can only be rolled during Step A (Random Events).', '7.2.2');
  }
  if (state.pendingDecisions.length > 0) {
    return fail('Resolve the pending decision first.', '8.1');
  }
  if (getActivePlayerId(state) !== playerId) {
    return fail('Only the active player may roll for random events.', '8.3.1');
  }
  if (state.turnState.eventRolled) {
    return fail('Random event has already been rolled this turn.', '7.2.2');
  }

  const player = state.players[playerId]!;
  const rolled = roll2d6(state.rng);
  let rng = rolled.rng;
  const total = rolled.total;

  let nextState: GameState = {
    ...state,
    revision: state.revision + 1,
    rng,
    turnState: {
      ...state.turnState,
      eventRolled: true,
    },
  };

  let eventName = 'No Event';
  let detail = 'Nothing happens.';

  switch (total) {
    case 2: {
      eventName = 'Untimely Death';
      const allies = Object.values(state.factions).filter(
        (f) => f.status === 'allied' && f.controllerPlayerId === playerId,
      );
      if (allies.length === 0) {
        detail = 'No friendly non-player allies — treated as No Event.';
      } else {
        const pick = nextInt(rng, allies.length);
        rng = pick.rng;
        const victim = allies[pick.value]!;
        const confRoll = rollDie(rng, 6);
        rng = confRoll.rng;
        const victimDef = catalog.factions.get(victim.id)!;
        const gracePlayers = grantDeactivationGraceIfOccupied(
          nextState,
          catalog,
          victim.id,
          playerId,
        );
        nextState = {
          ...nextState,
          rng,
          factions: {
            ...nextState.factions,
            [victim.id]: {
              ...victim,
              status: 'confused',
              controllerPlayerId: null,
              confusionUntilRound: state.round + confRoll.value,
              deactivationGracePlayerIds: gracePlayers,
            },
          },
          turnState: {
            ...nextState.turnState,
            deactivatedFactionIds: [...nextState.turnState.deactivatedFactionIds, victim.id],
          },
        };
        detail = `${victimDef.name}'s monarch died suddenly! Kingdom enters confusion for ${confRoll.value} round(s).`;
      }
      break;
    }

    case 3: {
      eventName = 'Storms';
      const activeFleets = Object.values(state.counters).filter(
        (c) =>
          c.ownerPlayerId === playerId &&
          c.type === 'fleet' &&
          c.location.kind === 'hex',
      );
      const eligibleFleets = activeFleets
        .filter((c) => !isFleetShelteredFromStorm(state, c))
        .map((c) => c.id);
      if (eligibleFleets.length === 0) {
        detail =
          activeFleets.length > 0
            ? 'All your fleets are safely sheltered in port — treated as No Event.'
            : 'You control no active fleets — treated as No Event.';
      } else {
        detail = 'Choose one of your fleets to eliminate.';
        nextState = {
          ...nextState,
          pendingDecisions: [
            {
              id: `event:storms:${state.round}:${playerId}`,
              kind: 'event_loss_choice',
              playerId,
              eventName,
              eligibleCounterIds: eligibleFleets,
              ruleRef: '8.2.2',
            },
            ...nextState.pendingDecisions,
          ],
        };
      }
      break;
    }

    case 4:
    case 9: {
      eventName = total === 4 ? 'Mutiny' : 'Plague';
      const eligible = Object.values(state.counters)
        .filter(
          (c) =>
            c.ownerPlayerId === playerId &&
            (c.type === 'army' || c.type === 'fleet') &&
            c.location.kind === 'hex',
        )
        .map((c) => c.id);
      if (eligible.length === 0) {
        detail = 'No eligible combat units — treated as No Event.';
      } else {
        detail = 'Choose one of your regular or mercenary combat units to eliminate.';
        nextState = {
          ...nextState,
          pendingDecisions: [
            {
              id: `event:${eventName.toLowerCase()}:${state.round}:${playerId}`,
              kind: 'event_loss_choice',
              playerId,
              eventName,
              eligibleCounterIds: eligible,
              ruleRef: total === 4 ? '8.2.3' : '8.2.8',
            },
            ...nextState.pendingDecisions,
          ],
        };
      }
      break;
    }

    case 5: {
      eventName = 'Bad Omens';
      const controlled: FactionId[] = [player.homeFactionId];
      for (const f of Object.values(state.factions)) {
        if (f.status === 'allied' && f.controllerPlayerId === playerId) {
          controlled.push(f.id);
        }
      }
      const pick = nextInt(rng, controlled.length);
      rng = pick.rng;
      const affected = controlled[pick.value]!;
      const affectedName = catalog.factions.get(affected)!.name;
      nextState = {
        ...nextState,
        rng,
        turnState: {
          ...nextState.turnState,
          badOmensFactionId: affected,
        },
      };
      detail = `${affectedName}'s regulars refuse to fight or siege this turn (movement unaffected).`;
      break;
    }

    case 6: {
      eventName = 'Replacements';
      const eligible = listEligibleRegularReplacements(nextState, playerId);
      if (eligible.length === 0) {
        detail = 'No eliminated regular units eligible for replacement — treated as No Event.';
      } else {
        const count = Math.min(2, eligible.length);
        detail = `Bring up to ${count} eliminated regular unit(s) back into play.`;
        nextState = {
          ...nextState,
          pendingDecisions: [
            {
              id: `event:replacements:${state.round}:${playerId}`,
              kind: 'event_replacement_choice',
              playerId,
              eventName,
              remainingCount: count,
              allowRegular: true,
              allowMercenary: false,
              ruleRef: '8.2.5',
            },
            ...nextState.pendingDecisions,
          ],
        };
      }
      break;
    }

    case 7: {
      eventName = 'No Event';
      detail = 'Calm skies across Minaria — nothing happens.';
      break;
    }

    case 8: {
      eventName = 'Reinforcements';
      const mercs = listEligibleMercenaryReserves(nextState, playerId);
      if (mercs.length === 0) {
        detail = 'No available mercenary units or friendly castles/ports — treated as No Event.';
      } else {
        const count = Math.min(2, mercs.length);
        detail = `Deploy up to ${count} mercenary unit(s) at any friendly castle or port.`;
        nextState = {
          ...nextState,
          pendingDecisions: [
            {
              id: `event:reinforcements:${state.round}:${playerId}`,
              kind: 'event_replacement_choice',
              playerId,
              eventName,
              remainingCount: count,
              allowRegular: false,
              allowMercenary: true,
              ruleRef: '8.2.7',
            },
            ...nextState.pendingDecisions,
          ],
        };
      }
      break;
    }

    case 10: {
      eventName = 'Replacement';
      const regs = listEligibleRegularReplacements(nextState, playerId);
      const mercs = listEligibleMercenaryReserves(nextState, playerId);
      if (regs.length === 0 && mercs.length === 0) {
        detail = 'No eligible regular or mercenary replacement — treated as No Event.';
      } else {
        detail = 'Bring 1 eliminated regular unit or 1 mercenary unit into play.';
        nextState = {
          ...nextState,
          pendingDecisions: [
            {
              id: `event:replacement:${state.round}:${playerId}`,
              kind: 'event_replacement_choice',
              playerId,
              eventName,
              remainingCount: 1,
              allowRegular: regs.length > 0,
              allowMercenary: mercs.length > 0,
              ruleRef: '8.2.9',
            },
            ...nextState.pendingDecisions,
          ],
        };
      }
      break;
    }

    case 11: {
      eventName = 'Desertion';
      const eligibleMercs = Object.values(state.counters)
        .filter(
          (c) =>
            c.ownerPlayerId === playerId &&
            c.isMercenary &&
            c.location.kind === 'hex',
        )
        .map((c) => c.id);
      if (eligibleMercs.length === 0) {
        detail = 'You control no mercenaries on the map — treated as No Event.';
      } else {
        detail = 'Choose one of your mercenary units to eliminate.';
        nextState = {
          ...nextState,
          pendingDecisions: [
            {
              id: `event:desertion:${state.round}:${playerId}`,
              kind: 'event_loss_choice',
              playerId,
              eventName,
              eligibleCounterIds: eligibleMercs,
              ruleRef: '8.2.10',
            },
            ...nextState.pendingDecisions,
          ],
        };
      }
      break;
    }

    case 12: {
      eventName = 'Help From Afar';
      const neutrals = Object.values(state.factions).filter((f) => f.status === 'neutral');
      if (neutrals.length === 0) {
        detail = 'No neutral kingdoms remain — treated as No Event.';
      } else {
        const pick = nextInt(rng, neutrals.length);
        rng = pick.rng;
        const chosen = neutrals[pick.value]!;
        const chosenDef = catalog.factions.get(chosen.id)!;
        nextState = activateFactionForPlayer(
          { ...nextState, rng },
          catalog,
          chosen.id,
          playerId,
          true, // Rule 8.3.7: Help From Afar forces may move and fight immediately!
        );
        detail = `${chosenDef.name} immediately joins ${player.name}'s alliance and may act this turn!`;
      }
      break;
    }
  }

  const lastEvent = {
    dice: rolled.dice,
    total,
    name: eventName,
    detail,
  };

  return ok({
    ...nextState,
    turnState: {
      ...nextState.turnState,
      lastEvent,
    },
    log: [
      ...nextState.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId,
        stage: 'rollEvents',
        message: `${player.name} rolled ${rolled.dice[0]}+${rolled.dice[1]}=${total} — ${eventName}: ${detail}`,
        ruleRef: '8.2',
      },
    ],
    nextLogId: state.nextLogId + 1,
  });
}

export function resolveEventLoss(
  state: GameState,
  playerId: PlayerId,
  counterId: CounterId,
): DomainResult<GameState> {
  const decision = state.pendingDecisions[0];
  if (!decision || decision.kind !== 'event_loss_choice') {
    return fail('No event loss decision is active.', '8.2');
  }
  if (decision.playerId !== playerId) {
    return fail('Only the affected player may select the unit to lose.', '8.3.1');
  }
  if (!decision.eligibleCounterIds.includes(counterId)) {
    return fail('Selected unit is not eligible for this event loss.', '8.2');
  }

  const counter = state.counters[counterId]!;
  const nextCounters: Record<CounterId, Counter> = {
    ...state.counters,
    [counterId]: {
      ...counter,
      ownerPlayerId: counter.isMercenary ? null : counter.ownerPlayerId,
      location: counter.isMercenary ? { kind: 'reserve' } : { kind: 'eliminated' },
    },
  };

  // If an eliminated fleet carried passengers: combat units eliminate per 25.6.1, monarchs wash ashore on Isle of Fright (Rule 27.3)
  const castawayNotes: string[] = [];
  if (counter.type === 'fleet') {
    for (const c of Object.values(state.counters)) {
      if (c.location.kind === 'aboardFleet' && c.location.fleetId === counterId) {
        if (c.type === 'monarch') {
          nextCounters[c.id] = {
            ...c,
            location: {
              kind: 'castaway',
              col: ISLE_OF_FRIGHT_COORD.col,
              row: ISLE_OF_FRIGHT_COORD.row,
            },
          };
          castawayNotes.push(`${c.name} washed ashore on Isle of Fright (${ISLE_OF_FRIGHT_COORD.col}, ${ISLE_OF_FRIGHT_COORD.row}).`);
        } else {
          nextCounters[c.id] = {
            ...c,
            ownerPlayerId: c.isMercenary ? null : c.ownerPlayerId,
            location: c.isMercenary ? { kind: 'reserve' } : { kind: 'eliminated' },
          };
        }
      }
    }
  }

  return ok({
    ...state,
    revision: state.revision + 1,
    counters: nextCounters,
    pendingDecisions: state.pendingDecisions.slice(1),
    log: [
      ...state.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId,
        stage: state.stage,
        message: `${decision.eventName}: ${counter.name} was eliminated.${castawayNotes.length > 0 ? ` ${castawayNotes.join(' ')}` : ''}`,
        ruleRef: decision.ruleRef,
      },
    ],
    nextLogId: state.nextLogId + 1,
  });
}

export function resolveEventReplacement(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  choice:
    | { readonly kind: 'regular'; readonly counterId: CounterId }
    | { readonly kind: 'mercenary'; readonly counterId: CounterId; readonly col: number; readonly row: number }
    | { readonly kind: 'skip' },
): DomainResult<GameState> {
  const decision = state.pendingDecisions[0];
  if (!decision || decision.kind !== 'event_replacement_choice') {
    return fail('No event replacement decision is active.', '8.2');
  }
  if (decision.playerId !== playerId) {
    return fail('Only the rolling player may resolve replacements.', '8.3.1');
  }

  if (choice.kind === 'skip') {
    return ok({
      ...state,
      revision: state.revision + 1,
      pendingDecisions: state.pendingDecisions.slice(1),
      log: [
        ...state.log,
        {
          id: state.nextLogId,
          round: state.round,
          playerId,
          stage: state.stage,
          message: `${decision.eventName}: finished placing replacements.`,
          ruleRef: decision.ruleRef,
        },
      ],
      nextLogId: state.nextLogId + 1,
    });
  }

  let updatedCounter: Counter;
  let logText: string;
  let effectiveRuleRef = decision.ruleRef;

  if (choice.kind === 'regular') {
    if (!decision.allowRegular) {
      return fail('Regular unit replacements are not allowed for this event.', '8.2');
    }
    const eligible = listEligibleRegularReplacements(state, playerId);
    if (!eligible.includes(choice.counterId)) {
      return fail('Selected regular unit is not eligible for replacement.', '8.3.2');
    }
    const c = state.counters[choice.counterId]!;
    const hexData = getHex(catalog.map, c.startingHex!.col, c.startingHex!.row);
    updatedCounter = {
      ...c,
      ownerPlayerId: playerId,
      location: {
        kind: 'hex',
        col: c.startingHex!.col,
        row: c.startingHex!.row,
        insideCastle: hexData ? isCastleHex(hexData) : false,
      },
      movementRemaining: c.movementAllowance,
      hasMoved: false,
      hasAttacked: false,
      cannotActUntilRound: null, // Rule 8.3.7: may move and fight same turn
    };
    logText = `${decision.eventName}: restored ${c.name} at (${c.startingHex!.col}, ${c.startingHex!.row}).`;
  } else {
    if (!decision.allowMercenary) {
      return fail('Mercenary reinforcements are not allowed for this event.', '8.2');
    }
    const mercs = listEligibleMercenaryReserves(state, playerId);
    if (!mercs.includes(choice.counterId)) {
      return fail('Selected mercenary counter is not eligible for placement.', '8.3.4');
    }
    const c = state.counters[choice.counterId]!;
    const wasStolenFrom =
      c.location.kind !== 'reserve' && c.ownerPlayerId && c.ownerPlayerId !== playerId
        ? state.players[c.ownerPlayerId]?.name
        : undefined;
    const legalHexes = listFriendlyMercenaryPlacementHexes(state, playerId, c.type === 'fleet');
    const valid = legalHexes.some((h) => h.col === choice.col && h.row === choice.row);
    if (!valid) {
      return fail('Mercenary must be deployed at an unbesieged friendly castle (or port for fleets).', '8.3.4');
    }
    const hexData = getHex(catalog.map, choice.col, choice.row);
    updatedCounter = {
      ...c,
      ownerPlayerId: playerId,
      location: {
        kind: 'hex',
        col: choice.col,
        row: choice.row,
        insideCastle: hexData ? isCastleHex(hexData) : false,
      },
      movementRemaining: c.movementAllowance,
      hasMoved: false,
      hasAttacked: false,
      hasRetreated: false,
      sortiedThisTurn: false,
      cannotActUntilRound: null,
    };
    if (wasStolenFrom) {
      effectiveRuleRef = '9.4';
      logText = `${decision.eventName}: hired ${c.name} away from ${wasStolenFrom} and deployed at (${choice.col}, ${choice.row}).`;
    } else {
      logText = `${decision.eventName}: deployed ${c.name} at (${choice.col}, ${choice.row}).`;
    }
  }

  const nextCounters = { ...state.counters, [updatedCounter.id]: updatedCounter };
  const tempState = { ...state, counters: nextCounters };
  const remaining = decision.remainingCount - 1;
  const stillHasOptions =
    remaining > 0 &&
    ((decision.allowRegular && listEligibleRegularReplacements(tempState, playerId).length > 0) ||
      (decision.allowMercenary && listEligibleMercenaryReserves(tempState, playerId).length > 0));

  const nextPending = stillHasOptions
    ? [{ ...decision, remainingCount: remaining }, ...state.pendingDecisions.slice(1)]
    : state.pendingDecisions.slice(1);

  return ok({
    ...state,
    revision: state.revision + 1,
    counters: nextCounters,
    pendingDecisions: nextPending,
    log: [
      ...state.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId,
        stage: state.stage,
        message: logText,
        ruleRef: effectiveRuleRef,
      },
    ],
    nextLogId: state.nextLogId + 1,
  });
}
