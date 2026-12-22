import type {
  Counter,
  CounterId,
  DeclaredAttack,
  DomainResult,
  FactionId,
  GameState,
  HexCoord,
  PlayerId,
  PlayerState,
  ReferenceCatalog,
  VpAwardRecord,
} from '@/engine/types';
import { fail, hexKey, ok } from '@/engine/types';
import { getHex, getNeighborCoords, hasTerrain, hexDistance, isAdjacent } from '@/engine/map/hex-grid';
import {
  canUnitCrossHexsideForCombat,
  canUnitRetreatAcrossHexside,
  isIntactNonFriendlyCastle,
} from '@/engine/map/terrain';
import { canEndMovementAtHex, getCountersAtHex } from '@/engine/map/pathfinding';
import { rollDie } from '@/engine/rng';
import { getActivePlayerId } from './turns';
import { explainPersonalityCombatModifier } from './personalities';
import { resolveMonarchFateRoll, hasCastawayMonarchPenalty } from './siege';
import { hasEnemyCombatUnitAtHex } from './diplomacy';

export function getOutsideEnemyCombatUnits(
  state: Pick<GameState, 'counters'>,
  attackerPlayerId: PlayerId,
  targetHex: HexCoord,
): Counter[] {
  return getCountersAtHex(state as GameState, targetHex.col, targetHex.row).filter(
    (c) =>
      c.ownerPlayerId !== null &&
      c.ownerPlayerId !== attackerPlayerId &&
      (c.type === 'army' || c.type === 'fleet') &&
      c.location.kind === 'hex' &&
      !c.location.insideCastle,
  );
}

export function getAttackTargetHexes(
  attack: Pick<DeclaredAttack, 'targetHex' | 'additionalTargetHexes'>,
): readonly HexCoord[] {
  return [attack.targetHex, ...(attack.additionalTargetHexes ?? [])];
}

function getAttackDefenders(state: Pick<GameState, 'counters'>, attack: DeclaredAttack): Counter[] {
  return getAttackTargetHexes(attack).flatMap((hex) =>
    getOutsideEnemyCombatUnits(state, attack.attackerPlayerId, hex),
  );
}

/**
 * Pairs of adjacent enemy stacks that every selected unit borders, so they can be attacked as one.
 * Two is the most the hex grid allows.
 */
export function listCombinedTargets(
  state: Pick<GameState, 'counters' | 'castles' | 'factions' | 'turnState' | 'round'>,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  attackerCounterIds: readonly CounterId[],
): readonly (readonly [HexCoord, HexCoord])[] {
  const attackers = attackerCounterIds
    .map((id) => state.counters[id])
    .filter((c): c is Counter => Boolean(c && isCounterEligibleToAttack(state, c, playerId).ok));
  if (!attackers.some((c) => c.type === 'army' || c.type === 'fleet')) return [];
  const first = attackers[0]!.location;
  if (first.kind !== 'hex') return [];

  const open = getNeighborCoords(catalog.map, first.col, first.row).filter((hex) => {
    const data = getHex(catalog.map, hex.col, hex.row);
    if (!data || state.turnState.attackedHexKeys.includes(hexKey(hex.col, hex.row))) return false;
    if (getOutsideEnemyCombatUnits(state, playerId, hex).length === 0) return false;
    return attackers.every((a) => {
      if (a.location.kind !== 'hex' || !isAdjacent(a.location, hex)) return false;
      const from = getHex(catalog.map, a.location.col, a.location.row);
      return Boolean(
        from && canUnitCrossHexsideForCombat(catalog.map, state, a.type, from, data, playerId),
      );
    });
  });

  const owner = (hex: HexCoord) => getOutsideEnemyCombatUnits(state, playerId, hex)[0]!.ownerPlayerId;
  return open.flatMap((a, i) =>
    open
      .slice(i + 1)
      .filter((b) => isAdjacent(a, b) && owner(a) === owner(b))
      .map((b) => [a, b] as const),
  );
}

export function isCounterEligibleToAttack(
  state: Pick<GameState, 'counters' | 'castles' | 'factions' | 'turnState' | 'round'>,
  counter: Counter,
  playerId: PlayerId,
): DomainResult<true> {
  if (counter.ownerPlayerId !== playerId) {
    return fail('You do not control this unit.', '25.7.1');
  }
  if (counter.location.kind !== 'hex') {
    return fail('Unit is not on the board (transported units cannot attack in regular combat).', '25.7.2.2');
  }
  if (counter.type !== 'army' && counter.type !== 'fleet' && counter.type !== 'monarch') {
    return fail('Only combat units (and accompanying monarchs) may participate in attacks.', '25.7');
  }
  if (counter.hasAttacked) {
    return fail('Each unit may attack at most once per turn.', '25.10.1');
  }
  if (counter.madeSiegeAttackThisTurn) {
    return fail('Units that made a siege attack cannot attack in combat.', '25.7.2.1');
  }
  if (counter.cannotActUntilRound !== null && state.round < counter.cannotActUntilRound) {
    return fail('Units activated via diplomacy cannot attack until next round.', '25.7.2.3');
  }
  if (counter.factionId !== 'mercenary') {
    if (state.turnState.badOmensFactionId === counter.factionId) {
      return fail('Bad Omens prevents this kingdom’s regulars from fighting this turn.', '8.2.4');
    }
    if (
      state.factions[counter.factionId]?.status === 'confused' ||
      state.turnState.deactivatedFactionIds.includes(counter.factionId)
    ) {
      return fail('Units of a confused or deactivating kingdom cannot initiate attacks.', '25.7.2.4');
    }
  }
  const alreadyDeclared = state.turnState.declaredAttacks.some((atk) =>
    atk.attackerCounterIds.includes(counter.id),
  );
  if (alreadyDeclared) {
    return fail('This unit is already assigned to another declared attack.', '25.10.1');
  }
  return ok(true);
}

/**
 * Step F.1: Declare an attack from one or more adjacent hexes onto a target enemy hex (Rule 25.5, 25.8-25.12).
 */
