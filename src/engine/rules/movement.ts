import type {
  Counter,
  CounterId,
  DomainResult,
  FactionId,
  GameState,
  HexCoord,
  PlayerId,
  ReferenceCatalog,
  VpAwardRecord,
} from '@/engine/types';
import { fail, hexKey, ok } from '@/engine/types';
import { getHex, hasTerrain, isCastleHex } from '@/engine/map/hex-grid';
import { ISLE_OF_FRIGHT_COORD, isPortHex } from '@/engine/map/terrain';
import { canEndMovementAtHex, canUseLeaderAssistedMovement, findReachableHexes } from '@/engine/map/pathfinding';
import { endPlayerTurn, getActivePlayerId } from './turns';
import { PERSONALITY_IDS } from './personalities';
import { resolveMonarchFateRoll } from './siege';
import { crownNewMonarch } from './succession';

export function canCounterMoveThisTurn(
  state: GameState,
  counter: Counter,
  playerId: PlayerId,
  options?: { readonly withMonarchId?: CounterId },
): DomainResult<true> {
  if (counter.ownerPlayerId !== playerId) {
    return fail('You do not control this unit.', '18.2');
  }
  if (counter.type === 'ambassador') {
    return fail('Ambassadors teleport during diplomacy and do not move in Step E.', '4.2.3');
  }
  if (counter.location.kind !== 'hex') {
    return fail('Unit is not on the game board.', '18.2');
  }
  if (counter.cannotActUntilRound !== null && state.round < counter.cannotActUntilRound) {
    return fail('Units activated via diplomacy cannot move until the next round.', '18.3.2');
  }
  if (counter.transportedThisTurn) {
    return fail('A unit transported by sea cannot otherwise move this turn.', '22.5');
  }
  if (counter.madeSiegeAttackThisTurn) {
    return fail('Units that made a siege attack cannot move this turn.', '17.8.5');
  }
  if (counter.usedLeaderBonus) {
    if (!options?.withMonarchId) {
      return fail('Units that used leader-assisted movement cannot move independently.', '26.3.5');
    }
    if (counter.leaderAssistMonarchId && counter.leaderAssistMonarchId !== options.withMonarchId) {
      return fail('Units that used leader-assisted movement cannot switch to another leader this turn.', '26.3.5');
    }
  }
  if (counter.factionId !== 'mercenary') {
    const faction = state.factions[counter.factionId];
    if (faction?.status === 'confused' || state.turnState.deactivatedFactionIds.includes(counter.factionId)) {
      return fail('Units of a confused or deactivating kingdom cannot move.', '18.3.3');
    }
    // Invalid personality (#17): monarch cannot leave royal castle
    if (counter.type === 'monarch' && faction?.personalityCardId === PERSONALITY_IDS.INVALID) {
      return fail('Invalid monarch cannot leave the royal castle.', '14.4');
    }
  }
  // Units inside a besieged castle cannot move normally unless breaking out after a sortie (Rule 18.3.1, 17.7.2.3)
  if (counter.location.insideCastle && !counter.sortiedThisTurn) {
    const loc = counter.location;
    const castle = Object.values(state.castles).find(
      (cas) => cas.col === loc.col && cas.row === loc.row,
    );
    if (castle && state.activeSieges[castle.id]) {
      return fail('Units inside a besieged castle cannot move normally (declare a sortie in Step D first).', '18.3.1');
    }
  }

  return ok(true);
}

/**
 * Checks Paranoid personality (#20): at least half (floor) of the kingdom's regulars
 * must remain within the kingdom's borders.
 */
