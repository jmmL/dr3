import type {
  Counter,
  CounterId,
  DeclaredAttack,
  DomainResult,
  GameState,
  HexCoord,
  PlayerId,
  ReferenceCatalog,
  VpAwardRecord,
} from '@/engine/types';
import { fail, hexKey, ok } from '@/engine/types';
import { getHex, getNeighborCoords, hasTerrain, isAdjacent } from '@/engine/map/hex-grid';
import {
  canUnitCrossHexsideForCombat,
  canUnitRetreatAcrossHexside,
} from '@/engine/map/terrain';
import { canEndMovementAtHex, getCountersAtHex } from '@/engine/map/pathfinding';
import { rollDie } from '@/engine/rng';
import { getActivePlayerId } from './turns';
import { explainPersonalityCombatModifier } from './personalities';
import { resolveMonarchFateRoll } from './siege';

export function getOutsideEnemyCombatUnits(
  state: GameState,
  attackerPlayerId: PlayerId,
  targetHex: HexCoord,
): Counter[] {
  return getCountersAtHex(state, targetHex.col, targetHex.row).filter(
    (c) =>
      c.ownerPlayerId !== null &&
      c.ownerPlayerId !== attackerPlayerId &&
      (c.type === 'army' || c.type === 'fleet') &&
      c.location.kind === 'hex' &&
      !c.location.insideCastle,
  );
}

export function isCounterEligibleToAttack(
  state: GameState,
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

  const targetKey = hexKey(targetHex.col, targetHex.row);
  if (state.turnState.attackedHexKeys.includes(targetKey)) {
    return fail('Each enemy hex may be attacked only once per player turn.', '25.10.2');
  }

  const targetHexData = getHex(catalog.map, targetHex.col, targetHex.row);
  if (!targetHexData) {
    return fail('Invalid target hex.', '25.8');
  }

  const defenders = getOutsideEnemyCombatUnits(state, playerId, targetHex);
  if (defenders.length === 0) {
    return fail(
      'No attackable enemy combat units outside castles in that hex (castles require a siege).',
      '25.8.1',
    );
  }
  const defenderPlayerId = defenders[0]!.ownerPlayerId!;

  const uniqueIds = Array.from(new Set(attackerCounterIds));
  let combatUnitCount = 0;

  for (const cid of uniqueIds) {
    const c = state.counters[cid];
    if (!c) return fail(`Unknown attacking unit "${cid}".`, '25.7');
    const elig = isCounterEligibleToAttack(state, c, playerId);
    if (!elig.ok) return elig;
    if (c.location.kind !== 'hex' || !isAdjacent(c.location, targetHex)) {
      return fail(`${c.name} is not adjacent to target hex (${targetHex.col}, ${targetHex.row}).`, '25.1.2');
    }
    const fromHexData = getHex(catalog.map, c.location.col, c.location.row);
    if (!fromHexData) {
      return fail(`Invalid origin hex for ${c.name}.`, '25.7');
    }
    // Cross-boundary check (Rule 25.11.4)
    if (!canUnitCrossHexsideForCombat(catalog.map, state, c.type, fromHexData, targetHexData, playerId)) {
      return fail(
        c.type === 'fleet'
          ? 'Fleets cannot attack across all-land hexsides or into all-land hexes.'
          : 'Land units cannot attack across all-sea or all-lake hexsides.',
        c.type === 'fleet' ? '25.11.4.2' : '25.11.4.1',
      );
    }
    if (c.type === 'army' || c.type === 'fleet') {
      combatUnitCount += 1;
    }
  }

  if (combatUnitCount === 0) {
    return fail('At least one combat unit (army or fleet) is required to attack (lone monarchs cannot attack).', '26.2');
  }

  const attackId = `atk:${state.round}:${state.turnState.declaredAttacks.length + 1}`;
  const attack: DeclaredAttack = {
    id: attackId,
    attackerPlayerId: playerId,
    defenderPlayerId,
    attackerCounterIds: uniqueIds,
    targetHex,
    resolved: false,
  };

  return ok({
    ...state,
    revision: state.revision + 1,
    turnState: {
      ...state.turnState,
      declaredAttacks: [...state.turnState.declaredAttacks, attack],
      attackedHexKeys: [...state.turnState.attackedHexKeys, targetKey],
    },
    log: [
      ...state.log,
      {
        id: state.nextLogId,
        round: state.round,
        playerId,
        stage: 'combat',
        message: `${state.players[playerId]!.name} declared attack (${combatUnitCount} unit(s)) on (${targetHex.col}, ${targetHex.row}).`,
        ruleRef: '25.5.1',
      },
    ],
    nextLogId: state.nextLogId + 1,
  });
}