export function declareAttack(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  attackerCounterIds: readonly CounterId[],
  targetHex: HexCoord,
  additionalTargetHexes: readonly HexCoord[] = [],
): DomainResult<GameState> {
  if (state.phase !== 'playing' || state.stage !== 'combat') {
    return fail('Attacks may only be declared during Step F (Resolve Combat).', '7.2.7');
  }
  if (state.pendingDecisions.length > 0) {
    return fail('Resolve the pending decision first.', '25.5');
  }
  if (getActivePlayerId(state) !== playerId) {
    return fail('Only the active player may initiate attacks.', '25.1.1');
  }
  if (state.turnState.declarationsClosed) {
    return fail('Attack declarations are already closed; resolve declared battles now.', '25.5.1');
  }
  if (attackerCounterIds.length === 0) {
    return fail('Select at least one combat unit to declare an attack.', '25.1');
  }

  const targets = [targetHex, ...additionalTargetHexes];
  const targetKeys = targets.map((h) => hexKey(h.col, h.row));
  if (new Set(targetKeys).size !== targetKeys.length) {
    return fail('Each target hex may be listed only once.', '25.10.2');
  }
  if (targets.some((a, i) => targets.slice(i + 1).some((b) => !isAdjacent(a, b)))) {
    return fail('Stacks attacked together must all be adjacent to each other.', '25.12');
  }

  // Units may join a declared attack on the same hexes until declarations close.
  const joined = state.turnState.declaredAttacks.find((atk) => {
    const keys = getAttackTargetHexes(atk).map((h) => hexKey(h.col, h.row));
    return keys.length === targetKeys.length && targetKeys.every((k) => keys.includes(k));
  });
  if (!joined && targetKeys.some((k) => state.turnState.attackedHexKeys.includes(k))) {
    return fail('Each enemy hex may be attacked only once per player turn.', '25.10.2');
  }

  let defenderPlayerId: PlayerId | null = null;
  for (const hex of targets) {
    if (!getHex(catalog.map, hex.col, hex.row)) {
      return fail('Invalid target hex.', '25.8');
    }
    const defenders = getOutsideEnemyCombatUnits(state, playerId, hex);
    if (defenders.length === 0) {
      return fail(
        'No attackable enemy combat units outside castles in that hex (castles require a siege).',
        '25.8.1',
      );
    }
    const owner = defenders[0]!.ownerPlayerId!;
    if (defenderPlayerId !== null && owner !== defenderPlayerId) {
      return fail('Stacks attacked together must belong to the same player.', '25.12');
    }
    defenderPlayerId = owner;
  }

  const uniqueIds = Array.from(new Set(attackerCounterIds));
  let combatUnitCount = 0;

  for (const cid of uniqueIds) {
    const c = state.counters[cid];
    if (!c) return fail(`Unknown attacking unit "${cid}".`, '25.7');
    const elig = isCounterEligibleToAttack(state, c, playerId);
    if (!elig.ok) return elig;
    for (const hex of targets) {
      if (c.location.kind !== 'hex' || !isAdjacent(c.location, hex)) {
        return fail(`${c.name} is not adjacent to target hex (${hex.col}, ${hex.row}).`, '25.1.2');
      }
      const fromHexData = getHex(catalog.map, c.location.col, c.location.row);
      if (!fromHexData) {
        return fail(`Invalid origin hex for ${c.name}.`, '25.7');
      }
      // Cross-boundary check (Rule 25.11.4)
      const toHexData = getHex(catalog.map, hex.col, hex.row)!;
      if (!canUnitCrossHexsideForCombat(catalog.map, state, c.type, fromHexData, toHexData, playerId)) {
        return fail(
          c.type === 'fleet'
            ? 'Fleets cannot attack across all-land hexsides or into all-land hexes.'
            : 'Land units cannot attack across all-sea or all-lake hexsides.',
          c.type === 'fleet' ? '25.11.4.2' : '25.11.4.1',
        );
      }
    }
    if (c.type === 'army' || c.type === 'fleet') {
      combatUnitCount += 1;
    }
  }

  if (!joined && combatUnitCount === 0) {
    return fail('At least one combat unit (army or fleet) is required to attack (lone monarchs cannot attack).', '26.2');
  }

  const attack: DeclaredAttack = joined
    ? { ...joined, attackerCounterIds: [...joined.attackerCounterIds, ...uniqueIds] }
    : {
        id: `atk:${state.round}:${state.turnState.declaredAttacks.length + 1}`,
        attackerPlayerId: playerId,
        defenderPlayerId: defenderPlayerId!,
        attackerCounterIds: uniqueIds,
        targetHex,
        ...(additionalTargetHexes.length > 0 ? { additionalTargetHexes } : {}),
        resolved: false,
      };

  // Rule 17.13.6: Attacking occupying enemy forces in a plundered royal castle marks it contested
  let nextCastles = state.castles;
  for (const hex of targets) {
    const cityId = getHex(catalog.map, hex.col, hex.row)!.cityId;
    const targetCastle = cityId ? state.castles[cityId] : undefined;
    if (
      targetCastle &&
      targetCastle.isRoyal &&
      targetCastle.plundered &&
      targetCastle.controlledByPlayerId === defenderPlayerId &&
      state.factions[targetCastle.originalFactionId]?.status === 'allied' &&
      state.factions[targetCastle.originalFactionId]?.controllerPlayerId === playerId
    ) {
      nextCastles = {
        ...nextCastles,
        [targetCastle.id]: { ...targetCastle, occupiedRoyalContestedRound: state.round },
      };
    }
  }

  const where = targets.map((h) => `(${h.col}, ${h.row})`).join(' and ');
  return ok({
    ...state,
    castles: nextCastles,
    revision: state.revision + 1,
    turnState: {
      ...state.turnState,
      declaredAttacks: joined
        ? state.turnState.declaredAttacks.map((a) => (a.id === joined.id ? attack : a))
        : [...state.turnState.declaredAttacks, attack],
      attackedHexKeys: joined
        ? state.turnState.attackedHexKeys
        : [...state.turnState.attackedHexKeys, ...targetKeys],
    },
    log: [
      ...state.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId,
        stage: 'combat',
        message: joined
          ? `${state.players[playerId]!.name} added ${combatUnitCount} unit(s) to the attack on ${where}.`
          : `${state.players[playerId]!.name} declared attack (${combatUnitCount} unit(s)) on ${where}.`,
        ruleRef: '25.5.1',
      },
    ],
    nextLogId: state.nextLogId + 1,
  });
}

/**
 * Rule 25.12.1: If any combat unit in a hex attacks, all eligible combat units in that hex
 * that have a legal attack target must be assigned to an attack before closing declarations.
 */
export function findUnassignedMandatoryAttackers(
  state: Pick<GameState, 'counters' | 'castles' | 'factions' | 'turnState' | 'round'>,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
): Counter[] {
  const attackingHexTargets = new Map<string, Set<string>>();
  for (const atk of state.turnState.declaredAttacks) {
    if (atk.attackerPlayerId !== playerId) continue;
    const targetKeys = getAttackTargetHexes(atk).map((h) => hexKey(h.col, h.row));
    for (const cid of atk.attackerCounterIds) {
      const c = state.counters[cid];
      if (!c || (c.type !== 'army' && c.type !== 'fleet') || c.location.kind !== 'hex') continue;
      const hKey = hexKey(c.location.col, c.location.row);
      const targets = attackingHexTargets.get(hKey) ?? new Set<string>();
      targetKeys.forEach((k) => targets.add(k));
      attackingHexTargets.set(hKey, targets);
    }
  }

  if (attackingHexTargets.size === 0) return [];

  const unassigned: Counter[] = [];
  for (const [hKey, existingTargetKeys] of attackingHexTargets.entries()) {
    const [cs, rs] = hKey.split(',');
    const col = Number(cs);
    const row = Number(rs);
    const originHex = getHex(catalog.map, col, row);
    if (!originHex) continue;
    const neighbors = getNeighborCoords(catalog.map, col, row);

    for (const c of Object.values(state.counters)) {
      if (c.ownerPlayerId !== playerId) continue;
      if (c.type !== 'army' && c.type !== 'fleet') continue;
      if (c.location.kind !== 'hex' || c.location.col !== col || c.location.row !== row) continue;
      if (!isCounterEligibleToAttack(state, c, playerId).ok) continue;

      const hasLegalTarget = neighbors.some((nb) => {
        const nbKey = hexKey(nb.col, nb.row);
        const nbHex = getHex(catalog.map, nb.col, nb.row);
        if (!nbHex) return false;
        if (!canUnitCrossHexsideForCombat(catalog.map, state, c.type, originHex, nbHex, playerId)) {
          return false;
        }
        if (existingTargetKeys.has(nbKey)) {
          return true;
        }
        return (
          !state.turnState.attackedHexKeys.includes(nbKey) &&
          getOutsideEnemyCombatUnits(state, playerId, nb).length > 0
        );
      });

      if (hasLegalTarget) {
        unassigned.push(c);
      }
    }
  }

  return unassigned;
}

/**
 * Step F.2: Close attack declarations before resolving any battle (Rule 25.5.1, 25.12.1).
 */
export function closeAttackDeclarations(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
): DomainResult<GameState> {
  if (state.phase !== 'playing' || state.stage !== 'combat') {
    return fail('Can only close attack declarations during Step F (Combat).', '25.5.1');
  }
  if (getActivePlayerId(state) !== playerId) {
    return fail('Only the active player may close attack declarations.', '25.5.1');
  }
  if (state.turnState.declarationsClosed) {
    return fail('Attack declarations are already closed.', '25.5.1');
  }
  if (state.turnState.declaredAttacks.length === 0) {
    return fail('No attacks have been declared; you may end your turn directly.', '25.1.3');
  }

  const unassigned = findUnassignedMandatoryAttackers(state, catalog, playerId);
  if (unassigned.length > 0) {
    return fail(
      `All eligible combat units in an attacking hex must attack (unassigned: ${unassigned.map((u) => u.name).join(', ')}).`,
      '25.12.1',
    );
  }

  return ok({
    ...state,
    revision: state.revision + 1,
    turnState: {
      ...state.turnState,
      declarationsClosed: true,
    },
    log: [
      ...state.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId,
        stage: 'combat',
        message: `${state.players[playerId]!.name} closed attack declarations (${state.turnState.declaredAttacks.length} battle(s) to resolve).`,
        ruleRef: '25.5.1',
      },
    ],
    nextLogId: state.nextLogId + 1,
  });
}

