import type {
  CastleId,
  Counter,
  CounterId,
  GameState,
  HexCoord,
  PlayerId,
  PlayerView,
  ReferenceCatalog,
} from '@/engine/types';
import { hexKey } from '@/engine/types';
import { getHex, getNeighborCoords, hasTerrain, hexDistance, isAdjacent } from '@/engine/map/hex-grid';
import {
  canUnitCrossHexsideForCombat,
  isCoastalHex,
  isLandBoundaryBlockedForFleet,
  isPureWaterHex,
  isWaterBoundaryBlockedForLand,
} from '@/engine/map/terrain';
import { computeCombatMath } from '@/engine/rules/combat';
import { PERSONALITY_IDS } from '@/engine/rules/personalities';

export interface CastleSiegePlan {
  readonly targetCastleIds: readonly CastleId[];
  readonly uncoveredRingHexKeys: ReadonlySet<string>;
  readonly portFleetHexKeys: ReadonlySet<string>;
  readonly reinforceRingHexKeys: ReadonlySet<string>;
  readonly ringHoldHexKeys: ReadonlySet<string>;
}

export interface MonarchThreatReport {
  readonly monarch: Counter;
  readonly monarchCoord: HexCoord;
  readonly exposed: boolean;
  readonly canEnterCastleHere: boolean;
  readonly nearestFriendlyCastleCoord: HexCoord | null;
  readonly threatHexes: readonly HexCoord[];
}

export interface MultiHexAttackScore {
  readonly attackerIds: readonly CounterId[];
  readonly score: number;
  readonly netMod: number;
  readonly originHexCount: number;
}

/**
 * Evaluates intact enemy castles to identify uncovered siege-ring hexes, missing port fleets,
 * and staging hexes so the CPU deliberately assembles legal 3-requirement sieges (Rule 17.1).
 */
