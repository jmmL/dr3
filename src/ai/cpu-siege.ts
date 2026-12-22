import type {
  CastleId,
  CastleState,
  Counter,
  CounterId,
  FactionId,
  GameState,
  HexCoord,
  PlayerId,
  ReferenceCatalog,
} from '@/engine/types';
import { hexKey } from '@/engine/types';
import { getHex, getNeighborCoords, hasTerrain, hexDistance } from '@/engine/map/hex-grid';
import { canEndMovementAtHex, findReachableHexes } from '@/engine/map/pathfinding';
import { canCounterMoveThisTurn, violatesParanoidRestriction } from '@/engine/rules/movement';
import {
  canUnitCrossHexsideForCombat,
  isCoastalHex,
  isLandBoundaryBlockedForFleet,
  isPureWaterHex,
  isWaterBoundaryBlockedForLand,
} from '@/engine/map/terrain';
import { evaluateSiegeRequirements } from '@/engine/rules/siege';

export interface EncirclementMove {
  readonly castleId: CastleId;
  readonly counterIds: readonly CounterId[];
  readonly to: HexCoord;
}

interface Placement {
  readonly unit: Counter;
  readonly to: HexCoord;
  readonly inPlace: boolean;
  readonly covers: ReadonlySet<string>;
  readonly cost: number;
}

/** Besiegers of the CPU's active sieges. Moving any of them away risks lifting the siege. */
export function listSiegeHoldIds(
  proj: GameState,
  catalog: ReferenceCatalog,
  cpuId: PlayerId,
): ReadonlySet<CounterId> {
  const held = new Set<CounterId>();
  for (const siege of Object.values(proj.activeSieges)) {
    if (siege.besiegerPlayerId !== cpuId) continue;
    const check = evaluateSiegeRequirements(proj, catalog, cpuId, siege.castleId, {
      ignoreBadOmens: true,
    });
    check.besiegingCounterIds.forEach((id) => held.add(id));
  }
  return held;
}

/** Ring hexes a besieger on `from` would cover: its own hex plus its Zone of Siege (Rule 17.3). */
function coverageFrom(
  catalog: ReferenceCatalog,
  unit: Counter,
  from: HexCoord,
  ring: readonly HexCoord[],
): Set<string> {
  const covers = new Set<string>([hexKey(from.col, from.row)]);
  const fromHex = getHex(catalog.map, from.col, from.row)!;
  for (const adj of ring) {
    if (hexDistance(from, adj) !== 1) continue;
    const adjHex = getHex(catalog.map, adj.col, adj.row);
    if (!adjHex) continue;
    const covered =
      unit.type === 'fleet'
        ? (hasTerrain(adjHex, 'sea') || isCoastalHex(adjHex)) &&
          !isLandBoundaryBlockedForFleet(catalog.map, fromHex, adjHex)
        : !(hasTerrain(adjHex, 'sea') && isPureWaterHex(adjHex)) &&
          (!isWaterBoundaryBlockedForLand(catalog.map, fromHex, adjHex) || hasTerrain(adjHex, 'lake'));
    if (covered) covers.add(hexKey(adj.col, adj.row));
  }
  return covers;
}

function entersNeutralKingdom(
  proj: GameState,
  catalog: ReferenceCatalog,
  path: readonly HexCoord[],
): boolean {
  return path.some((step) => {
    const kingdom = getHex(catalog.map, step.col, step.row)?.kingdom;
    return Boolean(kingdom && proj.factions[kingdom as FactionId]?.status === 'neutral');
  });
}

/** Every ring hex each free unit could besiege from this turn, including where it already stands. */
function listPlacements(
  proj: GameState,
  catalog: ReferenceCatalog,
  cpuId: PlayerId,
  castle: CastleState,
  ring: readonly HexCoord[],
  units: readonly Counter[],
  reachCache: Map<string, ReturnType<typeof findReachableHexes>>,
): Placement[] {
  const castleHex = getHex(catalog.map, castle.col, castle.row)!;
  const placements: Placement[] = [];
  const canBesiegeFrom = (unit: Counter, to: HexCoord): boolean => {
    const hex = getHex(catalog.map, to.col, to.row);
    return Boolean(hex && canUnitCrossHexsideForCombat(catalog.map, proj, unit.type, hex, castleHex, cpuId));
  };
  const place = (unit: Counter, to: HexCoord, inPlace: boolean, cost: number): void => {
    placements.push({ unit, to, inPlace, cost, covers: coverageFrom(catalog, unit, to, ring) });
  };

  for (const unit of units) {
    if (unit.location.kind !== 'hex') continue;
    const here = { col: unit.location.col, row: unit.location.row };
    const distance = hexDistance(here, { col: castle.col, row: castle.row });
    if (distance === 1 && canBesiegeFrom(unit, here)) place(unit, here, true, 0);
    if (unit.hasMoved || !canCounterMoveThisTurn(proj, unit, cpuId).ok) continue;
    // Each hex costs at least 1 MP, so units further off than this cannot arrive this turn.
    if (distance > unit.movementRemaining + 1) continue;

    // Identical units in one stack share a route map, which keeps pathfinding cheap.
    const profile = [
      here.col,
      here.row,
      unit.type,
      unit.factionId,
      unit.movementRemaining,
      unit.movementAllowance,
      unit.usedLeaderBonus,
      ...unit.abilities,
    ].join('|');
    let reach = reachCache.get(profile);
    if (!reach) {
      reach = findReachableHexes(proj, catalog, cpuId, [unit]);
      reachCache.set(profile, reach);
    }
    for (const to of ring) {
      const dest = reach.get(hexKey(to.col, to.row));
      if (!dest || !canBesiegeFrom(unit, to)) continue;
      if (entersNeutralKingdom(proj, catalog, dest.path)) continue;
      if (violatesParanoidRestriction(proj, catalog, [unit], to)) continue;
      if (!canEndMovementAtHex(proj, cpuId, [unit], to.col, to.row).ok) continue;
      place(unit, to, false, dest.cost);
    }
  }
  return placements;
}

