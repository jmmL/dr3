import type {
  CardId,
  Counter,
  CounterId,
  FactionId,
  GameAction,
  GameState,
  HexCoord,
  PlayerId,
  PlayerView,
  ReferenceCatalog,
} from '@/engine/types';
import { hexKey } from '@/engine/types';
import { getLegalActions } from '@/engine/legal';
import { getPlayerView } from '@/engine/view';
import { getHex, hasTerrain, hexDistance, isAdjacent } from '@/engine/map/hex-grid';
import { canEndMovementAtHex, findReachableHexes } from '@/engine/map/pathfinding';
import { canCounterMoveThisTurn, violatesParanoidRestriction } from '@/engine/rules/movement';
import {
  findUnassignedMandatoryAttackers,
  getOutsideEnemyCombatUnits,
  isCounterEligibleToAttack,
} from '@/engine/rules/combat';
import {
  ISLE_OF_FRIGHT_COORD,
  canUnitCrossHexsideForCombat,
  canUnitRetreatAcrossHexside,
  isPortHex,
} from '@/engine/map/terrain';
import { PERSONALITY_IDS } from '@/engine/rules/personalities';
import { evaluateSiegeRequirements } from '@/engine/rules/siege';

/**
 * Reconstructs a read-only GameState projection containing ONLY public + viewer-owned fields
 * from PlayerView so pathfinding/combat helpers can be called without ever exposing hidden state.
 */
function publicProjectionFromView(view: PlayerView): GameState {
  const players: Record<PlayerId, GameState['players'][PlayerId]> = {};
  for (const pid of view.playerIds) {
    const p = view.players[pid]!;
    players[pid] = {
      id: p.id,
      name: p.name,
      isCpu: p.isCpu,
      homeFactionId: p.homeFactionId,
      hand: p.hand ?? [],
      victoryPoints: p.victoryPoints,
      eliminated: p.eliminated,
      usedAssassination: p.usedAssassination,
      duelledPlayerIds: p.duelledPlayerIds,
    };
  }
  return {
    schemaVersion: 3,
    revision: view.revision,
    rng: { version: 1, seed: '', s0: 0, s1: 0, s2: 0, s3: 0, calls: 0 },
    ...(view.options ? { options: view.options } : {}),
    phase: view.phase,
    round: view.round,
    roundOrder: view.roundOrder,
    turnOrderIndex: 0,
    stage: view.stage,
    turnState: view.turnState,
    players,
    playerIds: view.playerIds,
    factions: view.factions,
    counters: view.counters,
    castles: view.castles,
    activeSieges: view.activeSieges,
    diplomacyDeck: [],
    diplomacyDiscard: view.diplomacyDiscard,
    unusedPersonalityCardIds: [],
    pendingDecisions: view.pendingDecision ? [view.pendingDecision] : [],
    log: view.log,
    nextLogId: view.log.length + 1,
    gameOver: view.gameOver,
  };
}

