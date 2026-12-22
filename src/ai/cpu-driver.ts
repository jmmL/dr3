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
import { getHex, getNeighborCoords, hasTerrain, hexDistance, isAdjacent } from '@/engine/map/hex-grid';
import { canEndMovementAtHex, findReachableHexes } from '@/engine/map/pathfinding';
import { canCounterMoveThisTurn, violatesParanoidRestriction } from '@/engine/rules/movement';
import {
  findUnassignedMandatoryAttackers, listCombinedTargets,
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
import {
  buildCastleSiegePlan,
  evaluateMonarchThreat,
  scoreMultiHexAttack,
} from './cpu-tactics';
import { chooseBestEmbassy, chooseReinforcement } from './cpu-strategist';
import { chooseEncirclementMove, listSiegeHoldIds } from './cpu-siege';
import { getCpuProfile, listHostilePlayerIds } from './cpu-archetypes';

function minHexDistance(from: HexCoord, targets: readonly HexCoord[]): number {
  let best = Infinity;
  for (let i = 0; i < targets.length; i += 1) {
    const d = hexDistance(from, targets[i]!);
    if (d < best) best = d;
  }
  return best;
}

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
      ...(p.archetype ? { archetype: p.archetype } : {}),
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

  const archetype = view.players[cpuId]?.archetype;
  const hostile = listHostilePlayerIds(view, catalog, cpuId);
  const homeCapital = catalog.factions.get(view.players[cpuId]!.homeFactionId)!.capitalCoord;
  const enemyCapitals = view.playerIds
    .filter((pid) => pid !== cpuId && !view.players[pid]!.eliminated)
    .map((pid) => catalog.factions.get(view.players[pid]!.homeFactionId)!.capitalCoord);

  if (getCpuProfile(view, cpuId).shrewdDiplomacy) {
    const fronts = [homeCapital, ...enemyCapitals];
    const embassy = chooseBestEmbassy(view, publicProjectionFromView(view), catalog, legalActions, fronts);
    return embassy ?? legalActions.find((a) => a.type === 'skipDiplomacy') ?? legalActions[0]!;
  }

  let bestAction: GameAction | null = null;
  let bestScore = -Infinity;

  for (const act of attempts) {
    if (!act.targetFactionId) continue;
    const fState = view.factions[act.targetFactionId]!;
    const fDef = catalog.factions.get(act.targetFactionId)!;
    // A friendly ruler does not meddle with the allies of players it is at peace with.
    if (
      archetype === 'friendly' &&
      act.fn === 'deactivate' &&
      !(fState.controllerPlayerId && hostile.has(fState.controllerPlayerId))
    ) {
      continue;
    }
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
      score += archetype === 'aggressive' ? 16 : 6; // Swinging an enemy ally is valuable
    }

    // A timid ruler wants friends on its own doorstep.
    if (archetype === 'timid') score -= hexDistance(fDef.capitalCoord, homeCapital) * 1.4;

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

  return bestAction ?? legalActions.find((a) => a.type === 'skipDiplomacy') ?? attempts[0]!;
}

function listEnemyStacks(view: PlayerView, cpuId: PlayerId): Array<HexCoord & { size: number }> {
  const stacks = new Map<string, HexCoord & { size: number }>();
  for (const c of Object.values(view.counters)) {
    if (c.location.kind !== 'hex' || c.location.insideCastle) continue;
    if (c.ownerPlayerId === null || c.ownerPlayerId === cpuId) continue;
    if (c.type !== 'army' && c.type !== 'fleet') continue;
    const { col, row } = c.location;
    const stack = stacks.get(hexKey(col, row)) ?? { col, row, size: 0 };
    stack.size += 1;
    stacks.set(hexKey(col, row), stack);
  }
  return [...stacks.values()];
}

/** Castles whose armies stay at home: every royal castle, or only those with an enemy close by. */
function listGarrisonKeys(
  view: PlayerView,
  catalog: ReferenceCatalog,
  cpuId: PlayerId,
): ReadonlySet<string> {
  const { garrison } = getCpuProfile(view, cpuId);
  const keys = new Set<string>();
  if (garrison === 'none') return keys;
  const enemies = listEnemyStacks(view, cpuId);
  const hostile = listHostilePlayerIds(view, catalog, cpuId);
  for (const castle of Object.values(view.castles)) {
    if (castle.controlledByPlayerId !== cpuId || castle.plundered || !castle.isRoyal) continue;
    const threatened = enemies.some((e) => hexDistance(castle, e) <= 4);
    if (hostile.size > 0 && (garrison === 'always' || threatened)) keys.add(hexKey(castle.col, castle.row));
  }
  return keys;
}