/**
 * Greedy cover: pick units (preferring ones already in position) until the ring is closed,
 * the port has a fleet and the strength requirement is met. Returns null if that is impossible.
 */
function assignRing(
  castle: CastleState,
  ring: readonly HexCoord[],
  placements: readonly Placement[],
  strength: number,
): Placement[] | null {
  const chosen: Placement[] = [];
  const used = new Set<CounterId>();
  const covered = new Set<string>();
  const factionAt = new Map<string, FactionId>();

  for (;;) {
    const needsFleet = castle.isPort && !chosen.some((p) => p.unit.type === 'fleet');
    const open = ring.filter((n) => !covered.has(hexKey(n.col, n.row))).length;
    if (open === 0 && !needsFleet && chosen.length >= strength) return chosen;

    let best: Placement | null = null;
    let bestScore = -Infinity;
    for (const p of placements) {
      if (used.has(p.unit.id)) continue;
      const faction = p.unit.isMercenary ? undefined : p.unit.factionId;
      const occupant = factionAt.get(hexKey(p.to.col, p.to.row));
      // Allied kingdoms may not stack with each other (Rule 24.2.2).
      if (faction && faction !== 'mercenary' && occupant && occupant !== faction) continue;
      let gain = 0;
      p.covers.forEach((k) => {
        if (!covered.has(k)) gain += 1;
      });
      const score =
        gain * 100 +
        (needsFleet && p.unit.type === 'fleet' ? 150 : 0) +
        (p.inPlace ? 50 : 0) -
        p.cost;
      if (score > bestScore) {
        best = p;
        bestScore = score;
      }
    }
    if (!best) return null;
    chosen.push(best);
    used.add(best.unit.id);
    best.covers.forEach((k) => covered.add(k));
    if (!best.unit.isMercenary && best.unit.factionId !== 'mercenary') {
      factionAt.set(hexKey(best.to.col, best.to.row), best.unit.factionId);
    }
  }
}

/**
 * Finds the next move that completes (or strengthens) a siege this turn by sending units from
 * one or more stacks to different sides of an enemy castle. Call repeatedly: each call returns
 * one move, and null once nothing more is worth doing.
 */
export function chooseEncirclementMove(
  proj: GameState,
  catalog: ReferenceCatalog,
  cpuId: PlayerId,
  unavailableIds: ReadonlySet<CounterId>,
  hostileIds?: ReadonlySet<PlayerId>,
): EncirclementMove | null {
  const units = Object.values(proj.counters).filter(
    (c) =>
      c.ownerPlayerId === cpuId &&
      (c.type === 'army' || c.type === 'fleet') &&
      c.location.kind === 'hex' &&
      !unavailableIds.has(c.id) &&
      (c.cannotActUntilRound === null || proj.round >= c.cannotActUntilRound),
  );
  const reachCache = new Map<string, ReturnType<typeof findReachableHexes>>();
  let best: { move: EncirclementMove; score: number } | null = null;

  for (const castle of Object.values(proj.castles)) {
    if (castle.plundered || castle.controlledByPlayerId === null || castle.controlledByPlayerId === cpuId) {
      continue;
    }
    if (hostileIds && !hostileIds.has(castle.controlledByPlayerId)) continue;
    const siege = proj.activeSieges[castle.id];
    if (siege && siege.besiegerPlayerId !== cpuId) continue;
    // Skip castles too far away for enough units to matter, before the costlier checks.
    const nearby = units.filter(
      (u) =>
        u.location.kind === 'hex' &&
        hexDistance(u.location, castle) <= (u.hasMoved ? 1 : u.movementRemaining + 1),
    );
    if (nearby.length < Math.max(1, castle.intrinsicDefense)) continue;
    const current = evaluateSiegeRequirements(proj, catalog, cpuId, castle.id);
    // Twice the defence adds +1 to the siege roll (Rule 17.9); declare first, then reinforce.
    if (current.ok && !siege) continue;
    const strength = Math.max(1, current.totalDefense) * (siege ? 2 : 1);
    if (siege && current.besiegingCounterIds.length >= strength) continue;

    const ring = getNeighborCoords(catalog.map, castle.col, castle.row);
    const placements = listPlacements(proj, catalog, cpuId, castle, ring, nearby, reachCache);
    if (new Set(placements.map((p) => p.unit.id)).size < strength) continue;
    const chosen = assignRing(castle, ring, placements, strength);
    const next = chosen?.find((p) => !p.inPlace);
    if (!chosen || !next) continue;

    // Confirm against the engine's own rule check before committing anyone.
    const counters = { ...proj.counters };
    for (const p of chosen) {
      counters[p.unit.id] = {
        ...p.unit,
        location: { kind: 'hex', col: p.to.col, row: p.to.row, insideCastle: false },
      };
    }
    if (!evaluateSiegeRequirements({ ...proj, counters }, catalog, cpuId, castle.id).ok) continue;

    const movesNeeded = chosen.filter((p) => !p.inPlace).length;
    const score =
      (siege ? -50 : 0) +
      (castle.isRoyal ? 20 : 0) +
      castle.intrinsicDefense * 2 -
      strength * 3 -
      movesNeeded;
    if (!best || score > best.score) {
      best = {
        // One unit per move: each route was checked for that unit on its own.
        move: { castleId: castle.id, counterIds: [next.unit.id], to: next.to },
        score,
      };
    }
  }

  return best?.move ?? null;
}