export interface RetreatDisplacementInfo {
  readonly displacedCounterIds: readonly CounterId[];
  readonly displacedTo: HexCoord;
}

export interface LegalRetreatOptions {
  readonly legalDestinations: HexCoord[];
  readonly displacementByDestKey: Record<string, RetreatDisplacementInfo>;
}

export function listLegalRetreatOptions(
  state: GameState,
  catalog: ReferenceCatalog,
  defenderPlayerId: PlayerId,
  fromHex: HexCoord,
  defendingUnits: readonly Counter[],
): LegalRetreatOptions {
  const fromHexData = getHex(catalog.map, fromHex.col, fromHex.row);
  if (!fromHexData) return { legalDestinations: [], displacementByDestKey: {} };

  const normalDestinations: HexCoord[] = [];

  // Rule 17.4.4: Defenders outside their own intact, unbesieged castle may retreat inside the castle
  if (fromHexData.cityId) {
    const ownCastle = state.castles[fromHexData.cityId];
    if (
      ownCastle &&
      !ownCastle.plundered &&
      ownCastle.controlledByPlayerId === defenderPlayerId &&
      !state.activeSieges[ownCastle.id] &&
      defendingUnits.every((u) => u.type !== 'fleet' || ownCastle.isPort) &&
      canEndMovementAtHex(state, defenderPlayerId, defendingUnits, fromHex.col, fromHex.row).ok
    ) {
      normalDestinations.push({ col: fromHex.col, row: fromHex.row });
    }
  }

  // Rule 25.2.4: Normal adjacent non-enemy destinations
  for (const nb of getNeighborCoords(catalog.map, fromHex.col, fromHex.row)) {
    const nbHex = getHex(catalog.map, nb.col, nb.row);
    if (!nbHex) continue;
    const terrainOk = defendingUnits.every((u) =>
      canUnitRetreatAcrossHexside(catalog.map, state, u.type, fromHexData, nbHex, defenderPlayerId),
    );
    if (!terrainOk) continue;
    if (canEndMovementAtHex(state, defenderPlayerId, defendingUnits, nb.col, nb.row).ok) {
      normalDestinations.push(nb);
    }
  }

  // Rule 25.2.6: Displacement is only allowed if no non-displacing retreat option exists
  if (normalDestinations.length > 0) {
    return { legalDestinations: normalDestinations, displacementByDestKey: {} };
  }

  // Rule 25.2.6-25.2.8: Allied unit displacement fallback
  const retreatingKingdoms = new Set<FactionId>();
  for (const u of defendingUnits) {
    if (!u.isMercenary && u.factionId !== 'mercenary' && u.type !== 'ambassador') {
      retreatingKingdoms.add(u.factionId);
    }
  }
  if (retreatingKingdoms.size !== 1) {
    return { legalDestinations: [], displacementByDestKey: {} };
  }
  const retreatingKingdom = Array.from(retreatingKingdoms)[0]!;

  const displacementDestinations: HexCoord[] = [];
  const displacementByDestKey: Record<string, RetreatDisplacementInfo> = {};

  for (const nb of getNeighborCoords(catalog.map, fromHex.col, fromHex.row)) {
    const nbHex = getHex(catalog.map, nb.col, nb.row);
    if (!nbHex) continue;
    const terrainOk = defendingUnits.every((u) =>
      canUnitRetreatAcrossHexside(catalog.map, state, u.type, fromHexData, nbHex, defenderPlayerId),
    );
    if (!terrainOk) continue;
    if (hasEnemyCombatUnitAtHex(state, defenderPlayerId, nb)) continue;
    if (nbHex.cityId && state.activeSieges[nbHex.cityId]) continue;

    const displacedUnits = getCountersAtHex(state, nb.col, nb.row).filter(
      (c) =>
        c.ownerPlayerId === defenderPlayerId &&
        !c.isMercenary &&
        c.factionId !== 'mercenary' &&
        c.factionId !== retreatingKingdom &&
        c.type !== 'ambassador',
    );
    if (displacedUnits.length === 0) continue;

    const legalDispDests: HexCoord[] = [];
    for (const dispDest of getNeighborCoords(catalog.map, nb.col, nb.row)) {
      // Rule 25.2.8: Two stacks may not simply trade places
      if (dispDest.col === fromHex.col && dispDest.row === fromHex.row) continue;
      // Rule 25.2.7: Displaced units must move to an unoccupied adjacent hex (ignoring ambassadors)
      const occupants = getCountersAtHex(state, dispDest.col, dispDest.row);
      if (!occupants.every((c) => c.type === 'ambassador')) continue;

      const dispHex = getHex(catalog.map, dispDest.col, dispDest.row);
      if (!dispHex) continue;
      if (dispHex.cityId && state.activeSieges[dispHex.cityId]) continue;

      const dispTerrainOk = displacedUnits.every((du) =>
        canUnitRetreatAcrossHexside(catalog.map, state, du.type, nbHex, dispHex, defenderPlayerId),
      );
      if (dispTerrainOk) {
        legalDispDests.push(dispDest);
      }
    }

    if (legalDispDests.length > 0) {
      const displacedCapital = catalog.factions.get(
        displacedUnits[0]!.factionId as FactionId,
      )?.capitalCoord;
      legalDispDests.sort((a, b) => {
        if (displacedCapital) {
          const distDiff = hexDistance(a, displacedCapital) - hexDistance(b, displacedCapital);
          if (distDiff !== 0) return distDiff;
        }
        return a.col !== b.col ? a.col - b.col : a.row - b.row;
      });
      displacementDestinations.push(nb);
      displacementByDestKey[hexKey(nb.col, nb.row)] = {
        displacedCounterIds: displacedUnits.map((u) => u.id),
        displacedTo: legalDispDests[0]!,
      };
    }
  }

  return {
    legalDestinations: displacementDestinations,
    displacementByDestKey,
  };
}

export function listLegalRetreatDestinations(
  state: GameState,
  catalog: ReferenceCatalog,
  defenderPlayerId: PlayerId,
  fromHex: HexCoord,
  defendingUnits: readonly Counter[],
): HexCoord[] {
  return listLegalRetreatOptions(state, catalog, defenderPlayerId, fromHex, defendingUnits)
    .legalDestinations;
}

function eliminateCounters(
  state: GameState,
  catalog: ReferenceCatalog,
  counterIds: readonly CounterId[],
  opposingPlayerId: PlayerId,
): { readonly state: GameState; readonly fateNotes: string[]; readonly vpAwards: VpAwardRecord[] } {
  const nextCounters = { ...state.counters };
  const affectedHexKeys = new Set<string>();
  const adriftMonarchIds: CounterId[] = [];

  for (const id of counterIds) {
    const c = nextCounters[id];
    if (!c) continue;
    if (c.location.kind === 'hex') {
      affectedHexKeys.add(hexKey(c.location.col, c.location.row));
    }
    nextCounters[id] = {
      ...c,
      ownerPlayerId: c.isMercenary ? null : c.ownerPlayerId,
      location: c.isMercenary ? { kind: 'reserve' } : { kind: 'eliminated' },
    };
    // Eliminate combat cargo aboard destroyed fleet (Rule 25.6.1); monarchs roll Adrift at Sea fate (Rule 27)
    if (c.type === 'fleet') {
      for (const passenger of Object.values(nextCounters)) {
        if (passenger.location.kind === 'aboardFleet' && passenger.location.fleetId === id) {
          if (passenger.type === 'monarch') {
            adriftMonarchIds.push(passenger.id);
          } else {
            nextCounters[passenger.id] = {
              ...passenger,
              ownerPlayerId: passenger.isMercenary ? null : passenger.ownerPlayerId,
              location: passenger.isMercenary ? { kind: 'reserve' } : { kind: 'eliminated' },
            };
          }
        }
      }
    }
  }

  let nextState: GameState = { ...state, counters: nextCounters };
  const fateNotes: string[] = [];
  const vpAwards: VpAwardRecord[] = [];

  // Rule 27.1-27.3: Monarchs aboard destroyed fleets roll Leader Fate (surviving -> Isle of Fright)
  for (const mid of adriftMonarchIds) {
    const res = resolveMonarchFateRoll(nextState, catalog, mid, opposingPlayerId, {
      adriftAtSea: true,
    });
    nextState = res.state;
    if (res.summary) fateNotes.push(res.summary);
    if (res.vpAward) vpAwards.push(res.vpAward);
  }

  // Rule 26.6.1.1: Any monarch stacked in a hex where friendly units were lost in combat rolls Leader Fate
  for (const hKey of affectedHexKeys) {
    const [cs, rs] = hKey.split(',');
    const col = Number(cs);
    const row = Number(rs);
    const monarchs = Object.values(nextState.counters).filter(
      (c) =>
        c.type === 'monarch' &&
        c.location.kind === 'hex' &&
        c.location.col === col &&
        c.location.row === row &&
        c.ownerPlayerId !== null &&
        c.ownerPlayerId !== opposingPlayerId,
    );
    for (const m of monarchs) {
      const res = resolveMonarchFateRoll(nextState, catalog, m.id, opposingPlayerId);
      nextState = res.state;
      if (res.summary) fateNotes.push(res.summary);
      if (res.vpAward) vpAwards.push(res.vpAward);
    }
  }

  return { state: nextState, fateNotes, vpAwards };
}