export function violatesParanoidRestriction(
  state: GameState,
  catalog: ReferenceCatalog,
  movingCounters: readonly Counter[],
  destHex: HexCoord,
): boolean {
  const dest = getHex(catalog.map, destHex.col, destHex.row);
  const byFaction = new Map<FactionId, Counter[]>();
  for (const c of movingCounters) {
    if (c.factionId !== 'mercenary' && (c.type === 'army' || c.type === 'fleet')) {
      const f = state.factions[c.factionId];
      if (f?.personalityCardId === PERSONALITY_IDS.PARANOID) {
        const list = byFaction.get(c.factionId) ?? [];
        list.push(c);
        byFaction.set(c.factionId, list);
      }
    }
  }

  for (const [fid, moving] of byFaction.entries()) {
    if (dest?.kingdom === fid) continue; // staying inside kingdom
    const allRegulars = Object.values(state.counters).filter(
      (c) => c.factionId === fid && (c.type === 'army' || c.type === 'fleet') && c.location.kind === 'hex',
    );
    const movingIds = new Set(moving.map((c) => c.id));
    let remainingInside = 0;
    for (const r of allRegulars) {
      if (movingIds.has(r.id)) continue;
      if (r.location.kind === 'hex') {
        const h = getHex(catalog.map, r.location.col, r.location.row);
        if (h?.kingdom === fid) remainingInside += 1;
      }
    }
    const minRequired = Math.floor(allRegulars.length / 2);
    if (remainingInside < minRequired) {
      return true;
    }
  }
  return false;
}

