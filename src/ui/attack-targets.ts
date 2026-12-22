import { getOutsideEnemyCombatUnits, isCounterEligibleToAttack } from '@/engine/rules/combat';
import { getHex, getNeighborCoords } from '@/engine/map/hex-grid';
import { canUnitCrossHexsideForCombat } from '@/engine/map/terrain';
import { hexKey } from '@/engine/types';
import type { Counter, GameState, PlayerId, ReferenceCatalog } from '@/engine/types';

/** Adjacent hexes that the given units (all in one hex) could still declare an attack on. */
export function listAttackableHexKeys(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
  units: readonly Counter[],
): Set<string> {
  const keys = new Set<string>();
  const attackers = units.filter((c) => isCounterEligibleToAttack(state, c, playerId).ok);
  if (!attackers.some((c) => c.type === 'army' || c.type === 'fleet')) return keys;
  const origin = attackers[0]!.location;
  if (origin.kind !== 'hex') return keys;
  const originHex = getHex(catalog.map, origin.col, origin.row);
  if (!originHex) return keys;

  for (const nb of getNeighborCoords(catalog.map, origin.col, origin.row)) {
    const k = hexKey(nb.col, nb.row);
    // An attacked hex stays open to units joining a single-stack attack on it.
    const joinable = state.turnState.declaredAttacks.some(
      (atk) => !atk.additionalTargetHexes && hexKey(atk.targetHex.col, atk.targetHex.row) === k,
    );
    if (state.turnState.attackedHexKeys.includes(k) && !joinable) continue;
    if (getOutsideEnemyCombatUnits(state, playerId, nb).length === 0) continue;
    const nbHex = getHex(catalog.map, nb.col, nb.row);
    if (!nbHex) continue;
    const valid = attackers.every((a) =>
      canUnitCrossHexsideForCombat(catalog.map, state, a.type, originHex, nbHex, playerId),
    );
    if (valid) keys.add(k);
  }
  return keys;
}

/** True when any stack of this player could still start an attack. */
export function hasOpenAttack(
  state: GameState,
  catalog: ReferenceCatalog,
  playerId: PlayerId,
): boolean {
  const stacks = new Map<string, Counter[]>();
  for (const c of Object.values(state.counters)) {
    if (c.ownerPlayerId !== playerId || c.location.kind !== 'hex') continue;
    if (!isCounterEligibleToAttack(state, c, playerId).ok) continue;
    const key = `${hexKey(c.location.col, c.location.row)}:${c.type === 'fleet' ? 'sea' : 'land'}`;
    stacks.set(key, [...(stacks.get(key) ?? []), c]);
  }
  return [...stacks.values()].some(
    (units) => listAttackableHexKeys(state, catalog, playerId, units).size > 0,
  );
}