function finalizeBattleAndCheckAdvance(
  state: GameState,
  catalog: ReferenceCatalog,
  attack: DeclaredAttack,
): GameState {
  const nextDeclared = state.turnState.declaredAttacks.map((a) =>
    a.id === attack.id ? { ...a, resolved: true } : a,
  );
  const nextCounters = { ...state.counters };
  for (const cid of attack.attackerCounterIds) {
    const c = nextCounters[cid];
    if (c && c.location.kind === 'hex') {
      nextCounters[cid] = { ...c, hasAttacked: true };
    }
  }

  const targets = getAttackTargetHexes(attack);
  const vacated = targets.filter(
    (hex) =>
      getOutsideEnemyCombatUnits(
        { ...state, counters: nextCounters },
        attack.attackerPlayerId,
        hex,
      ).length === 0,
  );
  const advances: GameState['pendingDecisions'][number][] = [];
  const reliefCastleFor = (hex: HexCoord) =>
    Object.values(state.castles).find(
      (cas) =>
        !cas.plundered &&
        cas.controlledByPlayerId === attack.attackerPlayerId &&
        Boolean(state.activeSieges[cas.id]) &&
        isAdjacent(hex, cas),
    );

  for (const targetHex of vacated) {
    const targetHexData = getHex(catalog.map, targetHex.col, targetHex.row);
    const survivingAttackers =
      targetHexData && !isIntactNonFriendlyCastle(targetHexData, state, attack.attackerPlayerId)
        ? attack.attackerCounterIds.filter((id) => {
            const c = nextCounters[id];
            if (!c || c.location.kind !== 'hex') return false;
            const fromHexData = getHex(catalog.map, c.location.col, c.location.row);
            if (!fromHexData) return false;
            return canUnitRetreatAcrossHexside(
              catalog.map,
              state,
              c.type,
              fromHexData,
              targetHexData,
              attack.attackerPlayerId,
            );
          })
        : [];
    if (survivingAttackers.length === 0) continue;

    const reliefCastle = reliefCastleFor(targetHex);
    const reliefHexData = reliefCastle
      ? getHex(catalog.map, reliefCastle.col, reliefCastle.row)
      : undefined;
    const canRelieveViaTarget = Boolean(
      reliefCastle &&
        reliefHexData &&
        targetHexData &&
        survivingAttackers.some((id) => {
          const c = nextCounters[id];
          if (!c || c.location.kind !== 'hex') return false;
          if (c.location.col === reliefCastle.col && c.location.row === reliefCastle.row) {
            return false;
          }
          return canUnitRetreatAcrossHexside(
            catalog.map,
            state,
            c.type,
            targetHexData,
            reliefHexData,
            attack.attackerPlayerId,
          );
        }),
    );

    advances.push({
      id: `combat:advance:${attack.id}${targets.length > 1 ? `:${hexKey(targetHex.col, targetHex.row)}` : ''}`,
      kind: 'combat_advance_choice',
      playerId: attack.attackerPlayerId,
      attackId: attack.id,
      targetHex,
      eligibleCounterIds: survivingAttackers,
      ...(canRelieveViaTarget && reliefCastle ? { reliefCastleId: reliefCastle.id } : {}),
      ruleRef: canRelieveViaTarget ? '17.12.2' : '25.13',
    });
  }

  const reliefCastle = targets.map(reliefCastleFor).find(Boolean);
  const reliefHexData = reliefCastle
    ? getHex(catalog.map, reliefCastle.col, reliefCastle.row)
    : undefined;
  if (vacated.length === 0 && reliefCastle && reliefHexData) {
    // Rule 17.12.1: Relieving force adjacent to besieged castle may enter castle even if besiegers weren't wiped
    const directReliefIds = attack.attackerCounterIds.filter((id) => {
      const c = nextCounters[id];
      if (!c || c.location.kind !== 'hex') return false;
      if (c.location.col === reliefCastle.col && c.location.row === reliefCastle.row) return false;
      if (!isAdjacent(c.location, reliefCastle)) return false;
      const fromHexData = getHex(catalog.map, c.location.col, c.location.row);
      if (!fromHexData) return false;
      return canUnitRetreatAcrossHexside(
        catalog.map,
        state,
        c.type,
        fromHexData,
        reliefHexData,
        attack.attackerPlayerId,
      );
    });
    if (directReliefIds.length > 0) {
      advances.push(
        {
          id: `combat:relief:${attack.id}`,
          kind: 'combat_advance_choice',
          playerId: attack.attackerPlayerId,
          attackId: attack.id,
          targetHex: { col: reliefCastle.col, row: reliefCastle.row },
          eligibleCounterIds: directReliefIds,
          reliefCastleId: reliefCastle.id,
          ruleRef: '17.12.1',
        },
      );
    }
  }

  return {
    ...state,
    counters: nextCounters,
    turnState: {
      ...state.turnState,
      declaredAttacks: nextDeclared,
    },
    pendingDecisions: [...advances, ...state.pendingDecisions],
  };
}

export interface CombatMathBreakdown {
  readonly attackerUnitCount: number;
  readonly defenderUnitCount: number;
  readonly mountainPassDoubled: boolean;
  readonly effectiveDefenderStrength: number;
  readonly ratioAttackerMod: number;
  readonly ratioDefenderMod: number;
  readonly mountainDefenderBonus: number;
  readonly attackerPersonalityMod: number;
  readonly attackerPersonalityNotes: readonly string[];
  readonly defenderPersonalityMod: number;
  readonly defenderPersonalityNotes: readonly string[];
  readonly attackerCastawayPenalty: number;
  readonly defenderCastawayPenalty: number;
  readonly totalAttackerMod: number;
  readonly totalDefenderMod: number;
}

/**
 * Glass-Box combat modifier breakdown (compatible with both GameState and PlayerView).
 */