export function buildCastleSiegePlan(
  view: PlayerView,
  proj: GameState,
  catalog: ReferenceCatalog,
  cpuId: PlayerId,
  hostileIds?: ReadonlySet<PlayerId>,
): CastleSiegePlan {
  const uncoveredRingHexKeys = new Set<string>();
  const portFleetHexKeys = new Set<string>();
  const reinforceRingHexKeys = new Set<string>();
  const ringHoldHexKeys = new Set<string>();

  let myActiveArmies = 0;
  let myActiveFleets = 0;
  const friendlyHexCounters = new Map<string, Counter[]>();
  const enemyOutsideByHex = new Map<string, number>();
  const enemyInsideByHex = new Map<string, number>();

  for (const c of Object.values(view.counters)) {
    if (c.ownerPlayerId === null || c.location.kind !== 'hex') continue;
    const k = hexKey(c.location.col, c.location.row);
    if (c.ownerPlayerId !== cpuId) {
      if (c.type === 'army' || c.type === 'fleet') {
        if (c.location.insideCastle) {
          enemyInsideByHex.set(k, (enemyInsideByHex.get(k) ?? 0) + 1);
        } else {
          enemyOutsideByHex.set(k, (enemyOutsideByHex.get(k) ?? 0) + 1);
        }
      }
      continue;
    }
    if (c.cannotActUntilRound !== null && view.round < c.cannotActUntilRound) continue;
    if (c.factionId !== 'mercenary' && view.factions[c.factionId]?.status === 'confused') continue;
    if (c.type === 'army') myActiveArmies += 1;
    else if (c.type === 'fleet') myActiveFleets += 1;
    if (c.type === 'army' || c.type === 'fleet') {
      const list = friendlyHexCounters.get(k) ?? [];
      list.push(c);
      friendlyHexCounters.set(k, list);
    }
  }

  const candidates: Array<{
    readonly castleId: CastleId;
    readonly priority: number;
    readonly uncovered: readonly string[];
    readonly portNeeds: readonly string[];
    readonly reinforce: readonly string[];
    readonly hold: readonly string[];
  }> = [];

  for (const castle of Object.values(view.castles)) {
    if (
      castle.plundered ||
      castle.controlledByPlayerId === null ||
      castle.controlledByPlayerId === cpuId ||
      (hostileIds && !hostileIds.has(castle.controlledByPlayerId)) ||
      view.activeSieges[castle.id]
    ) {
      continue;
    }
    const castleHex = getHex(catalog.map, castle.col, castle.row);
    if (!castleHex) continue;
    const neighbors = getNeighborCoords(catalog.map, castle.col, castle.row);
    if (neighbors.length === 0) continue;

    const castleKey = hexKey(castle.col, castle.row);
    const outsideEnemyCount = enemyOutsideByHex.get(castleKey) ?? 0;
    const insideEnemyCount = enemyInsideByHex.get(castleKey) ?? 0;
    if (outsideEnemyCount > 1) continue;

    const totalDefense = castle.intrinsicDefense + insideEnemyCount;
    if (myActiveArmies + myActiveFleets < totalDefense) continue;
    if (castle.isPort && myActiveFleets === 0) continue;

    const coveredKeys = new Set<string>();
    const adjacentBesiegers: Counter[] = [];
    const adjacentHoldKeys: string[] = [];
    const portCandidates: string[] = [];
    const portCandidateSet = new Set<string>();
    const landCandidates: string[] = [];
    const landCandidateSet = new Set<string>();

    for (const nb of neighbors) {
      const nbKey = hexKey(nb.col, nb.row);
      const nbHex = getHex(catalog.map, nb.col, nb.row);
      if (!nbHex) continue;

      if (canUnitCrossHexsideForCombat(catalog.map, proj, 'fleet', nbHex, castleHex, cpuId)) {
        portCandidates.push(nbKey);
        portCandidateSet.add(nbKey);
      }
      if (canUnitCrossHexsideForCombat(catalog.map, proj, 'army', nbHex, castleHex, cpuId)) {
        landCandidates.push(nbKey);
        landCandidateSet.add(nbKey);
      }

      const mineHere = friendlyHexCounters.get(nbKey) ?? [];
      const crossing = mineHere.filter((u) =>
        canUnitCrossHexsideForCombat(catalog.map, proj, u.type, nbHex, castleHex, cpuId),
      );
      if (crossing.length === 0) continue;

      adjacentBesiegers.push(...crossing);
      adjacentHoldKeys.push(nbKey);
      coveredKeys.add(nbKey);

      for (const adj of neighbors) {
        if (hexDistance(nb, adj) !== 1) continue;
        const adjHex = getHex(catalog.map, adj.col, adj.row);
        if (!adjHex) continue;
        const adjKey = hexKey(adj.col, adj.row);
        for (const u of crossing) {
          if (u.type === 'fleet') {
            if (
              (hasTerrain(adjHex, 'sea') || isCoastalHex(adjHex)) &&
              !isLandBoundaryBlockedForFleet(catalog.map, nbHex, adjHex)
            ) {
              coveredKeys.add(adjKey);
            }
          } else {
            const isOpenSea = hasTerrain(adjHex, 'sea') && isPureWaterHex(adjHex);
            if (
              !isOpenSea &&
              (!isWaterBoundaryBlockedForLand(catalog.map, nbHex, adjHex) ||
                hasTerrain(adjHex, 'lake'))
            ) {
              coveredKeys.add(adjKey);
            }
          }
        }
      }
    }

    const uncovered = neighbors
      .map((n) => hexKey(n.col, n.row))
      .filter((k) => !coveredKeys.has(k) && (landCandidateSet.has(k) || portCandidateSet.has(k)));
    const hasPortFleet = adjacentBesiegers.some((u) => u.type === 'fleet');
    const portNeeds = castle.isPort && !hasPortFleet ? portCandidates : [];
    const reinforce = adjacentBesiegers.length < totalDefense ? landCandidates : [];
    const hold =
      adjacentBesiegers.length >= 2 || (adjacentBesiegers.length >= 1 && neighbors.length - coveredKeys.size <= 3)
        ? adjacentHoldKeys
        : [];

    const priority =
      adjacentBesiegers.length * 10 -
      uncovered.length * 4 -
      totalDefense * 2 +
      (castle.isRoyal ? 6 : 0) +
      (hasPortFleet ? 4 : 0);

    candidates.push({
      castleId: castle.id,
      priority,
      uncovered,
      portNeeds,
      reinforce,
      hold,
    });
  }

  candidates.sort((a, b) => b.priority - a.priority);
  const top = candidates.slice(0, 3);
  for (const item of top) {
    item.uncovered.forEach((k) => uncoveredRingHexKeys.add(k));
    item.portNeeds.forEach((k) => portFleetHexKeys.add(k));
    item.reinforce.forEach((k) => reinforceRingHexKeys.add(k));
    item.hold.forEach((k) => ringHoldHexKeys.add(k));
  }

  return {
    targetCastleIds: top.map((c) => c.castleId),
    uncoveredRingHexKeys,
    portFleetHexKeys,
    reinforceRingHexKeys,
    ringHoldHexKeys,
  };
}