export function moveCounters(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  counterIds: readonly CounterId[],
  to: HexCoord,
  enterCastle?: boolean,
): DomainResult<GameState> {
  if (state.phase !== 'playing' || state.stage !== 'movement') {
    return fail('Units may only move during Step E (Movement).', '7.2.6');
  }
  if (state.pendingDecisions.length > 0) {
    return fail('Resolve the pending decision before moving units.', '18.1');
  }
  if (getActivePlayerId(state) !== playerId) {
    return fail('Only the active player may move units.', '18.1.1');
  }
  if (counterIds.length === 0) {
    return fail('Select at least one unit to move.', '18.1');
  }

  const uniqueIds = Array.from(new Set(counterIds));
  const rawCounters: Counter[] = [];
  for (const id of uniqueIds) {
    const c = state.counters[id];
    if (!c) return fail(`Unknown unit "${id}".`, '18.1');
    rawCounters.push(c);
  }
  const firstHexLoc = rawCounters[0]?.location.kind === 'hex' ? rawCounters[0].location : null;
  const allSameHex =
    firstHexLoc !== null &&
    rawCounters.every(
      (c) =>
        c.location.kind === 'hex' &&
        c.location.col === firstHexLoc.col &&
        c.location.row === firstHexLoc.row,
    );
  const sameHexMonarch = allSameHex
    ? rawCounters.find((c) => c.type === 'monarch' && c.ownerPlayerId === playerId)
    : undefined;

  const counters: Counter[] = [];
  for (const c of rawCounters) {
    const movable = canCounterMoveThisTurn(
      state,
      c,
      playerId,
      sameHexMonarch ? { withMonarchId: sameHexMonarch.id } : undefined,
    );
    if (!movable.ok) return movable;
    counters.push(c);
  }

  // Must mix only land or only fleet counters in one move action
  const hasFleet = counters.some((c) => c.type === 'fleet');
  const hasLand = counters.some((c) => c.type !== 'fleet');
  if (hasFleet && hasLand) {
    return fail('Move fleets and land units separately (or embark land units onto a fleet).', '22.1');
  }

  if (violatesParanoidRestriction(state, catalog, counters, to)) {
    return fail(
      'Paranoid monarch requires at least half of the kingdom’s regulars to remain inside its borders.',
      '14.4',
    );
  }

  const reachable = findReachableHexes(state, catalog, playerId, counters);
  const dest = reachable.get(hexKey(to.col, to.row));
  if (!dest) {
    return fail(`Hex (${to.col}, ${to.row}) is not legally reachable with remaining movement points.`, '18.5');
  }

  const monarch = canUseLeaderAssistedMovement(counters) ?? undefined;
  const usedLeader = monarch !== undefined;

  const destHex = getHex(catalog.map, to.col, to.row)!;
  const destCastle = destHex.cityId ? state.castles[destHex.cityId] : undefined;
  const canBeInsideCastle =
    Boolean(destCastle && !destCastle.plundered && destCastle.controlledByPlayerId === playerId);
  const insideCastle = canBeInsideCastle ? (enterCastle ?? true) : false;

  const nextCounters: Record<CounterId, Counter> = { ...state.counters };
  for (const c of counters) {
    const baseRemaining = c.type === 'monarch' ? c.movementRemaining : Math.min(c.movementRemaining, c.movementAllowance);
    const remainingMp = dest.mustStop
      ? 0
      : Math.max(0, baseRemaining - dest.cost);
    nextCounters[c.id] = {
      ...c,
      location: {
        kind: 'hex',
        col: to.col,
        row: to.row,
        insideCastle,
      },
      movementRemaining: remainingMp,
      hasMoved: true,
      usedLeaderBonus: usedLeader && c.id !== monarch.id ? true : c.usedLeaderBonus,
      leaderAssistMonarchId:
        usedLeader && c.id !== monarch.id ? monarch.id : (c.leaderAssistMonarchId ?? null),
    };
  }

  // Check border violation against neutral or confused kingdoms along the path (Rule 12.6, 28.1.5)
  const startKingdom = firstHexLoc ? (getHex(catalog.map, firstHexLoc.col, firstHexLoc.row)?.kingdom ?? null) : null;
  const nextFactions = { ...state.factions };
  const violationNotes: string[] = [];
  const crownedFactionIds = new Set<FactionId>();
  for (const stepCoord of dest.path) {
    const stepHex = getHex(catalog.map, stepCoord.col, stepCoord.row);
    if (!stepHex?.kingdom) continue;
    const f = nextFactions[stepHex.kingdom];
    if (!f) continue;
    // Rule 12.6.5: 1 movement phase of grace to exit a newly deactivated kingdom's territory
    if (f.id === startKingdom && (f.deactivationGracePlayerIds ?? []).includes(playerId)) {
      continue;
    }
    if ((f.status === 'neutral' || f.status === 'confused') && !crownedFactionIds.has(f.id)) {
      const existingPenalty = f.diplomaticPenalties[playerId] ?? 0;
      const wasConfused = f.status === 'confused';
      const wasForcedPeace = Boolean(f.forcedPeaceUntilRound && state.round < f.forcedPeaceUntilRound);
      if (existingPenalty === 0 || wasConfused || wasForcedPeace) {
        const fName = catalog.factions.get(f.id)!.name;
        nextFactions[f.id] = {
          ...f,
          forcedPeaceUntilRound: wasForcedPeace ? null : f.forcedPeaceUntilRound,
          diplomaticPenalties: {
            ...f.diplomaticPenalties,
            [playerId]: Math.max(1, existingPenalty),
          },
        };
        if (wasConfused) {
          crownedFactionIds.add(f.id);
          violationNotes.push(`violated confused ${fName} (-1 diplomatic penalty, new monarch crowned)`);
        } else if (wasForcedPeace) {
          violationNotes.push(`violated Forced Peace ${fName} (Forced Peace ended early, -1 diplomatic penalty)`);
        } else {
          violationNotes.push(`violated neutral ${fName} (-1 diplomatic penalty)`);
        }
      }
    }
  }

  const label =
    counters.length === 1
      ? counters[0]!.name
      : `${counters.length} units (${counters[0]!.name} stack)`;

  const modifierTags: string[] = [];
  if (usedLeader && monarch) {
    modifierTags.push(`Leader Bonus: ${monarch.name}`);
  }
  if (dest.mustStop) {
    modifierTags.push('Mountain STOP');
  }
  const tagSuffix = modifierTags.length > 0 ? ` (${modifierTags.join(', ')})` : '';

  let nextState: GameState = {
    ...state,
    revision: state.revision + 1,
    counters: nextCounters,
    factions: nextFactions,
  };
  for (const factionId of crownedFactionIds) {
    nextState = crownNewMonarch(nextState, catalog, factionId);
  }

  const passageNotes: string[] = [];
  const vpAwards: VpAwardRecord[] = [];

  // Rule 27.5: Friendly fleet moving onto or passing through Isle of Fright rescues castaway monarchs
  if (hasFleet) {
    const visitedIsle = dest.path.some(
      (step) => step.col === ISLE_OF_FRIGHT_COORD.col && step.row === ISLE_OF_FRIGHT_COORD.row,
    );
    if (visitedIsle) {
      const rescueFleet = counters.find((c) => c.type === 'fleet')!;
      const updated = { ...nextState.counters };
      for (const c of Object.values(updated)) {
        if (
          c.location.kind === 'castaway' &&
          c.ownerPlayerId === playerId &&
          c.type === 'monarch'
        ) {
          updated[c.id] = {
            ...c,
            location: { kind: 'aboardFleet', fleetId: rescueFleet.id },
            movementRemaining: 0,
            transportedThisTurn: true,
          };
          passageNotes.push(`rescued ${c.name} from Isle of Fright aboard ${rescueFleet.name}`);
        }
      }
      nextState = { ...nextState, counters: updated };
    }
  }

  // Rules 26.5-26.6: Lone Leader passage fate rolls (max 1 per player turn via leaderFateRolledIds)
  if (counters.length === 1 && counters[0]!.type === 'monarch') {
    const movingMonarch = counters[0]!;
    for (const step of dest.path) {
      const enemyUnit = Object.values(state.counters).find(
        (c) =>
          c.location.kind === 'hex' &&
          !c.location.insideCastle &&
          c.location.col === step.col &&
          c.location.row === step.row &&
          c.ownerPlayerId !== null &&
          c.ownerPlayerId !== playerId &&
          (c.type === 'army' || c.type === 'fleet'),
      );
      if (enemyUnit && enemyUnit.ownerPlayerId) {
        const res = resolveMonarchFateRoll(
          nextState,
          catalog,
          movingMonarch.id,
          enemyUnit.ownerPlayerId,
        );
        nextState = res.state;
        if (res.summary) passageNotes.push(res.summary);
        if (res.vpAward) vpAwards.push(res.vpAward);
        break;
      }
    }
  } else if (counters.some((c) => c.type === 'army' || c.type === 'fleet')) {
    for (const step of dest.path) {
      const enemyMonarchs = Object.values(nextState.counters).filter(
        (c) =>
          c.type === 'monarch' &&
          c.location.kind === 'hex' &&
          !c.location.insideCastle &&
          c.location.col === step.col &&
          c.location.row === step.row &&
          c.ownerPlayerId !== null &&
          c.ownerPlayerId !== playerId,
      );
      for (const em of enemyMonarchs) {
        const hasFriendlyEscort = Object.values(nextState.counters).some(
          (other) =>
            other.location.kind === 'hex' &&
            !other.location.insideCastle &&
            other.location.col === step.col &&
            other.location.row === step.row &&
            other.ownerPlayerId === em.ownerPlayerId &&
            (other.type === 'army' || other.type === 'fleet'),
        );
        if (hasFriendlyEscort) continue;
        const res = resolveMonarchFateRoll(nextState, catalog, em.id, playerId);
        nextState = res.state;
        if (res.summary) passageNotes.push(res.summary);
        if (res.vpAward) vpAwards.push(res.vpAward);
      }
    }
  }

  const allNotes = [...violationNotes, ...passageNotes];
  const loggedState: GameState = {
    ...nextState,
    log: [
      ...nextState.log,
      {
        id: nextState.nextLogId,
        round: nextState.round,
        playerId,
        stage: 'movement',
        message: `${state.players[playerId]!.name} moved ${label} to (${to.col}, ${to.row}) [${dest.cost} MP${tagSuffix}]${allNotes.length > 0 ? ` — ${allNotes.join('; ')}` : ''}.`,
        ruleRef: passageNotes.length > 0 ? '26.5' : '18.1',
        ...(vpAwards.length > 0 ? { vpAwards } : {}),
      },
    ],
    nextLogId: nextState.nextLogId + 1,
  };

  // If active player's own lone monarch died/was captured during movement, advance turn immediately
  if (loggedState.players[playerId]?.eliminated && loggedState.pendingDecisions.length === 0) {
    return endPlayerTurn({ ...loggedState, stage: 'combat' }, catalog, playerId);
  }

  return ok(loggedState);
}