export function computeCombatMath(
  state: Pick<GameState, 'counters' | 'factions'> & {
    readonly players: Readonly<Record<PlayerId, Pick<PlayerState, 'homeFactionId'>>>;
  },
  catalog: ReferenceCatalog,
  attackerCounterIds: readonly CounterId[],
  targetHex: HexCoord,
  defenderPlayerId: PlayerId,
  additionalTargetHexes: readonly HexCoord[] = [],
): CombatMathBreakdown | null {
  const targets = [targetHex, ...additionalTargetHexes].map((hex) => ({
    hex,
    data: getHex(catalog.map, hex.col, hex.row),
  }));
  if (targets.some((t) => !t.data)) return null;

  const attackers = attackerCounterIds
    .map((id) => state.counters[id])
    .filter((c): c is Counter => Boolean(c && c.location.kind === 'hex'));
  const attackingCombat = attackers.filter((c) => c.type === 'army' || c.type === 'fleet');

  const allDefendersAtHex = Object.values(state.counters).filter(
    (c) =>
      c.ownerPlayerId === defenderPlayerId &&
      c.location.kind === 'hex' &&
      targets.some(
        ({ hex }) =>
          c.location.kind === 'hex' && c.location.col === hex.col && c.location.row === hex.row,
      ) &&
      !c.location.insideCastle,
  );
  const defendingCombat = allDefendersAtHex.filter((c) => c.type === 'army' || c.type === 'fleet');

  if (attackingCombat.length === 0 || defendingCombat.length === 0) {
    return null;
  }

  // Each stack keeps its own pass doubling; the mountain +1 needs every defender in mountains.
  const inPass = (c: Counter) =>
    targets.some(
      ({ hex, data }) =>
        c.location.kind === 'hex' &&
        c.location.col === hex.col &&
        c.location.row === hex.row &&
        hasTerrain(data!, 'mountain_pass'),
    );
  const mountainPassDoubled = defendingCombat.some(inPass);
  const attStrength = attackingCombat.length;
  const effectiveDefenderStrength =
    defendingCombat.length + defendingCombat.filter(inPass).length;

  let ratioAttackerMod = 0;
  let ratioDefenderMod = 0;
  if (attStrength > effectiveDefenderStrength) {
    ratioAttackerMod = Math.floor(attStrength / effectiveDefenderStrength) - 1;
  } else if (effectiveDefenderStrength > attStrength) {
    ratioDefenderMod = Math.max(1, Math.floor(effectiveDefenderStrength / attStrength) - 1);
  }

  const mountainDefenderBonus = targets.every((t) => hasTerrain(t.data!, 'mountain')) ? 1 : 0;
  const attPers = explainPersonalityCombatModifier(
    state,
    attackers.map((c) => c.id),
  );
  const defPers = explainPersonalityCombatModifier(
    state,
    allDefendersAtHex.map((c) => c.id),
  );
  const attackerCastawayPenalty = hasCastawayMonarchPenalty(
    state,
    attackingCombat.map((c) => c.id),
  )
    ? -1
    : 0;
  const defenderCastawayPenalty = hasCastawayMonarchPenalty(
    state,
    defendingCombat.map((c) => c.id),
  )
    ? -1
    : 0;

  return {
    attackerUnitCount: attStrength,
    defenderUnitCount: defendingCombat.length,
    mountainPassDoubled,
    effectiveDefenderStrength,
    ratioAttackerMod,
    ratioDefenderMod,
    mountainDefenderBonus,
    attackerPersonalityMod: attPers.total,
    attackerPersonalityNotes: attPers.notes,
    defenderPersonalityMod: defPers.total,
    defenderPersonalityNotes: defPers.notes,
    attackerCastawayPenalty,
    defenderCastawayPenalty,
    totalAttackerMod: ratioAttackerMod + attPers.total + attackerCastawayPenalty,
    totalDefenderMod:
      ratioDefenderMod + mountainDefenderBonus + defPers.total + defenderCastawayPenalty,
  };
}

function executeCombatDiceRoll(
  state: GameState,
  catalog: ReferenceCatalog,
  attack: DeclaredAttack,
): GameState {
  const math = computeCombatMath(
    state,
    catalog,
    attack.attackerCounterIds,
    attack.targetHex,
    attack.defenderPlayerId,
    attack.additionalTargetHexes,
  );
  if (!math) {
    return finalizeBattleAndCheckAdvance(state, catalog, attack);
  }

  const attackers = attack.attackerCounterIds
    .map((id) => state.counters[id])
    .filter((c): c is Counter => Boolean(c && c.location.kind === 'hex'));
  const attackingCombat = attackers.filter((c) => c.type === 'army' || c.type === 'fleet');
  const defendingCombat = getAttackDefenders(state, attack);

  const attStrength = math.attackerUnitCount;
  const defStrength = math.effectiveDefenderStrength;
  const attMod = math.totalAttackerMod;
  const defMod = math.totalDefenderMod;

  const attRoll = rollDie(state.rng, 6);
  const defRoll = rollDie(attRoll.rng, 6);
  const attTotal = attRoll.value + attMod;
  const defTotal = defRoll.value + defMod;

  let attLosses = 0;
  let defLosses = 0;
  if (attTotal > defTotal) {
    defLosses = Math.min(defendingCombat.length, attTotal - defTotal);
  } else if (defTotal > attTotal) {
    attLosses = Math.min(attackingCombat.length, defTotal - attTotal);
  } else {
    // Rule 25.3.4: Tie -> both sides lose equal to the tied die result (clamped >= 1)
    const tieLoss = Math.max(1, attTotal);
    attLosses = Math.min(attackingCombat.length, tieLoss);
    defLosses = Math.min(defendingCombat.length, tieLoss);
  }

  const defDetailParts = [
    ...(math.mountainPassDoubled ? ['2× pass'] : []),
    ...(math.mountainDefenderBonus > 0 ? ['+1 mountain'] : []),
    ...(math.ratioDefenderMod > 0 ? [`+${math.ratioDefenderMod} ratio`] : []),
    ...(math.defenderCastawayPenalty < 0 ? ['Castaway monarch (-1)'] : []),
    ...math.defenderPersonalityNotes,
  ];
  const attDetailParts = [
    ...(math.ratioAttackerMod > 0 ? [`+${math.ratioAttackerMod} ratio`] : []),
    ...(math.attackerCastawayPenalty < 0 ? ['Castaway monarch (-1)'] : []),
    ...math.attackerPersonalityNotes,
  ];
  const attDetail = attDetailParts.length > 0 ? ` [${attDetailParts.join(', ')}]` : '';
  const defDetail = defDetailParts.length > 0 ? ` [${defDetailParts.join(', ')}]` : '';

  let nextState: GameState = {
    ...state,
    rng: defRoll.rng,
    log: [
      ...state.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId: attack.attackerPlayerId,
        stage: 'combat',
        message: `Battle at ${getAttackTargetHexes(attack).map((h) => `(${h.col}, ${h.row})`).join(' and ')}: Attacker (${attStrength})${attDetail} rolled ${attRoll.value}${attMod >= 0 ? `+${attMod}` : attMod}=${attTotal} vs Defender (${defStrength})${defDetail} rolled ${defRoll.value}${defMod >= 0 ? `+${defMod}` : defMod}=${defTotal} → Losses: Att ${attLosses}, Def ${defLosses}.`,
        ruleRef: '25.3',
      },
    ],
    nextLogId: state.nextLogId + 1,
  };

  // Apply automatic total wipes; prompt owner via PendingDecision whenever partial loss selection is needed
  const fateNotes: string[] = [];
  const vpAwards: VpAwardRecord[] = [];
  let pendingAttChoice = false;
  let pendingDefChoice = false;

  if (attLosses >= attackingCombat.length && attLosses > 0) {
    const res = eliminateCounters(
      nextState,
      catalog,
      attackingCombat.map((c) => c.id),
      attack.defenderPlayerId,
    );
    nextState = res.state;
    fateNotes.push(...res.fateNotes);
    vpAwards.push(...res.vpAwards);
  } else if (attLosses > 0) {
    pendingAttChoice = true;
  }

  if (defLosses >= defendingCombat.length && defLosses > 0) {
    const res = eliminateCounters(
      nextState,
      catalog,
      defendingCombat.map((c) => c.id),
      attack.attackerPlayerId,
    );
    nextState = res.state;
    fateNotes.push(...res.fateNotes);
    vpAwards.push(...res.vpAwards);
  } else if (defLosses > 0) {
    pendingDefChoice = true;
  }

  if (fateNotes.length > 0 || vpAwards.length > 0) {
    nextState = {
      ...nextState,
      log: [
        ...nextState.log,
        {
          id: nextState.nextLogId,
          round: nextState.round,
          playerId: attack.attackerPlayerId,
          stage: 'combat',
          message: fateNotes.join(' '),
          ruleRef: '26.6',
          ...(vpAwards.length > 0 ? { vpAwards } : {}),
        },
      ],
      nextLogId: nextState.nextLogId + 1,
    };
  }

  if (pendingAttChoice) {
    return {
      ...nextState,
      pendingDecisions: [
        {
          id: `combat:casualties:att:${attack.id}`,
          kind: 'combat_casualty_choice',
          playerId: attack.attackerPlayerId,
          attackId: attack.id,
          side: 'attacker',
          requiredLosses: attLosses,
          eligibleCounterIds: attackingCombat.map((c) => c.id),
          targetHex: attack.targetHex,
          attackerCounterIds: attack.attackerCounterIds,
          defenderPlayerId: attack.defenderPlayerId,
          pendingDefenderLosses: pendingDefChoice ? defLosses : 0,
          ruleRef: '25.3.5',
        },
        ...nextState.pendingDecisions,
      ],
    };
  }

  if (pendingDefChoice) {
    return {
      ...nextState,
      pendingDecisions: [
        {
          id: `combat:casualties:def:${attack.id}`,
          kind: 'combat_casualty_choice',
          playerId: attack.defenderPlayerId,
          attackId: attack.id,
          side: 'defender',
          requiredLosses: defLosses,
          eligibleCounterIds: defendingCombat.map((c) => c.id),
          targetHex: attack.targetHex,
          attackerCounterIds: attack.attackerCounterIds,
          defenderPlayerId: attack.defenderPlayerId,
          pendingDefenderLosses: 0,
          ruleRef: '25.3.5',
        },
        ...nextState.pendingDecisions,
      ],
    };
  }

  return finalizeBattleAndCheckAdvance(nextState, catalog, attack);
}