/**
 * Step F.2: Close attack declarations before resolving any battle (Rule 25.5.1, 25.12.1).
 */
export function closeAttackDeclarations(
  state: GameState,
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

export function listLegalRetreatDestinations(
  state: GameState,
  catalog: ReferenceCatalog,
  defenderPlayerId: PlayerId,
  fromHex: HexCoord,
  defendingUnits: readonly Counter[],
): HexCoord[] {
  const fromHexData = getHex(catalog.map, fromHex.col, fromHex.row);
  if (!fromHexData) return [];
  const result: HexCoord[] = [];
  for (const nb of getNeighborCoords(catalog.map, fromHex.col, fromHex.row)) {
    const nbHex = getHex(catalog.map, nb.col, nb.row);
    if (!nbHex) continue;
    const terrainOk = defendingUnits.every((u) =>
      canUnitRetreatAcrossHexside(catalog.map, state, u.type, fromHexData, nbHex, defenderPlayerId),
    );
    if (!terrainOk) continue;
    if (canEndMovementAtHex(state, defenderPlayerId, defendingUnits, nb.col, nb.row).ok) {
      result.push(nb);
    }
  }
  return result;
}

function eliminateCounters(
  state: GameState,
  catalog: ReferenceCatalog,
  counterIds: readonly CounterId[],
  opposingPlayerId: PlayerId,
): { readonly state: GameState; readonly fateNotes: string[]; readonly vpAwards: VpAwardRecord[] } {
  const nextCounters = { ...state.counters };
  const affectedHexKeys = new Set<string>();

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
    // Eliminate cargo aboard destroyed fleet (Rule 25.6.1)
    if (c.type === 'fleet') {
      for (const passenger of Object.values(nextCounters)) {
        if (passenger.location.kind === 'aboardFleet' && passenger.location.fleetId === id) {
          nextCounters[passenger.id] = {
            ...passenger,
            ownerPlayerId: passenger.isMercenary ? null : passenger.ownerPlayerId,
            location: passenger.isMercenary ? { kind: 'reserve' } : { kind: 'eliminated' },
          };
        }
      }
    }
  }

  let nextState: GameState = { ...state, counters: nextCounters };
  const fateNotes: string[] = [];
  const vpAwards: VpAwardRecord[] = [];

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

  const targetHexData = getHex(catalog.map, attack.targetHex.col, attack.targetHex.row);
  const remainingDefenders = getOutsideEnemyCombatUnits(
    { ...state, counters: nextCounters },
    attack.attackerPlayerId,
    attack.targetHex,
  );
  const survivingAttackers = attack.attackerCounterIds.filter((id) => {
    const c = nextCounters[id];
    if (!c || c.location.kind !== 'hex' || !targetHexData) return false;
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
  });

  let nextPending = state.pendingDecisions;
  if (remainingDefenders.length === 0 && survivingAttackers.length > 0) {
    nextPending = [
      {
        id: `combat:advance:${attack.id}`,
        kind: 'combat_advance_choice',
        playerId: attack.attackerPlayerId,
        attackId: attack.id,
        targetHex: attack.targetHex,
        eligibleCounterIds: survivingAttackers,
        ruleRef: '25.13',
      },
      ...nextPending,
    ];
  }

  return {
    ...state,
    counters: nextCounters,
    turnState: {
      ...state.turnState,
      declaredAttacks: nextDeclared,
    },
    pendingDecisions: nextPending,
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
  readonly totalAttackerMod: number;
  readonly totalDefenderMod: number;
}

/**
 * Glass-Box combat modifier breakdown (compatible with both GameState and PlayerView).
 */
export function computeCombatMath(
  state: Pick<GameState, 'counters' | 'factions'>,
  catalog: ReferenceCatalog,
  attackerCounterIds: readonly CounterId[],
  targetHex: HexCoord,
  defenderPlayerId: PlayerId,
): CombatMathBreakdown | null {
  const targetHexData = getHex(catalog.map, targetHex.col, targetHex.row);
  if (!targetHexData) return null;

  const attackers = attackerCounterIds
    .map((id) => state.counters[id])
    .filter((c): c is Counter => Boolean(c && c.location.kind === 'hex'));
  const attackingCombat = attackers.filter((c) => c.type === 'army' || c.type === 'fleet');

  const allDefendersAtHex = Object.values(state.counters).filter(
    (c) =>
      c.ownerPlayerId === defenderPlayerId &&
      c.location.kind === 'hex' &&
      c.location.col === targetHex.col &&
      c.location.row === targetHex.row &&
      !c.location.insideCastle,
  );
  const defendingCombat = allDefendersAtHex.filter((c) => c.type === 'army' || c.type === 'fleet');

  if (attackingCombat.length === 0 || defendingCombat.length === 0) {
    return null;
  }

  const mountainPassDoubled = hasTerrain(targetHexData, 'mountain_pass');
  const attStrength = attackingCombat.length;
  const effectiveDefenderStrength = defendingCombat.length * (mountainPassDoubled ? 2 : 1);

  let ratioAttackerMod = 0;
  let ratioDefenderMod = 0;
  if (attStrength > effectiveDefenderStrength) {
    ratioAttackerMod = Math.floor(attStrength / effectiveDefenderStrength) - 1;
  } else if (effectiveDefenderStrength > attStrength) {
    ratioDefenderMod = Math.max(1, Math.floor(effectiveDefenderStrength / attStrength) - 1);
  }

  const mountainDefenderBonus = hasTerrain(targetHexData, 'mountain') ? 1 : 0;
  const attPers = explainPersonalityCombatModifier(
    state,
    attackers.map((c) => c.id),
  );
  const defPers = explainPersonalityCombatModifier(
    state,
    allDefendersAtHex.map((c) => c.id),
  );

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
    totalAttackerMod: ratioAttackerMod + attPers.total,
    totalDefenderMod: ratioDefenderMod + mountainDefenderBonus + defPers.total,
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
  );
  if (!math) {
    return finalizeBattleAndCheckAdvance(state, catalog, attack);
  }

  const attackers = attack.attackerCounterIds
    .map((id) => state.counters[id])
    .filter((c): c is Counter => Boolean(c && c.location.kind === 'hex'));
  const attackingCombat = attackers.filter((c) => c.type === 'army' || c.type === 'fleet');
  const defendingCombat = getCountersAtHex(state, attack.targetHex.col, attack.targetHex.row).filter(
    (c) =>
      c.ownerPlayerId === attack.defenderPlayerId &&
      c.location.kind === 'hex' &&
      !c.location.insideCastle &&
      (c.type === 'army' || c.type === 'fleet'),
  );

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
    ...math.defenderPersonalityNotes,
  ];
  const attDetailParts = [
    ...(math.ratioAttackerMod > 0 ? [`+${math.ratioAttackerMod} ratio`] : []),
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
        message: `Battle at (${attack.targetHex.col}, ${attack.targetHex.row}): Attacker (${attStrength})${attDetail} rolled ${attRoll.value}${attMod >= 0 ? `+${attMod}` : attMod}=${attTotal} vs Defender (${defStrength})${defDetail} rolled ${defRoll.value}${defMod >= 0 ? `+${defMod}` : defMod}=${defTotal} → Losses: Att ${attLosses}, Def ${defLosses}.`,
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

  const allDefenders = getCountersAtHex(state, attack.targetHex.col, attack.targetHex.row).filter(
    (c) =>
      c.ownerPlayerId === attack.defenderPlayerId &&
      c.location.kind === 'hex' &&
      !c.location.insideCastle,
  );
  const combatDefenders = allDefenders.filter((c) => c.type === 'army' || c.type === 'fleet');
  if (combatDefenders.length === 0) {
    return ok({
      ...finalizeBattleAndCheckAdvance(state, catalog, attack),
      revision: state.revision + 1,
    });
  }

  // Offer Retreat Before Combat to defender if any legal destination exists and stack hasn't already retreated (Rule 25.2)
  const canRetreat = allDefenders.every((c) => !c.hasRetreated);
  const legalDestinations = canRetreat
    ? listLegalRetreatDestinations(state, catalog, attack.defenderPlayerId, attack.targetHex, allDefenders)
    : [];

  if (legalDestinations.length > 0) {
    return ok({
      ...state,
      revision: state.revision + 1,
      pendingDecisions: [
        {
          id: `combat:retreat:${attack.id}`,
          kind: 'combat_retreat_choice',
          playerId: attack.defenderPlayerId,
          attackId: attack.id,
          targetHex: attack.targetHex,
          defenderCounterIds: allDefenders.map((c) => c.id),
          legalDestinations,
          ruleRef: '25.2',
        },
        ...state.pendingDecisions,
      ],
    });
  }

  return ok({
    ...executeCombatDiceRoll(state, catalog, attack),
    revision: state.revision + 1,
  });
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
    return ok(executeCombatDiceRoll(logged, catalog, attack));
  }

  if (
    !destination ||
    !decision.legalDestinations.some((d) => d.col === destination.col && d.row === destination.row)
  ) {
    return fail('Choose a legal adjacent non-enemy hex to retreat into.', '25.2.4');
  }

  // Rule 25.2.2-25.2.3: Test unit with least chance first (Human/mercenary = 4+, Non-Human = 3+)
  const hasHuman = decision.defenderCounterIds.some((id) => {
    const c = state.counters[id];
    if (!c) return false;
    if (c.factionId === 'mercenary') return true;
    return catalog.factions.get(c.factionId)?.isHuman ?? true;
  });
  const threshold = hasHuman ? 4 : 3;
  const roll = rollDie(stateWithoutDecision.rng, 6);
  const succeeded = roll.value >= threshold;

  if (!succeeded) {
    const failedState: GameState = {
      ...stateWithoutDecision,
      rng: roll.rng,
      log: [
        ...stateWithoutDecision.log,
        {
          id: stateWithoutDecision.nextLogId,
          round: stateWithoutDecision.round,
          playerId,
          stage: 'combat',
          message: `${state.players[playerId]!.name} failed retreat before combat (rolled ${roll.value}, needed ${threshold}+). Battle joined!`,
          ruleRef: '25.2.2',
        },
      ],
      nextLogId: stateWithoutDecision.nextLogId + 1,
    };
    return ok(executeCombatDiceRoll(failedState, catalog, attack));
  }

  // Retreat succeeds: move all defending counters to destination and offer attacker advance (Rule 25.2.11)
  const destHex = getHex(catalog.map, destination.col, destination.row);
  const destCastle = destHex?.cityId ? state.castles[destHex.cityId] : undefined;
  const insideCastle = Boolean(
    destCastle && !destCastle.plundered && destCastle.controlledByPlayerId === playerId,
  );

  const nextCounters = { ...stateWithoutDecision.counters };
  for (const cid of decision.defenderCounterIds) {
    const c = nextCounters[cid];
    if (!c) continue;
    nextCounters[cid] = {
      ...c,
      location: { kind: 'hex', col: destination.col, row: destination.row, insideCastle },
      hasRetreated: true,
    };
  }

  const retreatedState: GameState = {
    ...stateWithoutDecision,
    rng: roll.rng,
    counters: nextCounters,
    log: [
      ...stateWithoutDecision.log,
      {
        id: stateWithoutDecision.nextLogId,
        round: stateWithoutDecision.round,
        playerId,
        stage: 'combat',
        message: `${state.players[playerId]!.name} retreated before combat (rolled ${roll.value} vs ${threshold}+) to (${destination.col}, ${destination.row}).`,
        ruleRef: '25.2',
      },
    ],
    nextLogId: stateWithoutDecision.nextLogId + 1,
  };

  return ok(finalizeBattleAndCheckAdvance(retreatedState, catalog, attack));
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
    const defCombat = getOutsideEnemyCombatUnits(nextState, attack.attackerPlayerId, attack.targetHex);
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

export function resolveAdvanceChoice(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  counterIds: readonly CounterId[],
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
    pendingDecisions: state.pendingDecisions.slice(1),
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
        ruleRef: '25.13',
      },
    ],
    nextLogId: state.nextLogId + 1,
  });
}