/**
 * Rule 17.4.6: Move counters inside or outside a friendly castle at 0 MP cost during movement phase.
 */
export function toggleCastlePosition(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  counterIds: readonly CounterId[],
  insideCastle: boolean,
): DomainResult<GameState> {
  if (state.phase !== 'playing' || state.stage !== 'movement') {
    return fail('Can only enter/exit castles during Step E (Movement).', '17.4.7');
  }
  if (getActivePlayerId(state) !== playerId) {
    return fail('Only the active player may reposition units.', '17.4.7');
  }

  const nextCounters = { ...state.counters };
  for (const id of counterIds) {
    const c = state.counters[id];
    if (!c || c.ownerPlayerId !== playerId || c.location.kind !== 'hex') {
      return fail('Invalid unit for castle repositioning.', '17.4.7');
    }
    const hex = getHex(catalog.map, c.location.col, c.location.row);
    if (!hex || !isCastleHex(hex) || !hex.cityId) {
      return fail('Unit is not in a castle hex.', '17.4');
    }
    const castle = state.castles[hex.cityId];
    if (!castle || castle.plundered || castle.controlledByPlayerId !== playerId) {
      return fail('Castle is not an intact friendly castle.', '17.4');
    }
    if (state.activeSieges[castle.id]) {
      return fail('Cannot freely move in/out of a castle under siege.', '17.7.2');
    }
    nextCounters[id] = {
      ...c,
      location: { ...c.location, insideCastle },
    };
  }

  return ok({
    ...state,
    revision: state.revision + 1,
    counters: nextCounters,
    log: [
      ...state.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId,
        stage: 'movement',
        message: `${state.players[playerId]!.name} moved ${counterIds.length} unit(s) ${insideCastle ? 'inside' : 'outside'} the castle.`,
        ruleRef: '17.4.6',
      },
    ],
    nextLogId: state.nextLogId + 1,
  });
}