/**
 * Step F.3: Attacker selects an unresolved battle to execute (Rule 25.5.2).
 * Offers Retreat Before Combat to the defender if legal destinations exist.
 */
export function resolveBattle(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  attackId: string,
): DomainResult<GameState> {
  if (state.phase !== 'playing' || state.stage !== 'combat') {
    return fail('Battles are resolved during Step F (Combat).', '25.5');
  }
  if (state.pendingDecisions.length > 0) {
    return fail('Resolve the pending decision first.', '25.5');
  }
  if (getActivePlayerId(state) !== playerId) {
    return fail('Only the active player may select the next battle to resolve.', '25.5.2');
  }
  if (!state.turnState.declarationsClosed) {
    return fail('Close attack declarations before resolving any battle.', '25.5.1');
  }

  const attack = state.turnState.declaredAttacks.find((a) => a.id === attackId);
  if (!attack) {
    return fail(`Declared attack "${attackId}" not found.`, '25.5');
  }
  if (attack.resolved) {
    return fail('That battle has already been resolved.', '25.5');
  }

  return ok({
    ...continueBattle(state, catalog, attack),
    revision: state.revision + 1,
  });
}

/**
 * Offers each target stack its one chance to retreat (Rule 25.2), then fights whoever is left.
 */
function continueBattle(
  state: GameState,
  catalog: ReferenceCatalog,
  attack: DeclaredAttack,
): GameState {
  if (getAttackDefenders(state, attack).length === 0) {
    return finalizeBattleAndCheckAdvance(state, catalog, attack);
  }

  const targets = getAttackTargetHexes(attack);
  const targetKeys = new Set(targets.map((h) => hexKey(h.col, h.row)));
  const offered = attack.retreatOfferedHexKeys ?? [];

  for (const hex of targets) {
    const key = hexKey(hex.col, hex.row);
    if (offered.includes(key)) continue;
    const allDefenders = getCountersAtHex(state, hex.col, hex.row).filter(
      (c) =>
        c.ownerPlayerId === attack.defenderPlayerId &&
        c.location.kind === 'hex' &&
        !c.location.insideCastle,
    );
    if (!allDefenders.some((c) => c.type === 'army' || c.type === 'fleet')) continue;
    if (!allDefenders.every((c) => !c.hasRetreated)) continue;

    const options = listLegalRetreatOptions(
      state,
      catalog,
      attack.defenderPlayerId,
      hex,
      allDefenders,
    );
    // A stack cannot escape a combined attack by moving into another of its target hexes.
    const legalDestinations = options.legalDestinations.filter((d) => {
      const dKey = hexKey(d.col, d.row);
      if (dKey === key) return true;
      const displacedTo = options.displacementByDestKey[dKey]?.displacedTo;
      return (
        !targetKeys.has(dKey) &&
        !(displacedTo && targetKeys.has(hexKey(displacedTo.col, displacedTo.row)))
      );
    });
    if (legalDestinations.length === 0) continue;

    const hasDisplacements = Object.keys(options.displacementByDestKey).length > 0;
    return {
      ...state,
      turnState: {
        ...state.turnState,
        declaredAttacks: state.turnState.declaredAttacks.map((a) =>
          a.id === attack.id ? { ...a, retreatOfferedHexKeys: [...offered, key] } : a,
        ),
      },
      pendingDecisions: [
        {
          id: `combat:retreat:${attack.id}${targets.length > 1 ? `:${key}` : ''}`,
          kind: 'combat_retreat_choice',
          playerId: attack.defenderPlayerId,
          attackId: attack.id,
          targetHex: hex,
          defenderCounterIds: allDefenders.map((c) => c.id),
          legalDestinations,
          ...(hasDisplacements ? { displacementByDestKey: options.displacementByDestKey } : {}),
          ruleRef: '25.2',
        },
        ...state.pendingDecisions,
      ],
    };
  }

  return executeCombatDiceRoll(state, catalog, attack);
}

function applyRetreatMovement(
  counters: Readonly<Record<CounterId, Counter>>,
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  retreatingIds: readonly CounterId[],
  destination: HexCoord,
  targetHex: HexCoord,
  displacementInfo?: RetreatDisplacementInfo,
): {
  readonly counters: Record<CounterId, Counter>;
  readonly displaced: boolean;
  readonly insideOwnCastle: boolean;
} {
  const isInsideOwnCastle = destination.col === targetHex.col && destination.row === targetHex.row;
  const destHex = getHex(catalog.map, destination.col, destination.row);
  const destCastle = destHex?.cityId ? state.castles[destHex.cityId] : undefined;
  const insideCastle =
    isInsideOwnCastle ||
    Boolean(destCastle && !destCastle.plundered && destCastle.controlledByPlayerId === playerId);

  const nextCounters: Record<CounterId, Counter> = { ...counters };
  for (const cid of retreatingIds) {
    const c = nextCounters[cid];
    if (!c) continue;
    nextCounters[cid] = {
      ...c,
      location: { kind: 'hex', col: destination.col, row: destination.row, insideCastle },
      hasRetreated: true,
      heldFromSiege: true,
    };
  }

  let displaced = false;
  if (displacementInfo) {
    const retreatingNonMercFactions = new Set(
      retreatingIds
        .map((id) => nextCounters[id])
        .filter(
          (c): c is Counter =>
            Boolean(c && !c.isMercenary && c.factionId !== 'mercenary' && c.type !== 'ambassador'),
        )
        .map((c) => c.factionId),
    );
    const sameKingdomAsDisplaced = displacementInfo.displacedCounterIds.some((did) => {
      const dc = nextCounters[did];
      return dc && retreatingNonMercFactions.has(dc.factionId);
    });
    // Displacement only triggers if retreating stack includes non-mercenary units of a different kingdom
    const needsDisplacement =
      retreatingNonMercFactions.size > 0 && !sameKingdomAsDisplaced;
    if (needsDisplacement) {
      const dispHex = getHex(
        catalog.map,
        displacementInfo.displacedTo.col,
        displacementInfo.displacedTo.row,
      );
      const dispCastle = dispHex?.cityId ? state.castles[dispHex.cityId] : undefined;
      const dispInsideCastle = Boolean(
        dispCastle && !dispCastle.plundered && dispCastle.controlledByPlayerId === playerId,
      );
      for (const did of displacementInfo.displacedCounterIds) {
        const dc = nextCounters[did];
        if (!dc) continue;
        nextCounters[did] = {
          ...dc,
          heldFromSiege: true,
          location: {
            kind: 'hex',
            col: displacementInfo.displacedTo.col,
            row: displacementInfo.displacedTo.row,
            insideCastle: dispInsideCastle,
          },
        };
        displaced = true;
      }
    }
  }

  return { counters: nextCounters, displaced, insideOwnCastle: isInsideOwnCastle };
}