function findHomeMonarch(view: PlayerView, playerId: PlayerId): Counter | undefined {
  const home = view.players[playerId]?.homeFactionId;
  return Object.values(view.counters).find(
    (c) => c.type === 'monarch' && c.factionId === home && c.location.kind === 'hex',
  );
}

function listEnemyHomeMonarchs(view: PlayerView, hostile: ReadonlySet<PlayerId>): HexCoord[] {
  return [...hostile].flatMap((pid) => {
    const at = findHomeMonarch(view, pid)?.location;
    return at?.kind === 'hex' ? [{ col: at.col, row: at.row }] : [];
  });
}

/** A guarded monarch never marches with the armies. */
function listGuardIds(view: PlayerView, cpuId: PlayerId): ReadonlySet<CounterId> {
  const monarch = getCpuProfile(view, cpuId).guardMonarch ? findHomeMonarch(view, cpuId) : undefined;
  return new Set(monarch ? [monarch.id] : []);
}

/** Gets the home monarch inside the nearest safe castle, and keeps it there. */
function shelterMonarch(
  view: PlayerView,
  proj: GameState,
  catalog: ReferenceCatalog,
  cpuId: PlayerId,
): GameAction | null {
  const monarch = findHomeMonarch(view, cpuId);
  if (monarch?.location.kind !== 'hex' || monarch.location.insideCastle || monarch.hasMoved) return null;
  if (!canCounterMoveThisTurn(proj, monarch, cpuId).ok) return null;
  const at = monarch.location;
  const castles = Object.values(view.castles).filter(
    (c) => c.controlledByPlayerId === cpuId && !c.plundered && !view.activeSieges[c.id],
  );
  if (castles.length === 0) return null;
  if (castles.some((c) => c.col === at.col && c.row === at.row)) {
    return { type: 'toggleCastlePosition', playerId: cpuId, counterIds: [monarch.id], insideCastle: true };
  }
  let best: { to: HexCoord; dist: number } | null = null;
  const now = minHexDistance(at, castles);
  for (const dest of findReachableHexes(proj, catalog, cpuId, [monarch]).values()) {
    if (violatesParanoidRestriction(proj, catalog, [monarch], dest)) continue;
    const dist = minHexDistance(dest, castles);
    if (dist < now && (!best || dist < best.dist)) best = { to: { col: dest.col, row: dest.row }, dist };
  }
  if (!best) return null;
  return {
    type: 'moveCounters',
    playerId: cpuId,
    counterIds: [monarch.id],
    to: best.to,
    enterCastle: best.dist === 0,
  };
}

/** The enemy castle offering the most for the least: near home, weakly held, better still with a monarch. */
function pickObjective(
  view: PlayerView,
  catalog: ReferenceCatalog,
  cpuId: PlayerId,
  hostile: ReadonlySet<PlayerId>,
): HexCoord | null {
  const home = catalog.factions.get(view.players[cpuId]!.homeFactionId)!.capitalCoord;
  const monarchs = listEnemyHomeMonarchs(view, hostile);
  let best: { at: HexCoord; value: number } | null = null;
  for (const castle of Object.values(view.castles)) {
    const owner = castle.controlledByPlayerId;
    if (owner === null || !hostile.has(owner) || castle.plundered) continue;
    const garrison = Object.values(view.counters).filter(
      (c) =>
        c.type === 'army' &&
        c.location.kind === 'hex' &&
        c.location.col === castle.col &&
        c.location.row === castle.row,
    ).length;
    const hasMonarch = monarchs.some((m) => m.col === castle.col && m.row === castle.row);
    const value =
      (castle.intrinsicDefense * 5 + (hasMonarch ? 30 : 0) + (view.activeSieges[castle.id] ? 20 : 0)) /
      (castle.intrinsicDefense + garrison + hexDistance(home, castle) / 4 + 1);
    if (!best || value > best.value) best = { at: { col: castle.col, row: castle.row }, value };
  }
  return best?.at ?? null;
}