/**
 * Rule 22.1-22.2: Embark a land unit onto a friendly fleet in the same hex (0 MP cost).
 * Capacity: 1 combat unit + unlimited leaders per fleet.
 */
export function embarkCounter(
  state: GameState,
  playerId: PlayerId,
  counterId: CounterId,
  fleetId: CounterId,
): DomainResult<GameState> {
  if (state.phase !== 'playing' || state.stage !== 'movement') {
    return fail('Can only embark during Step E (Movement).', '22.2');
  }
  if (getActivePlayerId(state) !== playerId) {
    return fail('Only the active player may embark units.', '22.2');
  }

  const unit = state.counters[counterId];
  const fleet = state.counters[fleetId];
  if (!unit || !fleet) return fail('Unit or fleet not found.', '22.1');
  if (unit.ownerPlayerId !== playerId || fleet.ownerPlayerId !== playerId) {
    return fail('You must control both the unit and the fleet.', '22.1');
  }
  if (fleet.type !== 'fleet' || fleet.location.kind !== 'hex') {
    return fail('Target must be a deployed fleet.', '22.1');
  }
  if (unit.type !== 'army' && unit.type !== 'monarch') {
    return fail('Only armies and monarchs may embark onto fleets.', '22.1');
  }
  if (
    unit.location.kind !== 'hex' ||
    unit.location.col !== fleet.location.col ||
    unit.location.row !== fleet.location.row
  ) {
    return fail('Unit must be in the same hex as the fleet to embark.', '22.2');
  }
  if (unit.hasMoved || unit.transportedThisTurn) {
    return fail('A unit that has already moved or transported this turn cannot embark.', '22.5');
  }
  if (unit.cannotActUntilRound !== null && state.round < unit.cannotActUntilRound) {
    return fail('Units activated via diplomacy cannot embark until next round.', '18.3.2');
  }
  if (unit.madeSiegeAttackThisTurn) {
    return fail('Units that made a siege attack cannot embark this turn.', '17.8.5');
  }
  if (unit.factionId !== 'mercenary') {
    const f = state.factions[unit.factionId];
    if (f?.status === 'confused' || state.turnState.deactivatedFactionIds.includes(unit.factionId)) {
      return fail('Units of a confused or deactivating kingdom cannot embark.', '18.3.3');
    }
  }
  if (unit.location.insideCastle) {
    const uLoc = unit.location;
    const castle = Object.values(state.castles).find(
      (cas) => cas.col === uLoc.col && cas.row === uLoc.row,
    );
    if (castle && state.activeSieges[castle.id]) {
      return fail('Units inside a besieged castle cannot embark.', '18.3.1');
    }
  }

  if (unit.type === 'army') {
    const existingCargoArmy = Object.values(state.counters).some(
      (c) => c.location.kind === 'aboardFleet' && c.location.fleetId === fleetId && c.type === 'army',
    );
    if (existingCargoArmy) {
      return fail('Each fleet can carry at most 1 combat unit (plus unlimited leaders).', '22.1.1');
    }
  }

  return ok({
    ...state,
    revision: state.revision + 1,
    counters: {
      ...state.counters,
      [counterId]: {
        ...unit,
        location: { kind: 'aboardFleet', fleetId },
        movementRemaining: 0,
        transportedThisTurn: true,
      },
    },
    log: [
      ...state.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId,
        stage: 'movement',
        message: `${unit.name} embarked aboard ${fleet.name}.`,
        ruleRef: '22.2',
      },
    ],
    nextLogId: state.nextLogId + 1,
  });
}