export function resolveRetreatChoice(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  attemptRetreat: boolean,
  destination?: HexCoord,
): DomainResult<GameState> {
  const decision = state.pendingDecisions[0];
  if (!decision || decision.kind !== 'combat_retreat_choice') {
    return fail('No retreat decision is currently active.', '25.2');
  }
  if (decision.playerId !== playerId) {
    return fail('Only the defending player may decide whether to retreat.', '25.2');
  }

  const attack = state.turnState.declaredAttacks.find((a) => a.id === decision.attackId);
  if (!attack) {
    throw new Error(`Missing declared attack ${decision.attackId}`);
  }

  const stateWithoutDecision: GameState = {
    ...state,
    revision: state.revision + 1,
    pendingDecisions: state.pendingDecisions.slice(1),
  };

  if (!attemptRetreat) {
    const logged: GameState = {
      ...stateWithoutDecision,
      log: [
        ...stateWithoutDecision.log,
        {
          id: stateWithoutDecision.nextLogId,
          round: stateWithoutDecision.round,
          playerId,
          stage: 'combat',
          message: `${state.players[playerId]!.name} stood ground at (${decision.targetHex.col}, ${decision.targetHex.row}).`,
          ruleRef: '25.2',
        },
      ],
      nextLogId: stateWithoutDecision.nextLogId + 1,
    };
    return ok(continueBattle(logged, catalog, attack));
  }

  if (
    !destination ||
    !decision.legalDestinations.some((d) => d.col === destination.col && d.row === destination.row)
  ) {
    return fail('Choose a legal adjacent non-enemy hex to retreat into.', '25.2.4');
  }

  const destKey = hexKey(destination.col, destination.row);
  const displacementInfo = decision.displacementByDestKey?.[destKey];

  // Rule 25.2.2-25.2.3: Partition human/mercenary (4+) vs non-human (3+)
  const humanIds: CounterId[] = [];
  const nonHumanIds: CounterId[] = [];
  for (const id of decision.defenderCounterIds) {
    const c = state.counters[id];
    if (!c) continue;
    const isHuman =
      c.isMercenary || c.factionId === 'mercenary' || (catalog.factions.get(c.factionId)?.isHuman ?? true);
    if (isHuman) humanIds.push(id);
    else nonHumanIds.push(id);
  }

  const isMixed = humanIds.length > 0 && nonHumanIds.length > 0;
  const primaryThreshold = humanIds.length > 0 ? 4 : 3;
  const firstRoll = rollDie(stateWithoutDecision.rng, 6);

  if (firstRoll.value >= primaryThreshold) {
    const moved = applyRetreatMovement(
      stateWithoutDecision.counters,
      stateWithoutDecision,
      catalog,
      playerId,
      decision.defenderCounterIds,
      destination,
      decision.targetHex,
      displacementInfo,
    );
    const destNote = moved.insideOwnCastle
      ? `inside castle at (${destination.col}, ${destination.row})`
      : `to (${destination.col}, ${destination.row})${moved.displaced && displacementInfo ? ` (displacing allied stack to (${displacementInfo.displacedTo.col}, ${displacementInfo.displacedTo.row}))` : ''}`;

    const retreatedState: GameState = {
      ...stateWithoutDecision,
      rng: firstRoll.rng,
      counters: moved.counters,
      log: [
        ...stateWithoutDecision.log,
        {
          id: stateWithoutDecision.nextLogId,
          round: stateWithoutDecision.round,
          playerId,
          stage: 'combat',
          message: `${state.players[playerId]!.name} retreated before combat (rolled ${firstRoll.value} vs ${primaryThreshold}+) ${destNote}.`,
          ruleRef: moved.insideOwnCastle ? '17.4.4' : moved.displaced ? '25.2.6' : '25.2',
        },
      ],
      nextLogId: stateWithoutDecision.nextLogId + 1,
    };

    return ok(continueBattle(retreatedState, catalog, attack));
  }

  // Rule 25.2.3: In mixed stacks, if human units fail 4+, non-humans in the same stack still roll 3+
  if (isMixed) {
    const nonHumanRoll = rollDie(firstRoll.rng, 6);
    if (nonHumanRoll.value >= 3) {
      const moved = applyRetreatMovement(
        stateWithoutDecision.counters,
        stateWithoutDecision,
        catalog,
        playerId,
        nonHumanIds,
        destination,
        decision.targetHex,
        displacementInfo,
      );
      const destNote = moved.insideOwnCastle
        ? `inside castle at (${destination.col}, ${destination.row})`
        : `to (${destination.col}, ${destination.row})${moved.displaced && displacementInfo ? ` (displacing allied stack to (${displacementInfo.displacedTo.col}, ${displacementInfo.displacedTo.row}))` : ''}`;

      const partialState: GameState = {
        ...stateWithoutDecision,
        rng: nonHumanRoll.rng,
        counters: moved.counters,
        log: [
          ...stateWithoutDecision.log,
          {
            id: stateWithoutDecision.nextLogId,
            round: stateWithoutDecision.round,
            playerId,
            stage: 'combat',
            message: `${state.players[playerId]!.name} partial retreat before combat: humans failed (rolled ${firstRoll.value}, needed 4+), non-humans succeeded (rolled ${nonHumanRoll.value} vs 3+) and retreated ${destNote}.`,
            ruleRef: '25.2.3',
          },
        ],
        nextLogId: stateWithoutDecision.nextLogId + 1,
      };

      return ok(continueBattle(partialState, catalog, attack));
    }

    const failedMixedState: GameState = {
      ...stateWithoutDecision,
      rng: nonHumanRoll.rng,
      log: [
        ...stateWithoutDecision.log,
        {
          id: stateWithoutDecision.nextLogId,
          round: stateWithoutDecision.round,
          playerId,
          stage: 'combat',
          message: `${state.players[playerId]!.name} failed retreat before combat (humans rolled ${firstRoll.value} vs 4+, non-humans rolled ${nonHumanRoll.value} vs 3+). Battle joined!`,
          ruleRef: '25.2.3',
        },
      ],
      nextLogId: stateWithoutDecision.nextLogId + 1,
    };
    return ok(continueBattle(failedMixedState, catalog, attack));
  }

  const failedState: GameState = {
    ...stateWithoutDecision,
    rng: firstRoll.rng,
    log: [
      ...stateWithoutDecision.log,
      {
        id: stateWithoutDecision.nextLogId,
        round: stateWithoutDecision.round,
        playerId,
        stage: 'combat',
        message: `${state.players[playerId]!.name} failed retreat before combat (rolled ${firstRoll.value}, needed ${primaryThreshold}+). Battle joined!`,
        ruleRef: '25.2.2',
      },
    ],
    nextLogId: stateWithoutDecision.nextLogId + 1,
  };
  return ok(continueBattle(failedState, catalog, attack));
}