/**
 * Evaluates whether the CPU's home monarch is dangerously exposed outside a castle
 * so Step E movement can shelter or escort it first (Rule 26 / 28.2).
 */
export function evaluateMonarchThreat(
  view: PlayerView,
  catalog: ReferenceCatalog,
  cpuId: PlayerId,
): MonarchThreatReport | null {
  const homeFactionId = view.players[cpuId]?.homeFactionId;
  if (!homeFactionId) return null;

  const monarch = Object.values(view.counters).find(
    (c) =>
      c.ownerPlayerId === cpuId &&
      c.type === 'monarch' &&
      c.factionId === homeFactionId &&
      c.location.kind === 'hex',
  );
  if (!monarch || monarch.location.kind !== 'hex') return null;

  const monarchCoord: HexCoord = { col: monarch.location.col, row: monarch.location.row };
  const insideCastle = monarch.location.insideCastle;
  const hex = getHex(catalog.map, monarchCoord.col, monarchCoord.row);
  const castleHere = hex?.cityId ? view.castles[hex.cityId] : undefined;
  const canEnterCastleHere = Boolean(
    !insideCastle &&
      !monarch.hasMoved &&
      castleHere &&
      !castleHere.plundered &&
      castleHere.controlledByPlayerId === cpuId &&
      !view.activeSieges[castleHere.id],
  );

  let coLocatedFriendlyCombat = 0;
  let nearbyEnemyCombat = 0;
  const threatHexes: HexCoord[] = [];

  for (const c of Object.values(view.counters)) {
    if (c.location.kind !== 'hex' || (c.type !== 'army' && c.type !== 'fleet')) continue;
    if (c.ownerPlayerId === cpuId) {
      if (c.location.col === monarchCoord.col && c.location.row === monarchCoord.row) {
        coLocatedFriendlyCombat += 1;
      }
    } else if (c.ownerPlayerId !== null && !c.location.insideCastle) {
      const d = hexDistance(monarchCoord, { col: c.location.col, row: c.location.row });
      if (d <= 2) {
        nearbyEnemyCombat += 1;
        threatHexes.push({ col: c.location.col, row: c.location.row });
      }
    }
  }

  let nearestFriendlyCastleCoord: HexCoord | null = null;
  let bestCastleDist = Infinity;
  for (const cas of Object.values(view.castles)) {
    if (cas.controlledByPlayerId !== cpuId || cas.plundered) continue;
    const d = hexDistance(monarchCoord, { col: cas.col, row: cas.row });
    if (d < bestCastleDist) {
      bestCastleDist = d;
      nearestFriendlyCastleCoord = { col: cas.col, row: cas.row };
    }
  }

  const exposed = Boolean(
    !insideCastle &&
      nearbyEnemyCombat > 0 &&
      (nearbyEnemyCombat >= coLocatedFriendlyCombat || coLocatedFriendlyCombat <= 1),
  );

  return {
    monarch,
    monarchCoord,
    exposed,
    canEnterCastleHere,
    nearestFriendlyCastleCoord,
    threatHexes,
  };
}

/**
 * Scores a combined multi-hex attack using actual combat math, converging-origin count,
 * Siege Relief / enemy-monarch priority, and home-monarch protection.
 */