/**
 * Rule 22.3-22.4: Debark a transported unit onto a friendly port or non-mountain seashore hex (0 MP cost).
 */
export function debarkCounter(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  counterId: CounterId,
  to: HexCoord,
): DomainResult<GameState> {
  if (state.phase !== 'playing' || state.stage !== 'movement') {
    return fail('Can only debark during Step E (Movement).', '22.3');
  }
  if (getActivePlayerId(state) !== playerId) {
    return fail('Only the active player may debark units.', '22.3');
  }

  const unit = state.counters[counterId];
  if (!unit || unit.ownerPlayerId !== playerId || unit.location.kind !== 'aboardFleet') {
    return fail('Unit is not aboard a fleet you control.', '22.3');
  }
  const fleet = state.counters[unit.location.fleetId];
  if (!fleet || fleet.location.kind !== 'hex') {
    return fail('Parent fleet is not on the map.', '22.3');
  }
  if (fleet.location.col !== to.col || fleet.location.row !== to.row) {
    return fail('Units debark into the fleet’s current coastal/port hex.', '22.4');
  }

  const hex = getHex(catalog.map, to.col, to.row);
  if (!hex) return fail('Invalid debark hex.', '22.4');
  if (hex.name === 'Isle of Fright') {
    return fail('Combat units cannot debark onto the Isle of Fright due to reefs.', '27.7');
  }
  const isPort = isPortHex(hex);
  const isValidShore = hasTerrain(hex, 'seashore') && !hasTerrain(hex, 'mountain');
  if (!isPort && !isValidShore) {
    return fail('Units may only debark at a friendly port or non-mountain seashore hex.', '22.4');
  }

  const canEnd = canEndMovementAtHex(state, playerId, [unit], to.col, to.row);
  if (!canEnd.ok) {
    return fail(canEnd.reason ?? 'Cannot debark into that hex.', '22.4');
  }

  return ok({
    ...state,
    revision: state.revision + 1,
    counters: {
      ...state.counters,
      [counterId]: {
        ...unit,
        location: {
          kind: 'hex',
          col: to.col,
          row: to.row,
          insideCastle: Boolean(
            hex.cityId &&
              state.castles[hex.cityId] &&
              !state.castles[hex.cityId]!.plundered &&
              state.castles[hex.cityId]!.controlledByPlayerId === playerId,
          ),
        },
        movementRemaining: 0,
        transportedThisTurn: true,
      },
    },
    log: [
      ...state.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId,
        stage: 'movement',
        message: `${unit.name} debarked from ${fleet.name} at (${to.col}, ${to.row}).`,
        ruleRef: '22.3',
      },
    ],
    nextLogId: state.nextLogId + 1,
  });
}