function chooseMovementAction(
  view: PlayerView,
  catalog: ReferenceCatalog,
): GameAction | null {
  const cpuId = view.viewerPlayerId;
  const proj = publicProjectionFromView(view);

  const guard = getCpuProfile(view, cpuId).guardMonarch
    ? shelterMonarch(view, proj, catalog, cpuId)
    : null;
  if (guard) return guard;

  // Epic 5: Check home-monarch protection first (Rule 26 / 28.2)
  const monarchThreat = evaluateMonarchThreat(view, catalog, cpuId);
  if (monarchThreat?.exposed) {
    if (monarchThreat.canEnterCastleHere) {
      return {
        type: 'toggleCastlePosition',
        playerId: cpuId,
        counterIds: [monarchThreat.monarch.id],
        insideCastle: true,
      };
    }
    if (!monarchThreat.monarch.hasMoved && canCounterMoveThisTurn(proj, monarchThreat.monarch, cpuId).ok) {
      const mCol = monarchThreat.monarchCoord.col;
      const mRow = monarchThreat.monarchCoord.row;
      const coLocatedStack = Object.values(view.counters).filter(
        (c) =>
          c.ownerPlayerId === cpuId &&
          !c.hasMoved &&
          c.location.kind === 'hex' &&
          c.location.col === mCol &&
          c.location.row === mRow &&
          c.type !== 'fleet' &&
          c.type !== 'ambassador' &&
          (c.isMercenary || c.factionId === monarchThreat.monarch.factionId) &&
          canCounterMoveThisTurn(proj, c, cpuId, { withMonarchId: monarchThreat.monarch.id }).ok,
      );
      const escapeGroup = coLocatedStack.length > 0 ? coLocatedStack : [monarchThreat.monarch];
      const reachable = findReachableHexes(proj, catalog, cpuId, escapeGroup);
      let bestEscape: { to: HexCoord; score: number; enterCastle: boolean } | null = null;
      const curCastleDist = monarchThreat.nearestFriendlyCastleCoord
        ? hexDistance(monarchThreat.monarchCoord, monarchThreat.nearestFriendlyCastleCoord)
        : 0;
      const curThreatDist =
        monarchThreat.threatHexes.length > 0
          ? minHexDistance(monarchThreat.monarchCoord, monarchThreat.threatHexes)
          : 0;

      for (const dest of reachable.values()) {
        if (violatesParanoidRestriction(proj, catalog, escapeGroup, dest)) continue;
        const destCoord = { col: dest.col, row: dest.row };
        const newThreatDist =
          monarchThreat.threatHexes.length > 0
            ? minHexDistance(destCoord, monarchThreat.threatHexes)
            : 3;
        const newCastleDist = monarchThreat.nearestFriendlyCastleCoord
          ? hexDistance(destCoord, monarchThreat.nearestFriendlyCastleCoord)
          : 0;
        const destHex = getHex(catalog.map, dest.col, dest.row);
        const destCastle = destHex?.cityId ? view.castles[destHex.cityId] : undefined;
        const safeFriendlyCastle = Boolean(
          destCastle &&
            !destCastle.plundered &&
            destCastle.controlledByPlayerId === cpuId &&
            !view.activeSieges[destCastle.id],
        );
        const score =
          (newThreatDist - curThreatDist) * 10 +
          (monarchThreat.nearestFriendlyCastleCoord ? (curCastleDist - newCastleDist) * 8 : 0) +
          (safeFriendlyCastle ? 24 : 0);
        if (score > 0 && (!bestEscape || score > bestEscape.score)) {
          bestEscape = { to: destCoord, score, enterCastle: safeFriendlyCastle };
        }
      }
      if (bestEscape) {
        return {
          type: 'moveCounters',
          playerId: cpuId,
          counterIds: escapeGroup.map((c) => c.id),
          to: bestEscape.to,
          enterCastle: bestEscape.enterCastle,
        };
      }
    }
  }

  const profile = getCpuProfile(view, cpuId);
  const hostile = listHostilePlayerIds(view, catalog, cpuId);

  // Identify primary strategic targets: enemy combat units outside castles, then enemy castles
  const enemyTargets: HexCoord[] = [];
  for (const c of Object.values(view.counters)) {
    if (
      c.location.kind === 'hex' &&
      c.ownerPlayerId !== null &&
      hostile.has(c.ownerPlayerId) &&
      (c.type === 'army' || c.type === 'fleet') &&
      !c.location.insideCastle
    ) {
      enemyTargets.push({ col: c.location.col, row: c.location.row });
    }
  }
  for (const castle of Object.values(view.castles)) {
    if (castle.controlledByPlayerId !== null && hostile.has(castle.controlledByPlayerId)) {
      enemyTargets.push({ col: castle.col, row: castle.row });
    }
  }
  // With no quarrel to pursue, armies drift home.
  const atPeace = enemyTargets.length === 0;
  if (atPeace) {
    if (!profile.peaceful) return null;
    enemyTargets.push(catalog.factions.get(view.players[cpuId]!.homeFactionId)!.capitalCoord);
  }

  const siegeHoldIds = listSiegeHoldIds(proj, catalog, cpuId);
  const guarded = listGuardIds(view, cpuId);
  const sieged: HexCoord[] = [];
  for (const siege of Object.values(view.activeSieges)) {
    const castle = view.castles[siege.castleId]!;
    if (castle.controlledByPlayerId === cpuId) sieged.push(castle);
  }
  const prize = profile.objective > 0 ? pickObjective(view, catalog, cpuId, hostile) : null;

  // Split stacks to close the ring around an enemy castle when it can be done this turn
  const unavailableIds = new Set([...siegeHoldIds, ...guarded]);
  const homeMonarchHex =
    monarchThreat && monarchThreat.threatHexes.length > 0 ? monarchThreat.monarchCoord : null;
  for (const c of Object.values(view.counters)) {
    if (c.location.kind !== 'hex') continue;
    const { col, row, insideCastle } = c.location;
    const escortsThreatenedMonarch =
      !insideCastle && homeMonarchHex?.col === col && homeMonarchHex.row === row;
    const kingdom = getHex(catalog.map, col, row)?.kingdom;
    const mustLeaveKingdom = Boolean(
      kingdom && view.factions[kingdom as FactionId]?.deactivationGracePlayerIds?.includes(cpuId),
    );
    if (escortsThreatenedMonarch || mustLeaveKingdom) unavailableIds.add(c.id);
  }
  const encircle = chooseEncirclementMove(proj, catalog, cpuId, unavailableIds, hostile);
  if (encircle) {
    return {
      type: 'moveCounters',
      playerId: cpuId,
      counterIds: encircle.counterIds,
      to: encircle.to,
    };
  }

  const siegePlan = buildCastleSiegePlan(view, proj, catalog, cpuId, hostile);
  const enemyStacks = listEnemyStacks(view, cpuId);
  const garrisonKeys = listGarrisonKeys(view, catalog, cpuId);

  // Group unmoved, movable CPU counters by hex & type (land vs fleet)
  const stacksByKey = new Map<string, Counter[]>();
  for (const c of Object.values(view.counters)) {
    if (c.ownerPlayerId !== cpuId || c.hasMoved || c.location.kind !== 'hex') continue;
    if (c.type === 'ambassador' || siegeHoldIds.has(c.id) || guarded.has(c.id)) continue;
    if (!canCounterMoveThisTurn(proj, c, cpuId).ok) continue;
    const stackKey = `${c.location.col},${c.location.row}:${c.type === 'fleet' ? 'fleet' : 'land'}`;
    const list = stacksByKey.get(stackKey) ?? [];
    list.push(c);
    stacksByKey.set(stackKey, list);
  }

  interface CandidateMoveStack {
    readonly movingGroup: Counter[];
    readonly origin: { readonly col: number; readonly row: number };
    readonly startKingdom: string | null;
    readonly inGraceKingdom: boolean;
    readonly isFleetStack: boolean;
    readonly currentMinDist: number;
  }

  const candidateStacks: CandidateMoveStack[] = [];
  for (const stack of stacksByKey.values()) {
    const origin = stack[0]!.location;
    if (origin.kind !== 'hex') continue;
    const isMonarchOnly = stack.length === 1 && stack[0]!.type === 'monarch';
    // Don't wander a lone monarch into danger
    if (isMonarchOnly) continue;
    if (garrisonKeys.has(hexKey(origin.col, origin.row))) continue;

    // Split by same non-mercenary kingdom if multiple kingdoms somehow share a hex
    const firstNonMerc = stack.find((c) => !c.isMercenary && c.factionId !== 'mercenary');
    const movingGroup = stack.filter(
      (c) => c.isMercenary || !firstNonMerc || c.factionId === firstNonMerc.factionId,
    );

    const originKey = hexKey(origin.col, origin.row);
    const startKingdom = getHex(catalog.map, origin.col, origin.row)?.kingdom ?? null;
    const inGraceKingdom = Boolean(
      startKingdom &&
        view.factions[startKingdom as FactionId]?.deactivationGracePlayerIds?.includes(cpuId),
    );
    const isFleetStack = movingGroup.every((c) => c.type === 'fleet');
    const holdingSiegeRing =
      !inGraceKingdom &&
      (isFleetStack
        ? siegePlan.portFleetHexKeys.has(originKey) || siegePlan.ringHoldHexKeys.has(originKey)
        : siegePlan.ringHoldHexKeys.has(originKey));
    if (holdingSiegeRing) continue;

    const currentMinDist = minHexDistance({ col: origin.col, row: origin.row }, enemyTargets);
    candidateStacks.push({
      movingGroup,
      origin: { col: origin.col, row: origin.row },
      startKingdom,
      inGraceKingdom,
      isFleetStack,
      currentMinDist,
    });
  }

  const prioritizePortFleets = siegePlan.portFleetHexKeys.size > 0;
  candidateStacks.sort((a, b) => {
    if (a.inGraceKingdom !== b.inGraceKingdom) return a.inGraceKingdom ? -1 : 1;
    const aFleetPort = a.isFleetStack && prioritizePortFleets;
    const bFleetPort = b.isFleetStack && prioritizePortFleets;
    if (aFleetPort !== bFleetPort) return aFleetPort ? -1 : 1;
    if (a.movingGroup.length !== b.movingGroup.length) {
      return b.movingGroup.length - a.movingGroup.length;
    }
    return a.currentMinDist - b.currentMinDist;
  });

  for (const cand of candidateStacks) {
    const { movingGroup, startKingdom, inGraceKingdom, isFleetStack, currentMinDist } = cand;
    const reachable = findReachableHexes(proj, catalog, cpuId, movingGroup);
    if (reachable.size === 0) continue;

    let bestForStack: { to: HexCoord; score: number; enterCastle: boolean } | null = null;
    for (const dest of reachable.values()) {
      const destHex = getHex(catalog.map, dest.col, dest.row);
      if (!destHex) continue;
      if (violatesParanoidRestriction(proj, catalog, movingGroup, dest)) continue;

      const destKey = hexKey(dest.col, dest.row);
      const newMinDist = minHexDistance({ col: dest.col, row: dest.row }, enemyTargets);
      const progress = currentMinDist - newMinDist;
      const evacuatesGrace = inGraceKingdom && destHex.kingdom !== startKingdom;

      let siegeBonus = 0;
      if (isFleetStack) {
        if (siegePlan.portFleetHexKeys.has(destKey)) siegeBonus += 28;
        else if (siegePlan.uncoveredRingHexKeys.has(destKey)) siegeBonus += 14;
      } else {
        if (siegePlan.uncoveredRingHexKeys.has(destKey)) siegeBonus += 22;
        else if (siegePlan.reinforceRingHexKeys.has(destKey)) siegeBonus += 14;
      }

      if (progress <= 0 && !evacuatesGrace && siegeBonus === 0) continue;
      // Small bands stay put rather than march off alone.
      if (!evacuatesGrace && !isFleetStack && movingGroup.length < profile.minMarchSize) {
        if (siegeBonus === 0 && !atPeace) continue;
      }

      let score = progress * 10 + movingGroup.length * 1.5 + (evacuatesGrace ? 18 : 0) + siegeBonus;
      if (profile.relieve > 0 && sieged.length > 0) {
        score += (minHexDistance(cand.origin, sieged) - minHexDistance(dest, sieged)) * profile.relieve;
      }
      if (prize) {
        score += (hexDistance(cand.origin, prize) - hexDistance(dest, prize)) * profile.objective;
      }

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
        score -= profile.neutralPenalty;
      }

      if (
        profile.dangerPenalty > 0 &&
        enemyStacks.some((e) => e.size > movingGroup.length && hexDistance(dest, e) <= 1)
      ) {
        score -= profile.dangerPenalty;
      }

      // Bonus for defensive terrain when approaching enemies
      if (hasTerrain(destHex, 'mountain') || hasTerrain(destHex, 'mountain_pass')) {
        score += 2;
      }

      const destCastle = destHex.cityId ? view.castles[destHex.cityId] : undefined;
      const safeFriendlyCastle = Boolean(
        destCastle &&
          !destCastle.plundered &&
          destCastle.controlledByPlayerId === cpuId &&
          !view.activeSieges[destCastle.id],
      );

      // Protect monarch from moving close to enemy combat stacks unless entering a safe castle
      const hasHomeMonarch = movingGroup.some(
        (c) => c.type === 'monarch' && c.factionId === view.players[cpuId]?.homeFactionId,
      );
      const hasAnyMonarch = movingGroup.some((c) => c.type === 'monarch');
      if (hasHomeMonarch && newMinDist <= 1 && !safeFriendlyCastle && movingGroup.length <= 3) {
        score -= 25;
      } else if (hasAnyMonarch && newMinDist <= 1 && !safeFriendlyCastle && movingGroup.length <= 2) {
        score -= 15;
      }

      if (score > 0 && (!bestForStack || score > bestForStack.score)) {
        bestForStack = {
          to: { col: dest.col, row: dest.row },
          score,
          enterCastle: safeFriendlyCastle,
        };
      }
    }

    if (bestForStack) {
      return {
        type: 'moveCounters',
        playerId: cpuId,
        counterIds: movingGroup.map((c) => c.id),
        to: bestForStack.to,
        enterCastle: bestForStack.enterCastle,
      };
    }
  }

  return null;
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
  const siegeHoldIds = listSiegeHoldIds(proj, catalog, cpuId);

  const cargoByFleet = new Map<CounterId, Counter[]>();
  const fleetsWithAnyArmy = new Set<CounterId>();
  for (const c of Object.values(view.counters)) {
    if (c.location.kind !== 'aboardFleet') continue;
    if (c.type === 'army') {
      fleetsWithAnyArmy.add(c.location.fleetId);
    }
    if (c.ownerPlayerId === cpuId) {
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

  const hostile = listHostilePlayerIds(view, catalog, cpuId);
  const enemyTargets: HexCoord[] = [];
  for (const castle of Object.values(view.castles)) {
    if (castle.controlledByPlayerId !== null && hostile.has(castle.controlledByPlayerId)) {
      enemyTargets.push({ col: castle.col, row: castle.row });
    }
  }
  for (const c of Object.values(view.counters)) {
    if (
      c.location.kind === 'hex' &&
      c.ownerPlayerId !== null &&
      hostile.has(c.ownerPlayerId) &&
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

    const minDist = minHexDistance({ col: fCol, row: fRow }, enemyTargets);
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
    if (fleet.location.kind !== 'hex' || fleet.hasMoved || siegeHoldIds.has(fleet.id)) continue;
    const cargo = cargoByFleet.get(fleet.id) ?? [];
    if (cargo.length === 0) continue;
    if (!canCounterMoveThisTurn(proj, fleet, cpuId).ok) continue;

    const origin = { col: fleet.location.col, row: fleet.location.row };
    const startMin = minHexDistance(origin, enemyTargets);
    const reachable = findReachableHexes(proj, catalog, cpuId, [fleet]);
    let bestSail: { col: number; row: number; score: number } | null = null;
    for (const dest of reachable.values()) {
      if (violatesParanoidRestriction(proj, catalog, [fleet], dest)) continue;
      const dist = minHexDistance({ col: dest.col, row: dest.row }, enemyTargets);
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
    if (fleet.location.kind !== 'hex' || fleet.hasMoved || siegeHoldIds.has(fleet.id)) continue;
    if (!canCounterMoveThisTurn(proj, fleet, cpuId).ok) continue;
    if (fleetsWithAnyArmy.has(fleet.id)) continue;
    const { col: fCol, row: fRow } = fleet.location;
    const castleHere = getHex(catalog.map, fCol, fRow)?.cityId
      ? view.castles[getHex(catalog.map, fCol, fRow)!.cityId!]
      : undefined;
    if (castleHere && view.activeSieges[castleHere.id]) continue;

    const candidateArmy = Object.values(view.counters).find(
      (c) =>
        c.ownerPlayerId === cpuId &&
        c.type === 'army' &&
        !siegeHoldIds.has(c.id) &&
        c.location.kind === 'hex' &&
        c.location.col === fCol &&
        c.location.row === fRow &&
        !c.hasMoved &&
        !c.transportedThisTurn &&
        canCounterMoveThisTurn(proj, c, cpuId).ok,
    );
    if (!candidateArmy) continue;

    const originDist = minHexDistance({ col: fCol, row: fRow }, enemyTargets);
    if (originDist <= 2) continue;
    const fleetReach = findReachableHexes(proj, catalog, cpuId, [fleet]);
    const fleetGetsCloser = Array.from(fleetReach.values()).some(
      (d) => minHexDistance({ col: d.col, row: d.row }, enemyTargets) < originDist,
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

export function chooseCombatDeclaration(
  view: PlayerView,
  catalog: ReferenceCatalog,
): GameAction | null {
  const cpuId = view.viewerPlayerId;
  if (view.turnState.declarationsClosed) return null;
  const proj = publicProjectionFromView(view);

  const profile = getCpuProfile(view, cpuId);
  const hostile = listHostilePlayerIds(view, catalog, cpuId);

  // Find candidate enemy hexes containing outside enemy combat units not yet attacked this turn,
  // and pre-index eligible CPU attackers by hex once so adjacent lookup is O(6) per target.
  const enemyHexCoords = new Map<string, HexCoord>();
  // Stacks of players it is at peace with: only ever attacked when the rules force it.
  const peaceHexCoords = new Map<string, HexCoord>();
  const eligibleAttackersByHex = new Map<string, Counter[]>();
  for (const c of Object.values(view.counters)) {
    if (c.location.kind !== 'hex' || c.ownerPlayerId === null) continue;
    if (c.ownerPlayerId === cpuId) {
      if (isCounterEligibleToAttack(proj, c, cpuId).ok) {
        const k = hexKey(c.location.col, c.location.row);
        const list = eligibleAttackersByHex.get(k) ?? [];
        list.push(c);
        eligibleAttackersByHex.set(k, list);
      }
      continue;
    }
    if (!c.location.insideCastle && (c.type === 'army' || c.type === 'fleet')) {
      const k = hexKey(c.location.col, c.location.row);
      if (!view.turnState.attackedHexKeys.includes(k)) {
        const wanted = hostile.has(c.ownerPlayerId) ? enemyHexCoords : peaceHexCoords;
        wanted.set(k, { col: c.location.col, row: c.location.row });
      }
    }
  }
  if (eligibleAttackersByHex.size === 0) return null;

  const gatherAdjacentAttackers = (targetHex: HexCoord, targetHexData: NonNullable<ReturnType<typeof getHex>>): Counter[] => {
    const attackers: Counter[] = [];
    for (const nb of getNeighborCoords(catalog.map, targetHex.col, targetHex.row)) {
      const local = eligibleAttackersByHex.get(hexKey(nb.col, nb.row));
      if (!local || local.length === 0) continue;
      const fromHexData = getHex(catalog.map, nb.col, nb.row);
      if (!fromHexData) continue;
      for (const c of local) {
        if (canUnitCrossHexsideForCombat(catalog.map, proj, c.type, fromHexData, targetHexData, cpuId)) {
          attackers.push(c);
        }
      }
    }
    return attackers;
  };

  // Rule 25.12.1: If any combat unit in a hex already attacks, assign any remaining eligible units in that hex
  const mandatoryUnassigned = findUnassignedMandatoryAttackers(proj, catalog, cpuId);
  if (mandatoryUnassigned.length > 0) {
    let mandatoryDecl: { attackerCounterIds: readonly CounterId[]; targetHex: HexCoord; score: number } | null =
      null;
    for (const targetHex of [...enemyHexCoords.values(), ...peaceHexCoords.values()]) {
      const targetHexData = getHex(catalog.map, targetHex.col, targetHex.row);
      if (!targetHexData) continue;
      const defenders = getOutsideEnemyCombatUnits(proj, cpuId, targetHex);
      if (defenders.length === 0) continue;

      const attackers = gatherAdjacentAttackers(targetHex, targetHexData);

      const coversMandatory = attackers.some((a) => mandatoryUnassigned.some((m) => m.id === a.id));
      const combatAttackers = attackers.filter((c) => c.type === 'army' || c.type === 'fleet');
      if (!coversMandatory || combatAttackers.length === 0) continue;

      const scored = scoreMultiHexAttack(view, proj, catalog, cpuId, targetHex, attackers, true);
      const fallbackScore =
        scored?.score ??
        combatAttackers.length -
          defenders.length * (hasTerrain(targetHexData, 'mountain_pass') ? 2 : 1) -
          (hasTerrain(targetHexData, 'mountain') ? 1 : 0);
      if (!mandatoryDecl || fallbackScore > mandatoryDecl.score) {
        mandatoryDecl = {
          attackerCounterIds: scored?.attackerIds ?? attackers.map((c) => c.id),
          targetHex,
          score: fallbackScore,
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
    // No fresh target is in reach, so the leftover units join an attack already declared.
    for (const attack of view.turnState.declaredAttacks) {
      if (attack.attackerPlayerId !== cpuId || attack.resolved) continue;
      const targets = [attack.targetHex, ...(attack.additionalTargetHexes ?? [])];
      const joiners = mandatoryUnassigned.filter(
        (c) =>
          c.location.kind === 'hex' &&
          targets.every((t) => {
            const from = c.location as HexCoord;
            return (
              isAdjacent(from, t) &&
              canUnitCrossHexsideForCombat(
                catalog.map,
                proj,
                c.type,
                getHex(catalog.map, from.col, from.row)!,
                getHex(catalog.map, t.col, t.row)!,
                cpuId,
              )
            );
          }),
      );
      if (joiners.length > 0) {
        return {
          type: 'declareAttack',
          playerId: cpuId,
          attackerCounterIds: joiners.map((c) => c.id),
          targetHex: attack.targetHex,
          ...(attack.additionalTargetHexes
            ? { additionalTargetHexes: attack.additionalTargetHexes }
            : {}),
        };
      }
    }
  }

  let bestDecl: { attackerCounterIds: readonly CounterId[]; targetHex: HexCoord; score: number } | null =
    null;

  for (const targetHex of enemyHexCoords.values()) {
    const targetHexData = getHex(catalog.map, targetHex.col, targetHex.row);
    if (!targetHexData) continue;

    const defenders = getOutsideEnemyCombatUnits(proj, cpuId, targetHex);
    if (defenders.length === 0) continue;

    const attackers = gatherAdjacentAttackers(targetHex, targetHexData);

    const scored = scoreMultiHexAttack(view, proj, catalog, cpuId, targetHex, attackers, false, [], profile.minAttackMod);
    if (scored && (!bestDecl || scored.score > bestDecl.score)) {
      bestDecl = {
        attackerCounterIds: scored.attackerIds,
        targetHex,
        score: scored.score,
      };
    }
  }

  // Also weigh attacking two adjacent stacks as one.
  let bestPair: readonly HexCoord[] = [];
  for (const list of eligibleAttackersByHex.values()) {
    for (const [first, second] of listCombinedTargets(proj, catalog, cpuId, list.map((c) => c.id))) {
      if (!enemyHexCoords.has(hexKey(first.col, first.row))) continue;
      if (!enemyHexCoords.has(hexKey(second.col, second.row))) continue;
      const pool = gatherAdjacentAttackers(first, getHex(catalog.map, first.col, first.row)!).filter(
        (c) =>
          c.location.kind === 'hex' &&
          isAdjacent(c.location, second) &&
          canUnitCrossHexsideForCombat(
            catalog.map,
            proj,
            c.type,
            getHex(catalog.map, c.location.col, c.location.row)!,
            getHex(catalog.map, second.col, second.row)!,
            cpuId,
          ),
      );
      const scored = scoreMultiHexAttack(view, proj, catalog, cpuId, first, pool, false, [second], profile.minAttackMod);
      if (scored && (!bestDecl || scored.score > bestDecl.score)) {
        bestDecl = { attackerCounterIds: scored.attackerIds, targetHex: first, score: scored.score };
        bestPair = [second];
      }
    }
  }

  if (!bestDecl) return null;
  return {
    type: 'declareAttack',
    playerId: cpuId,
    attackerCounterIds: bestDecl.attackerCounterIds,
    targetHex: bestDecl.targetHex,
    ...(bestPair.length > 0 ? { additionalTargetHexes: bestPair } : {}),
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
        if (getCpuProfile(view, view.viewerPlayerId).forwardMuster) {
          const fronts = listEnemyStacks(view, view.viewerPlayerId);
          const forward = fronts.length > 0 ? chooseReinforcement(legalActions, fronts) : null;
          if (forward) return forward;
        }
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
        const hasHomeMonarch = pending.defenderCounterIds.some((id) => {
          const c = view.counters[id];
          return c?.type === 'monarch' && c.factionId === view.players[view.viewerPlayerId]?.homeFactionId;
        });
        const hasMonarch = pending.defenderCounterIds.some(
          (id) => view.counters[id]?.type === 'monarch',
        );

        // Retreat if outnumbered or monarch is exposed to equal/larger force
        if (
          (attCount >= defCount * getCpuProfile(view, view.viewerPlayerId).retreatRatio ||
            (hasHomeMonarch && attCount >= Math.max(1, defCount - 1)) ||
            (hasMonarch && attCount >= defCount)) &&
          pending.legalDestinations.length > 0
        ) {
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
        const proj = publicProjectionFromView(view);
        // Besiegers stay put after a victory unless they are relieving one of our own castles
        const held = pending.reliefCastleId
          ? new Set<CounterId>()
          : listSiegeHoldIds(proj, catalog, view.viewerPlayerId);
        const chosen = [...bestGroup, ...mercs].filter((c) => !held.has(c.id));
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

  const hostile = listHostilePlayerIds(view, catalog, view.viewerPlayerId);
  const wantsSiege = (a: GameAction): boolean => {
    if (a.type !== 'declareSiege') return false;
    const owner = view.castles[a.castleId]?.controlledByPlayerId;
    return !owner || hostile.has(owner);
  };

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
        const { sortieRatio } = getCpuProfile(view, view.viewerPlayerId);
        return insideCount >= 2 && insideCount * sortieRatio >= check.besiegingCounterIds.length;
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
      const siegeAction = legalActions.find(wantsSiege);
      if (siegeAction) return siegeAction;

      const seaAction = chooseSeaTransportAction(view, catalog);
      if (seaAction) return seaAction;

      const moveAction = chooseMovementAction(view, catalog);
      if (moveAction) return moveAction;

      return legalActions.find((a) => a.type === 'advanceStage') ?? null;
    }

    case 'combat': {
      const siegeNow = legalActions.find(wantsSiege);
      if (siegeNow) return siegeNow;
      if (!view.turnState.declarationsClosed) {
        const decl = chooseCombatDeclaration(view, catalog);
        if (decl) return decl;
      }
      // Never fall back to a siege this CPU has just decided against.
      return legalActions.find((a) => a.type !== 'declareSiege') ?? null;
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