export function scoreMultiHexAttack(
  view: PlayerView,
  proj: GameState,
  catalog: ReferenceCatalog,
  cpuId: PlayerId,
  targetHex: HexCoord,
  attackerPool: readonly Counter[],
  includeHomeMonarchOverride = false,
  additionalTargetHexes: readonly HexCoord[] = [],
  minNetMod = 0,
): MultiHexAttackScore | null {
  const homeFactionId = view.players[cpuId]?.homeFactionId;
  const targets = [targetHex, ...additionalTargetHexes];
  const isTarget = (col: number, row: number) => targets.some((t) => t.col === col && t.row === row);
  const defenders = Object.values(view.counters).filter(
    (c) =>
      c.location.kind === 'hex' &&
      isTarget(c.location.col, c.location.row) &&
      !c.location.insideCastle &&
      c.ownerPlayerId !== null &&
      c.ownerPlayerId !== cpuId &&
      (c.type === 'army' || c.type === 'fleet'),
  );
  if (defenders.length === 0) return null;
  const defenderPlayerId = defenders[0]!.ownerPlayerId!;

  // Protect home monarch from pointless combat risk unless explicitly needed (mandatory stack)
  const filteredAttackers = attackerPool.filter((c) => {
    if (c.type !== 'monarch') return true;
    if (c.factionId === 'mercenary') return false;
    if (c.factionId !== homeFactionId) {
      return view.factions[c.factionId]?.personalityCardId === PERSONALITY_IDS.GENIUS;
    }
    return includeHomeMonarchOverride;
  });

  const combatAttackers = filteredAttackers.filter((c) => c.type === 'army' || c.type === 'fleet');
  if (combatAttackers.length === 0) return null;

  const math = computeCombatMath(
    proj,
    catalog,
    filteredAttackers.map((c) => c.id),
    targetHex,
    defenderPlayerId,
    additionalTargetHexes,
  );
  if (!math) return null;

  const netMod = math.totalAttackerMod - math.totalDefenderMod;
  const originKeys = new Set<string>();
  for (const c of combatAttackers) {
    if (c.location.kind === 'hex') {
      originKeys.add(hexKey(c.location.col, c.location.row));
    }
  }
  const originHexCount = originKeys.size;

  const targetHasEnemyMonarch = Object.values(view.counters).some(
    (c) =>
      c.type === 'monarch' &&
      c.ownerPlayerId === defenderPlayerId &&
      c.location.kind === 'hex' &&
      isTarget(c.location.col, c.location.row) &&
      !c.location.insideCastle,
  );
  const relivesFriendlySiege = Object.values(view.castles).some(
    (cas) =>
      !cas.plundered &&
      cas.controlledByPlayerId === cpuId &&
      Boolean(view.activeSieges[cas.id]) &&
      targets.some((t) => isAdjacent(t, { col: cas.col, row: cas.row })),
  );
  const clearsCastleDefenders = Object.values(view.castles).some(
    (cas) =>
      !cas.plundered &&
      cas.controlledByPlayerId === defenderPlayerId &&
      isTarget(cas.col, cas.row),
  );

  // Avoid suicidal single-hex attacks; allow slight -1 if multi-hex siege relief
  // Relieving our own siege is worth slightly worse odds, if the attack comes from two sides.
  const reliefPush = relivesFriendlySiege && originHexCount >= 2 && combatAttackers.length >= 2;
  if (netMod < (reliefPush ? Math.min(minNetMod, 0) - 1 : minNetMod)) return null;

  const score =
    netMod * 12 +
    (combatAttackers.length - math.effectiveDefenderStrength) * 3 +
    (originHexCount >= 2 && netMod >= 0 ? (originHexCount - 1) * 7 : 0) +
    (targetHasEnemyMonarch ? 18 : 0) +
    (relivesFriendlySiege ? 14 : 0) +
    (clearsCastleDefenders ? 10 : 0);

  return {
    attackerIds: filteredAttackers.map((c) => c.id),
    score,
    netMod,
    originHexCount,
  };
}