function chooseDiplomacyAction(
  view: PlayerView,
  legalActions: readonly GameAction[],
  catalog: ReferenceCatalog,
): GameAction {
  const cpuId = view.viewerPlayerId;
  const attempts = legalActions.filter(
    (a): a is Extract<GameAction, { type: 'attemptDiplomacy' }> => a.type === 'attemptDiplomacy',
  );
  if (attempts.length === 0) {
    return legalActions.find((a) => a.type === 'skipDiplomacy') ?? legalActions[0]!;
  }

  const enemyCapitals = view.playerIds
    .filter((pid) => pid !== cpuId && !view.players[pid]!.eliminated)
    .map((pid) => catalog.factions.get(view.players[pid]!.homeFactionId)!.capitalCoord);

  let bestAction: GameAction = attempts[0]!;
  let bestScore = -Infinity;

  for (const act of attempts) {
    if (!act.targetFactionId) continue;
    const fState = view.factions[act.targetFactionId]!;
    const fDef = catalog.factions.get(act.targetFactionId)!;
    const card = act.cardId ? catalog.diplomacyById.get(act.cardId) : undefined;
    const revealedPid = fState.personalityCardId; // null unless already revealed!

    // Respect known personality blocks
    if (act.fn === 'deactivate' && revealedPid === PERSONALITY_IDS.LOYAL) continue;
    if (
      act.fn === 'activate' &&
      revealedPid === PERSONALITY_IDS.CURSED &&
      fState.curedByPlayerId === null &&
      card?.kind !== 'white_magic'
    ) {
      continue;
    }

    const totalUnits = (catalog.unitDefinitionsByFaction.get(act.targetFactionId) ?? [])
      .filter((u) => u.type === 'army' || u.type === 'fleet')
      .reduce((sum, u) => sum + u.count, 0);

    const minDistToEnemy =
      enemyCapitals.length > 0
        ? Math.min(...enemyCapitals.map((cap) => hexDistance(fDef.capitalCoord, cap)))
        : 10;

    let score = totalUnits * 3 - minDistToEnemy * 0.6;
    if (act.fn === 'deactivate') {
      score += 6; // Swinging an enemy ally is valuable
    }

    const penalty = fState.diplomaticPenalties[cpuId] ?? 0;
    score -= penalty * 5;

    if (card) {
      const obstinateBlocked =
        revealedPid === PERSONALITY_IDS.OBSTINATE &&
        (card.kind === 'bribes' ||
          card.kind === 'crass_bribes' ||
          card.kind === 'threats' ||
          card.kind === 'marriages');

      if (obstinateBlocked) {
        score -= 10;
      } else {
        score += card.bonus * 6;
        // Prefer non-banishing ploys slightly over banishing ones at equal bonus
        if (
          card.kind === 'black_magic' ||
          card.kind === 'threats' ||
          card.kind === 'blackmail' ||
          card.kind === 'crass_bribes'
        ) {
          score -= 1.2;
        }
        // Known personality synergy bonuses
        if (revealedPid === PERSONALITY_IDS.GREEDY && (card.kind === 'bribes' || card.kind === 'crass_bribes')) {
          score += 5;
        }
        if (revealedPid === PERSONALITY_IDS.AMOROUS && card.kind === 'marriages') score += 5;
        if (revealedPid === PERSONALITY_IDS.COWARDLY && card.kind === 'threats') score += 5;
        if (revealedPid === PERSONALITY_IDS.COMPROMISED && card.kind === 'blackmail') score += 5;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestAction = act;
    }
  }

  return bestAction;
}

function chooseMovementAction(
  view: PlayerView,
  catalog: ReferenceCatalog,
): GameAction | null {
  const cpuId = view.viewerPlayerId;
  const proj = publicProjectionFromView(view);

  // Identify primary strategic targets: enemy combat units outside castles, then enemy castles
  const enemyTargets: HexCoord[] = [];
  for (const c of Object.values(view.counters)) {
    if (
      c.location.kind === 'hex' &&
      c.ownerPlayerId !== null &&
      c.ownerPlayerId !== cpuId &&
      (c.type === 'army' || c.type === 'fleet') &&
      !c.location.insideCastle
    ) {
      enemyTargets.push({ col: c.location.col, row: c.location.row });
    }
  }
  for (const castle of Object.values(view.castles)) {
    if (castle.controlledByPlayerId !== null && castle.controlledByPlayerId !== cpuId) {
      enemyTargets.push({ col: castle.col, row: castle.row });
    }
  }
  if (enemyTargets.length === 0) return null;

  // Group unmoved, movable CPU counters by hex & type (land vs fleet)
  const stacksByKey = new Map<string, Counter[]>();
  for (const c of Object.values(view.counters)) {
    if (c.ownerPlayerId !== cpuId || c.hasMoved || c.location.kind !== 'hex') continue;
    if (c.type === 'ambassador') continue;
    if (!canCounterMoveThisTurn(proj, c, cpuId).ok) continue;
    const stackKey = `${c.location.col},${c.location.row}:${c.type === 'fleet' ? 'fleet' : 'land'}`;
    const list = stacksByKey.get(stackKey) ?? [];
    list.push(c);
    stacksByKey.set(stackKey, list);
  }

  let bestMove: { counterIds: CounterId[]; to: HexCoord; score: number } | null = null;

  for (const stack of stacksByKey.values()) {
    const origin = stack[0]!.location;
    if (origin.kind !== 'hex') continue;
    const isMonarchOnly = stack.length === 1 && stack[0]!.type === 'monarch';
    // Don't wander a lone monarch into danger
    if (isMonarchOnly) continue;

    // Split by same non-mercenary kingdom if multiple kingdoms somehow share a hex
    const firstNonMerc = stack.find((c) => !c.isMercenary && c.factionId !== 'mercenary');
    const movingGroup = stack.filter(
      (c) => c.isMercenary || !firstNonMerc || c.factionId === firstNonMerc.factionId,
    );

    const reachable = findReachableHexes(proj, catalog, cpuId, movingGroup);
    if (reachable.size === 0) continue;

    const currentMinDist = Math.min(
      ...enemyTargets.map((t) => hexDistance({ col: origin.col, row: origin.row }, t)),
    );
    const startKingdom = getHex(catalog.map, origin.col, origin.row)?.kingdom ?? null;
    const inGraceKingdom = Boolean(
      startKingdom &&
        view.factions[startKingdom as FactionId]?.deactivationGracePlayerIds?.includes(cpuId),
    );

    for (const dest of reachable.values()) {
      const destHex = getHex(catalog.map, dest.col, dest.row);
      if (!destHex) continue;
      if (violatesParanoidRestriction(proj, catalog, movingGroup, dest)) continue;

      const newMinDist = Math.min(
        ...enemyTargets.map((t) => hexDistance({ col: dest.col, row: dest.row }, t)),
      );
      const progress = currentMinDist - newMinDist;
      const evacuatesGrace = inGraceKingdom && destHex.kingdom !== startKingdom;
      if (progress <= 0 && !evacuatesGrace) continue;

      let score = progress * 10 + movingGroup.length * 1.5 + (evacuatesGrace ? 18 : 0);

      // Strongly avoid stepping into neutral kingdom territory (saves -1 diplomatic penalty!)
      let violatesNeutral = false;
      for (const step of dest.path) {
        const sh = getHex(catalog.map, step.col, step.row);
        if (!sh?.kingdom) continue;
        if (inGraceKingdom && sh.kingdom === startKingdom) continue;
        if (view.factions[sh.kingdom as FactionId]?.status === 'neutral') {
          violatesNeutral = true;
          break;
        }
      }
      if (violatesNeutral) {
        score -= 22;
      }

      // Bonus for defensive terrain when approaching enemies
      if (hasTerrain(destHex, 'mountain') || hasTerrain(destHex, 'mountain_pass')) {
        score += 2;
      }

      // Keep monarch cautious when very close to enemy stacks
      const hasMonarch = movingGroup.some((c) => c.type === 'monarch');
      if (hasMonarch && newMinDist <= 1 && movingGroup.length <= 2) {
        score -= 15;
      }

      if (score > 0 && (!bestMove || score > bestMove.score)) {
        bestMove = {
          counterIds: movingGroup.map((c) => c.id),
          to: { col: dest.col, row: dest.row },
          score,
        };
      }
    }
  }

  if (!bestMove) return null;
  return {
    type: 'moveCounters',
    playerId: cpuId,
    counterIds: bestMove.counterIds,
    to: bestMove.to,
    enterCastle: false,
  };
}

function chooseSeaTransportAction(
  view: PlayerView,
  catalog: ReferenceCatalog,
): GameAction | null {
  const cpuId = view.viewerPlayerId;
  const proj = publicProjectionFromView(view);

  const myFleets = Object.values(view.counters).filter(
    (c) => c.ownerPlayerId === cpuId && c.type === 'fleet' && c.location.kind === 'hex',
  );
  if (myFleets.length === 0) return null;

  const cargoByFleet = new Map<CounterId, Counter[]>();
  for (const c of Object.values(view.counters)) {
    if (c.ownerPlayerId === cpuId && c.location.kind === 'aboardFleet') {
      const list = cargoByFleet.get(c.location.fleetId) ?? [];
      list.push(c);
      cargoByFleet.set(c.location.fleetId, list);
    }
  }

  // 1. Rescue any friendly castaway monarch stranded on Isle of Fright (Rule 27.5)
  const hasFriendlyCastaway = Object.values(view.counters).some(
    (c) => c.ownerPlayerId === cpuId && c.type === 'monarch' && c.location.kind === 'castaway',
  );
  if (hasFriendlyCastaway) {
    for (const fleet of myFleets) {
      if (fleet.location.kind !== 'hex' || fleet.hasMoved) continue;
      if (!canCounterMoveThisTurn(proj, fleet, cpuId).ok) continue;
      const startDist = hexDistance(
        { col: fleet.location.col, row: fleet.location.row },
        ISLE_OF_FRIGHT_COORD,
      );
      if (startDist === 0) continue;
      const reachable = findReachableHexes(proj, catalog, cpuId, [fleet]);
      let bestRescue: { col: number; row: number; dist: number } | null = null;
      for (const dest of reachable.values()) {
        if (violatesParanoidRestriction(proj, catalog, [fleet], dest)) continue;
        const d = hexDistance({ col: dest.col, row: dest.row }, ISLE_OF_FRIGHT_COORD);
        if (d < startDist && (!bestRescue || d < bestRescue.dist)) {
          bestRescue = { col: dest.col, row: dest.row, dist: d };
        }
      }
      if (bestRescue) {
        return {
          type: 'moveCounters',
          playerId: cpuId,
          counterIds: [fleet.id],
          to: { col: bestRescue.col, row: bestRescue.row },
        };
      }
    }
  }

  const enemyTargets: HexCoord[] = [];
  for (const castle of Object.values(view.castles)) {
    if (castle.controlledByPlayerId !== null && castle.controlledByPlayerId !== cpuId) {
      enemyTargets.push({ col: castle.col, row: castle.row });
    }
  }
  for (const c of Object.values(view.counters)) {
    if (
      c.location.kind === 'hex' &&
      c.ownerPlayerId !== null &&
      c.ownerPlayerId !== cpuId &&
      (c.type === 'army' || c.type === 'fleet') &&
      !c.location.insideCastle
    ) {
      enemyTargets.push({ col: c.location.col, row: c.location.row });
    }
  }
  if (enemyTargets.length === 0) return null;

  // 2. Debark loaded cargo once fleet has reached a valid port/coast near enemy targets (Rule 22.3-22.4)
  for (const fleet of myFleets) {
    if (fleet.location.kind !== 'hex') continue;
    const fCol = fleet.location.col;
    const fRow = fleet.location.row;
    if (fCol === ISLE_OF_FRIGHT_COORD.col && fRow === ISLE_OF_FRIGHT_COORD.row) continue;
    const cargo = cargoByFleet.get(fleet.id) ?? [];
    if (cargo.length === 0) continue;
    const fHex = getHex(catalog.map, fCol, fRow);
    if (!fHex) continue;
    const validDebarkTerrain =
      isPortHex(fHex) || (hasTerrain(fHex, 'seashore') && !hasTerrain(fHex, 'mountain'));
    if (!validDebarkTerrain) continue;

    const minDist = Math.min(...enemyTargets.map((t) => hexDistance({ col: fCol, row: fRow }, t)));
    const castleHere = fHex.cityId ? view.castles[fHex.cityId] : undefined;
    const isEnemyOrNeutralSite = !castleHere || castleHere.controlledByPlayerId !== cpuId;
    for (const unit of cargo) {
      const canActAfterEmbark = !unit.transportedThisTurn || fleet.hasMoved;
      if (!canActAfterEmbark) continue;
      if (!isEnemyOrNeutralSite && minDist > 2) continue;
      if (canEndMovementAtHex(proj, cpuId, [unit], fCol, fRow).ok) {
        return {
          type: 'debarkCounter',
          playerId: cpuId,
          counterId: unit.id,
          to: { col: fCol, row: fRow },
        };
      }
    }
  }

  // 3. Sail loaded fleets toward enemy port/coastal targets (Rule 22.1)
  for (const fleet of myFleets) {
    if (fleet.location.kind !== 'hex' || fleet.hasMoved) continue;
    const cargo = cargoByFleet.get(fleet.id) ?? [];
    if (cargo.length === 0) continue;
    if (!canCounterMoveThisTurn(proj, fleet, cpuId).ok) continue;

    const origin = { col: fleet.location.col, row: fleet.location.row };
    const startMin = Math.min(...enemyTargets.map((t) => hexDistance(origin, t)));
    const reachable = findReachableHexes(proj, catalog, cpuId, [fleet]);
    let bestSail: { col: number; row: number; score: number } | null = null;
    for (const dest of reachable.values()) {
      if (violatesParanoidRestriction(proj, catalog, [fleet], dest)) continue;
      const dist = Math.min(...enemyTargets.map((t) => hexDistance({ col: dest.col, row: dest.row }, t)));
      if (dist >= startMin) continue;
      const dHex = getHex(catalog.map, dest.col, dest.row);
      const debarkBonus =
        dHex &&
        (isPortHex(dHex) || (hasTerrain(dHex, 'seashore') && !hasTerrain(dHex, 'mountain'))) &&
        dist <= 2
          ? 8
          : 0;
      const score = (startMin - dist) * 5 + debarkBonus;
      if (!bestSail || score > bestSail.score) {
        bestSail = { col: dest.col, row: dest.row, score };
      }
    }
    if (bestSail) {
      return {
        type: 'moveCounters',
        playerId: cpuId,
        counterIds: [fleet.id],
        to: { col: bestSail.col, row: bestSail.row },
      };
    }
  }

  // 4. Embark an idle co-located land army onto an empty unmoved fleet when amphibious reach improves
  for (const fleet of myFleets) {
    if (fleet.location.kind !== 'hex' || fleet.hasMoved) continue;
    if (!canCounterMoveThisTurn(proj, fleet, cpuId).ok) continue;
    const cargo = cargoByFleet.get(fleet.id) ?? [];
    if (cargo.some((c) => c.type === 'army')) continue;
    const { col: fCol, row: fRow } = fleet.location;
    const castleHere = getHex(catalog.map, fCol, fRow)?.cityId
      ? view.castles[getHex(catalog.map, fCol, fRow)!.cityId!]
      : undefined;
    if (castleHere && view.activeSieges[castleHere.id]) continue;

    const candidateArmy = Object.values(view.counters).find(
      (c) =>
        c.ownerPlayerId === cpuId &&
        c.type === 'army' &&
        c.location.kind === 'hex' &&
        c.location.col === fCol &&
        c.location.row === fRow &&
        !c.hasMoved &&
        !c.transportedThisTurn &&
        canCounterMoveThisTurn(proj, c, cpuId).ok,
    );
    if (!candidateArmy) continue;

    const originDist = Math.min(...enemyTargets.map((t) => hexDistance({ col: fCol, row: fRow }, t)));
    if (originDist <= 1) continue;
    const fleetReach = findReachableHexes(proj, catalog, cpuId, [fleet]);
    const fleetGetsCloser = Array.from(fleetReach.values()).some(
      (d) => Math.min(...enemyTargets.map((t) => hexDistance({ col: d.col, row: d.row }, t))) < originDist,
    );
    if (fleetGetsCloser) {
      return {
        type: 'embarkCounter',
        playerId: cpuId,
        counterId: candidateArmy.id,
        fleetId: fleet.id,
      };
    }
  }

  return null;
}

function chooseCombatDeclaration(
  view: PlayerView,
  catalog: ReferenceCatalog,
): GameAction | null {
  const cpuId = view.viewerPlayerId;
  if (view.turnState.declarationsClosed) return null;
  const proj = publicProjectionFromView(view);

  // Find candidate enemy hexes containing outside enemy combat units not yet attacked this turn
  const enemyHexCoords = new Map<string, HexCoord>();
  for (const c of Object.values(view.counters)) {
    if (
      c.location.kind === 'hex' &&
      !c.location.insideCastle &&
      c.ownerPlayerId !== null &&
      c.ownerPlayerId !== cpuId &&
      (c.type === 'army' || c.type === 'fleet')
    ) {
      const k = hexKey(c.location.col, c.location.row);
      if (!view.turnState.attackedHexKeys.includes(k)) {
        enemyHexCoords.set(k, { col: c.location.col, row: c.location.row });
      }
    }
  }

  // Rule 25.12.1: If any combat unit in a hex already attacks, assign any remaining eligible units in that hex
  const mandatoryUnassigned = findUnassignedMandatoryAttackers(proj, catalog, cpuId);
  if (mandatoryUnassigned.length > 0) {
    let mandatoryDecl: { attackerCounterIds: CounterId[]; targetHex: HexCoord; advantage: number } | null =
      null;
    for (const targetHex of enemyHexCoords.values()) {
      const targetHexData = getHex(catalog.map, targetHex.col, targetHex.row);
      if (!targetHexData) continue;
      const defenders = getOutsideEnemyCombatUnits(proj, cpuId, targetHex);
      if (defenders.length === 0) continue;

      const attackers: Counter[] = [];
      for (const c of Object.values(view.counters)) {
        if (c.ownerPlayerId !== cpuId || c.location.kind !== 'hex') continue;
        if (!isAdjacent(c.location, targetHex)) continue;
        if (!isCounterEligibleToAttack(proj, c, cpuId).ok) continue;
        const fromHexData = getHex(catalog.map, c.location.col, c.location.row);
        if (!fromHexData) continue;
        if (!canUnitCrossHexsideForCombat(catalog.map, proj, c.type, fromHexData, targetHexData, cpuId)) {
          continue;
        }
        attackers.push(c);
      }

      const coversMandatory = attackers.some((a) => mandatoryUnassigned.some((m) => m.id === a.id));
      const combatAttackers = attackers.filter((c) => c.type === 'army' || c.type === 'fleet');
      if (!coversMandatory || combatAttackers.length === 0) continue;

      const effDef =
        defenders.length * (hasTerrain(targetHexData, 'mountain_pass') ? 2 : 1) +
        (hasTerrain(targetHexData, 'mountain') ? 1 : 0);
      const advantage = combatAttackers.length - effDef;
      if (!mandatoryDecl || advantage > mandatoryDecl.advantage) {
        mandatoryDecl = {
          attackerCounterIds: attackers.map((c) => c.id),
          targetHex,
          advantage,
        };
      }
    }

    if (mandatoryDecl) {
      return {
        type: 'declareAttack',
        playerId: cpuId,
        attackerCounterIds: mandatoryDecl.attackerCounterIds,
        targetHex: mandatoryDecl.targetHex,
      };
    }
  }

  let bestDecl: { attackerCounterIds: CounterId[]; targetHex: HexCoord; advantage: number } | null =
    null;

  for (const targetHex of enemyHexCoords.values()) {
    const targetHexData = getHex(catalog.map, targetHex.col, targetHex.row);
    if (!targetHexData) continue;

    const defenders = getOutsideEnemyCombatUnits(proj, cpuId, targetHex);
    if (defenders.length === 0) continue;

    // Collect all adjacent eligible CPU counters that can legally attack this target hex
    const attackers: Counter[] = [];
    for (const c of Object.values(view.counters)) {
      if (c.ownerPlayerId !== cpuId || c.location.kind !== 'hex') continue;
      if (!isAdjacent(c.location, targetHex)) continue;
      if (!isCounterEligibleToAttack(proj, c, cpuId).ok) continue;
      const fromHexData = getHex(catalog.map, c.location.col, c.location.row);
      if (!fromHexData) continue;
      if (!canUnitCrossHexsideForCombat(catalog.map, proj, c.type, fromHexData, targetHexData, cpuId)) {
        continue;
      }
      attackers.push(c);
    }

    const combatAttackers = attackers.filter((c) => c.type === 'army' || c.type === 'fleet');
    if (combatAttackers.length === 0) continue;

    const effDef =
      defenders.length * (hasTerrain(targetHexData, 'mountain_pass') ? 2 : 1) +
      (hasTerrain(targetHexData, 'mountain') ? 1 : 0);
    const advantage = combatAttackers.length - effDef;

    // Attack only when odds are at least even (avoid suicidal attacks)
    if (advantage >= 0 && (!bestDecl || advantage > bestDecl.advantage)) {
      bestDecl = {
        attackerCounterIds: attackers.map((c) => c.id),
        targetHex,
        advantage,
      };
    }
  }

  if (!bestDecl) return null;
  return {
    type: 'declareAttack',
    playerId: cpuId,
    attackerCounterIds: bestDecl.attackerCounterIds,
    targetHex: bestDecl.targetHex,
  };
}

/**
 * Information-safe CPU decision selector.
 * Reads ONLY PlayerView and the legal actions for cpuPlayerId — never inspects
 * opponent hands, concealed personalities, deck order, or game RNG state.
 */
export function chooseCpuAction(
  view: PlayerView,
  legalActions: readonly GameAction[],
  catalog: ReferenceCatalog,
): GameAction | null {
  if (view.phase === 'gameover' || view.activePlayerId !== view.viewerPlayerId) {
    return null;
  }

  const pending = view.pendingDecision;
  if (pending) {
    switch (pending.kind) {
      case 'zorn_deployment':
        return legalActions.find((a) => a.type === 'autoPlaceZornUnits') ?? legalActions[0] ?? null;

      case 'event_loss_choice': {
        // Prefer losing a mercenary over a regular, and a regular over a fleet
        const sorted = [...pending.eligibleCounterIds].sort((a, b) => {
          const ca = view.counters[a]!;
          const cb = view.counters[b]!;
          const scoreA = (ca.isMercenary ? 0 : 2) + (ca.type === 'fleet' ? 1 : 0);
          const scoreB = (cb.isMercenary ? 0 : 2) + (cb.type === 'fleet' ? 1 : 0);
          return scoreA - scoreB;
        });
        return {
          type: 'resolveEventLoss',
          playerId: view.viewerPlayerId,
          counterId: sorted[0]!,
        };
      }

      case 'event_replacement_choice': {
        // Prefer regular return, then mercenary deployment, never skip if a placement exists
        const reg = legalActions.find(
          (a) => a.type === 'resolveEventReplacement' && a.choice.kind === 'regular',
        );
        if (reg) return reg;
        const merc = legalActions.find(
          (a) => a.type === 'resolveEventReplacement' && a.choice.kind === 'mercenary',
        );
        if (merc) return merc;
        return legalActions[0] ?? null;
      }

      case 'combat_retreat_choice': {
        const attack = view.turnState.declaredAttacks.find((a) => a.id === pending.attackId);
        const attCount =
          attack?.attackerCounterIds.filter((id) => {
            const c = view.counters[id];
            return c && (c.type === 'army' || c.type === 'fleet');
          }).length ?? 0;
        const defCount = pending.defenderCounterIds.filter((id) => {
          const c = view.counters[id];
          return c && (c.type === 'army' || c.type === 'fleet');
        }).length;
        const hasMonarch = pending.defenderCounterIds.some(
          (id) => view.counters[id]?.type === 'monarch',
        );

        // Retreat if outnumbered or monarch is exposed to equal/larger force
        if ((attCount > defCount || (hasMonarch && attCount >= defCount)) && pending.legalDestinations.length > 0) {
          const ownCastleDest = pending.legalDestinations.find(
            (d) => d.col === pending.targetHex.col && d.row === pending.targetHex.row,
          );
          const homeCap = catalog.factions.get(view.players[view.viewerPlayerId]!.homeFactionId)!.capitalCoord;
          const safest =
            ownCastleDest ??
            [...pending.legalDestinations].sort(
              (a, b) => hexDistance(a, homeCap) - hexDistance(b, homeCap),
            )[0]!;
          return {
            type: 'resolveRetreatChoice',
            playerId: view.viewerPlayerId,
            attemptRetreat: true,
            destination: safest,
          };
        }
        return { type: 'resolveRetreatChoice', playerId: view.viewerPlayerId, attemptRetreat: false };
      }

      case 'combat_casualty_choice': {
        // Prefer sacrificing mercenaries and units without special terrain abilities
        const sorted = [...pending.eligibleCounterIds].sort((a, b) => {
          const ca = view.counters[a]!;
          const cb = view.counters[b]!;
          const scoreA = (ca.isMercenary ? 0 : 2) + ca.abilities.length;
          const scoreB = (cb.isMercenary ? 0 : 2) + cb.abilities.length;
          return scoreA - scoreB;
        });
        return {
          type: 'resolveCasualtyChoice',
          playerId: view.viewerPlayerId,
          counterIds: sorted.slice(0, pending.requiredLosses),
        };
      }

      case 'combat_advance_choice': {
        // Respect Rule 24.2.2 allied stacking: pick the largest single non-mercenary kingdom group (+ mercenaries)
        const counters = pending.eligibleCounterIds
          .map((id) => view.counters[id]!)
          .filter(Boolean);
        const mercs = counters.filter((c) => c.isMercenary || c.factionId === 'mercenary');
        const byFaction = new Map<string, Counter[]>();
        for (const c of counters) {
          if (c.isMercenary || c.factionId === 'mercenary') continue;
          const list = byFaction.get(c.factionId) ?? [];
          list.push(c);
          byFaction.set(c.factionId, list);
        }
        let bestGroup: Counter[] = [];
        for (const group of byFaction.values()) {
          if (group.length > bestGroup.length) bestGroup = group;
        }
        const chosen = [...bestGroup, ...mercs];
        const proj = publicProjectionFromView(view);
        const canAdvance =
          chosen.length > 0 &&
          canEndMovementAtHex(
            proj,
            view.viewerPlayerId,
            chosen,
            pending.targetHex.col,
            pending.targetHex.row,
          ).ok;
        const reliefCastle = pending.reliefCastleId
          ? view.castles[pending.reliefCastleId]
          : undefined;
        const isDirectRelief = Boolean(
          reliefCastle &&
            pending.targetHex.col === reliefCastle.col &&
            pending.targetHex.row === reliefCastle.row,
        );
        const midHexData = getHex(catalog.map, pending.targetHex.col, pending.targetHex.row);
        const reliefHexData = reliefCastle
          ? getHex(catalog.map, reliefCastle.col, reliefCastle.row)
          : undefined;
        const canRelieveAll = Boolean(
          canAdvance &&
            reliefCastle &&
            midHexData &&
            reliefHexData &&
            canEndMovementAtHex(
              proj,
              view.viewerPlayerId,
              chosen,
              reliefCastle.col,
              reliefCastle.row,
            ).ok &&
            chosen.every((c) => {
              if (c.location.kind !== 'hex') return false;
              const fromHexData = getHex(catalog.map, c.location.col, c.location.row);
              if (!fromHexData) return false;
              return isDirectRelief
                ? canUnitRetreatAcrossHexside(
                    catalog.map,
                    proj,
                    c.type,
                    fromHexData,
                    reliefHexData,
                    view.viewerPlayerId,
                  )
                : canUnitRetreatAcrossHexside(
                    catalog.map,
                    proj,
                    c.type,
                    fromHexData,
                    midHexData,
                    view.viewerPlayerId,
                  ) &&
                    canUnitRetreatAcrossHexside(
                      catalog.map,
                      proj,
                      c.type,
                      midHexData,
                      reliefHexData,
                      view.viewerPlayerId,
                    );
            }),
        );
        const sendAdvancers =
          canAdvance && (!isDirectRelief || canRelieveAll) ? chosen.map((c) => c.id) : [];
        return {
          type: 'resolveAdvanceChoice',
          playerId: view.viewerPlayerId,
          counterIds: sendAdvancers,
          ...(sendAdvancers.length > 0 && reliefCastle && canRelieveAll
            ? { enterReliefCastle: true, reliefInsideCastle: true }
            : {}),
        };
      }

      case 'prisoner_capture_choice':
        return {
          type: 'resolvePrisonerCaptureChoice',
          playerId: view.viewerPlayerId,
          execute: false,
        };

      case 'player_reentry_vote':
        return {
          type: 'resolvePlayerReentryVote',
          playerId: view.viewerPlayerId,
          approve: true,
        };
    }
  }

  switch (view.stage) {
    case 'rollEvents':
    case 'drawCard':
      return legalActions[0] ?? null;

    case 'siegeResolution': {
      const resolveAct = legalActions.find((a) => a.type === 'resolveSiege');
      if (resolveAct) return resolveAct;
      const sortieAct = legalActions.find((a) => {
        if (a.type !== 'declareSiegeSortie') return false;
        const castle = view.castles[a.castleId];
        if (!castle) return false;
        const insideCount = Object.values(view.counters).filter(
          (c) =>
            c.ownerPlayerId === view.viewerPlayerId &&
            c.location.kind === 'hex' &&
            c.location.col === castle.col &&
            c.location.row === castle.row &&
            c.location.insideCastle &&
            (c.type === 'army' || c.type === 'fleet'),
        ).length;
        const check = evaluateSiegeRequirements(
          view,
          catalog,
          view.activeSieges[a.castleId]?.besiegerPlayerId ?? '',
          a.castleId,
        );
        return insideCount >= 2 && insideCount >= check.besiegingCounterIds.length;
      });
      if (sortieAct) return sortieAct;
      return legalActions.find((a) => a.type === 'advanceStage') ?? legalActions[0] ?? null;
    }

    case 'diplomacy': {
      const fpAct = legalActions.find((a) => a.type === 'attemptForcedPeace');
      if (fpAct) return fpAct;
      if (view.turnState.diplomacyDone) {
        return legalActions.find((a) => a.type === 'advanceStage') ?? legalActions[0] ?? null;
      }
      return chooseDiplomacyAction(view, legalActions, catalog);
    }

    case 'movement': {
      // Declare any newly valid siege first
      const siegeAction = legalActions.find((a) => a.type === 'declareSiege');
      if (siegeAction) return siegeAction;

      const seaAction = chooseSeaTransportAction(view, catalog);
      if (seaAction) return seaAction;

      const moveAction = chooseMovementAction(view, catalog);
      if (moveAction) return moveAction;

      return legalActions.find((a) => a.type === 'advanceStage') ?? null;
    }

    case 'combat': {
      if (!view.turnState.declarationsClosed) {
        const decl = chooseCombatDeclaration(view, catalog);
        if (decl) return decl;
      }
      return legalActions[0] ?? null;
    }
  }
}

/**
 * Convenience helper to query the CPU's next legal action from an engine state
 * while strictly enforcing the PlayerView observation boundary.
 */
export function pickCpuActionFromState(
  state: GameState,
  cpuPlayerId: PlayerId,
  catalog: ReferenceCatalog,
): GameAction | null {
  const view = getPlayerView(state, cpuPlayerId);
  const legal = getLegalActions(state, cpuPlayerId, catalog);
  return chooseCpuAction(view, legal, catalog);
}

export type { CardId };