export function resolveCasualtyChoice(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  counterIds: readonly CounterId[],
): DomainResult<GameState> {
  const decision = state.pendingDecisions[0];
  if (!decision || decision.kind !== 'combat_casualty_choice') {
    return fail('No casualty selection is currently active.', '25.3.5');
  }
  if (decision.playerId !== playerId) {
    return fail('Only the owning player may select their own combat casualties.', '25.3.5');
  }

  const unique = Array.from(new Set(counterIds));
  if (unique.length !== decision.requiredLosses) {
    return fail(`Select exactly ${decision.requiredLosses} unit(s) to eliminate.`, '25.3.5');
  }
  for (const id of unique) {
    if (!decision.eligibleCounterIds.includes(id)) {
      return fail(`Unit "${id}" is not eligible for casualty selection in this battle.`, '25.3.5');
    }
  }

  const attack = state.turnState.declaredAttacks.find((a) => a.id === decision.attackId)!;
  const opposingPlayerId =
    decision.side === 'attacker' ? attack.defenderPlayerId : attack.attackerPlayerId;

  const elim = eliminateCounters(
    { ...state, pendingDecisions: state.pendingDecisions.slice(1) },
    catalog,
    unique,
    opposingPlayerId,
  );
  let nextState: GameState = {
    ...elim.state,
    revision: state.revision + 1,
    log: [
      ...elim.state.log,
      {
        id: elim.state.nextLogId,
        round: elim.state.round,
        playerId,
        stage: 'combat',
        message: `${state.players[playerId]!.name} eliminated ${unique.map((id) => state.counters[id]!.name).join(', ')}.${elim.fateNotes.length > 0 ? ` ${elim.fateNotes.join(' ')}` : ''}`,
        ruleRef: '25.3.5',
        ...(elim.vpAwards.length > 0 ? { vpAwards: elim.vpAwards } : {}),
      },
    ],
    nextLogId: elim.state.nextLogId + 1,
  };

  // If this was attacker's loss choice on a tie and defender also owes a partial choice, push defender's choice next
  if (decision.side === 'attacker' && decision.pendingDefenderLosses > 0) {
    const defCombat = getAttackDefenders(nextState, attack);
    if (defCombat.length > decision.pendingDefenderLosses) {
      return ok({
        ...nextState,
        pendingDecisions: [
          {
            id: `combat:casualties:def:${attack.id}`,
            kind: 'combat_casualty_choice',
            playerId: attack.defenderPlayerId,
            attackId: attack.id,
            side: 'defender',
            requiredLosses: decision.pendingDefenderLosses,
            eligibleCounterIds: defCombat.map((c) => c.id),
            targetHex: attack.targetHex,
            attackerCounterIds: attack.attackerCounterIds,
            defenderPlayerId: attack.defenderPlayerId,
            pendingDefenderLosses: 0,
            ruleRef: '25.3.5',
          },
          ...nextState.pendingDecisions,
        ],
      });
    }
  }

  nextState = finalizeBattleAndCheckAdvance(nextState, catalog, attack);
  return ok(nextState);
}

/** Units that have advanced cannot also advance into a second hex vacated by the same battle. */
function remainingAdvanceDecisions(
  state: GameState,
  attackId: string,
  advancedIds: readonly CounterId[],
): GameState['pendingDecisions'] {
  return state.pendingDecisions.slice(1).flatMap((d) => {
    if (d.kind !== 'combat_advance_choice' || d.attackId !== attackId) return [d];
    const eligibleCounterIds = d.eligibleCounterIds.filter((id) => !advancedIds.includes(id));
    return eligibleCounterIds.length > 0 ? [{ ...d, eligibleCounterIds }] : [];
  });
}

export function resolveAdvanceChoice(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  counterIds: readonly CounterId[],
  enterReliefCastle?: boolean,
  reliefInsideCastle?: boolean,
): DomainResult<GameState> {
  const decision = state.pendingDecisions[0];
  if (!decision || decision.kind !== 'combat_advance_choice') {
    return fail('No advance-after-combat decision is active.', '25.13');
  }
  if (decision.playerId !== playerId) {
    return fail('Only the attacking player may choose advancing units.', '25.13');
  }

  const unique = Array.from(new Set(counterIds));
  for (const id of unique) {
    if (!decision.eligibleCounterIds.includes(id)) {
      return fail(`Unit "${id}" is not eligible to advance into (${decision.targetHex.col}, ${decision.targetHex.row}).`, '25.13');
    }
  }

  const reliefCastle =
    decision.reliefCastleId ? state.castles[decision.reliefCastleId] : undefined;
  const isDirectReliefTarget = Boolean(
    reliefCastle &&
      decision.targetHex.col === reliefCastle.col &&
      decision.targetHex.row === reliefCastle.row,
  );
  const useReliefAdvance = Boolean(
    unique.length > 0 && reliefCastle && (enterReliefCastle || isDirectReliefTarget),
  );

  if (useReliefAdvance && reliefCastle) {
    if (reliefCastle.plundered || reliefCastle.controlledByPlayerId !== playerId) {
      return fail('Relief castle is no longer an intact friendly castle.', '17.12');
    }
    const midHexData = getHex(catalog.map, decision.targetHex.col, decision.targetHex.row);
    const reliefHexData = getHex(catalog.map, reliefCastle.col, reliefCastle.row);
    if (!midHexData || !reliefHexData) {
      return fail('Invalid relief castle hex.', '17.12');
    }
    const advancingCounters = unique.map((id) => state.counters[id]!);
    for (const c of advancingCounters) {
      if (c.location.kind !== 'hex') {
        return fail('Advancing unit is not on the map.', '17.12');
      }
      const fromHexData = getHex(catalog.map, c.location.col, c.location.row);
      if (!fromHexData) {
        return fail('Invalid origin hex for advancing unit.', '17.12');
      }
      const legal = isDirectReliefTarget
        ? canUnitRetreatAcrossHexside(catalog.map, state, c.type, fromHexData, reliefHexData, playerId)
        : canUnitRetreatAcrossHexside(catalog.map, state, c.type, fromHexData, midHexData, playerId) &&
          canUnitRetreatAcrossHexside(catalog.map, state, c.type, midHexData, reliefHexData, playerId);
      if (!legal) {
        return fail(`${c.name} cannot cross terrain/castle boundaries to relieve ${reliefCastle.name}.`, '17.12');
      }
    }
    const canStack = canEndMovementAtHex(
      state,
      playerId,
      advancingCounters,
      reliefCastle.col,
      reliefCastle.row,
    );
    if (!canStack.ok) {
      return fail(canStack.reason ?? 'Selected advancing units cannot legally stack in that castle.', '24.2');
    }

    const inside = reliefInsideCastle ?? true;
    const nextCounters = { ...state.counters };
    for (const id of unique) {
      const c = nextCounters[id]!;
      nextCounters[id] = {
        ...c,
        location: {
          kind: 'hex',
          col: reliefCastle.col,
          row: reliefCastle.row,
          insideCastle: inside,
        },
      };
    }

    return ok({
      ...state,
      revision: state.revision + 1,
      counters: nextCounters,
      pendingDecisions: remainingAdvanceDecisions(state, decision.attackId, unique),
      log: [
        ...state.log,
        {
          id: state.nextLogId,
          round: state.round,
          playerId,
          stage: 'combat',
          message: `${state.players[playerId]!.name} advanced ${unique.length} unit(s) to relieve ${reliefCastle.name} (${inside ? 'inside' : 'outside'}).`,
          ruleRef: '17.12',
        },
      ],
      nextLogId: state.nextLogId + 1,
    });
  }

  const targetHexData = getHex(catalog.map, decision.targetHex.col, decision.targetHex.row);
  if (unique.length > 0 && targetHexData) {
    const advancingCounters = unique.map((id) => state.counters[id]!);
    const canStack = canEndMovementAtHex(
      state,
      playerId,
      advancingCounters,
      decision.targetHex.col,
      decision.targetHex.row,
    );
    if (!canStack.ok) {
      return fail(canStack.reason ?? 'Selected advancing units cannot legally stack in that hex.', '24.2');
    }
  }

  const nextCounters = { ...state.counters };
  for (const id of unique) {
    const c = nextCounters[id]!;
    nextCounters[id] = {
      ...c,
      location: {
        kind: 'hex',
        col: decision.targetHex.col,
        row: decision.targetHex.row,
        insideCastle: false,
      },
    };
  }

  return ok({
    ...state,
    revision: state.revision + 1,
    counters: nextCounters,
    pendingDecisions: remainingAdvanceDecisions(state, decision.attackId, unique),
    log: [
      ...state.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId,
        stage: 'combat',
        message:
          unique.length === 0
            ? `${state.players[playerId]!.name} declined to advance into (${decision.targetHex.col}, ${decision.targetHex.row}).`
            : `${state.players[playerId]!.name} advanced ${unique.length} unit(s) into (${decision.targetHex.col}, ${decision.targetHex.row}).`,
        ruleRef: decision.ruleRef === '17.8.4.6' ? '17.8.4.6' : '25.13',
      },
    ],
    nextLogId: state.nextLogId + 1,
  });
}
