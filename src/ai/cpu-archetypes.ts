import type { CpuArchetype, PlayerId, PlayerView, ReferenceCatalog } from '@/engine/types';
import { getHex } from '@/engine/map/hex-grid';

/** The knobs that give each CPU opponent its own style of play. None of them bend the rules. */
export interface CpuProfile {
  /** Lowest (attacker − defender) modifier it will start a battle at. */
  readonly minAttackMod: number;
  /** Retreats when attackers are at least this multiple of the defenders (above 1 means "more than"). */
  readonly retreatRatio: number;
  /** Movement score lost for crossing a neutral kingdom. */
  readonly neutralPenalty: number;
  /** Movement score lost for ending next to an enemy force bigger than the moving stack. */
  readonly dangerPenalty: number;
  /** Which of its own castles keep their armies at home. */
  readonly garrison: 'none' | 'threatened' | 'always';
  /** Smallest land stack it will march towards the enemy. */
  readonly minMarchSize: number;
  /** Sorties when besiegers number no more than this multiple of the defenders. */
  readonly sortieRatio: number;
  /** Goes after one opponent at a time: the one easiest to beat. */
  readonly singleTarget: boolean;
  /** Fights only players who have attacked it or marched into its kingdom. */
  readonly peaceful: boolean;
}

const BALANCED: CpuProfile = {
  minAttackMod: 0,
  retreatRatio: 1.01,
  neutralPenalty: 22,
  dangerPenalty: 0,
  garrison: 'none',
  minMarchSize: 1,
  sortieRatio: 1,
  singleTarget: false,
  peaceful: false,
};

/** `balanced` is the default CPU and the behaviour of games saved before personalities existed. */
export const CPU_PROFILES: Readonly<Record<CpuArchetype | 'balanced', CpuProfile>> = {
  balanced: BALANCED,
  aggressive: { ...BALANCED, minAttackMod: -1, retreatRatio: 2, neutralPenalty: 6, sortieRatio: 2 },
  timid: {
    ...BALANCED,
    minAttackMod: 1,
    retreatRatio: 1,
    neutralPenalty: 30,
    dangerPenalty: 25,
    garrison: 'always',
    minMarchSize: 3,
    sortieRatio: 0.5,
  },
  strategist: { ...BALANCED, dangerPenalty: 8, garrison: 'threatened', singleTarget: true },
  friendly: { ...BALANCED, neutralPenalty: 30, peaceful: true },
};

export function getCpuProfile(view: PlayerView, cpuId: PlayerId): CpuProfile {
  return CPU_PROFILES[view.players[cpuId]?.archetype ?? 'balanced'] ?? BALANCED;
}

/** The opponents this CPU is currently willing to attack, besiege or march on. */
export function listHostilePlayerIds(
  view: PlayerView,
  catalog: ReferenceCatalog,
  cpuId: PlayerId,
): ReadonlySet<PlayerId> {
  const profile = getCpuProfile(view, cpuId);
  const me = view.players[cpuId]!;
  const rivals = view.playerIds.filter((pid) => pid !== cpuId && !view.players[pid]!.eliminated);

  if (profile.peaceful) {
    const trespassers = new Set<PlayerId>();
    for (const c of Object.values(view.counters)) {
      if (c.ownerPlayerId === null || c.location.kind !== 'hex') continue;
      if (c.type !== 'army' && c.type !== 'fleet') continue;
      const kingdom = getHex(catalog.map, c.location.col, c.location.row)?.kingdom;
      if (kingdom === me.homeFactionId) trespassers.add(c.ownerPlayerId);
    }
    return new Set(rivals.filter((pid) => me.attackedBy?.includes(pid) || trespassers.has(pid)));
  }

  if (profile.singleTarget && rivals.length > 1) {
    const strength = (pid: PlayerId): number => {
      let total = 0;
      for (const c of Object.values(view.counters)) {
        if (c.ownerPlayerId === pid && c.location.kind === 'hex' && c.type === 'army') total += 1;
      }
      for (const castle of Object.values(view.castles)) {
        if (castle.controlledByPlayerId === pid && !castle.plundered) total += castle.intrinsicDefense;
      }
      return total;
    };
    const home = catalog.factions.get(me.homeFactionId)!.capitalCoord;
    const cost = (pid: PlayerId): number => {
      const capital = catalog.factions.get(view.players[pid]!.homeFactionId)!.capitalCoord;
      return strength(pid) + Math.abs(capital.col - home.col) + Math.abs(capital.row - home.row);
    };
    const [victim] = [...rivals].sort((a, b) => cost(a) - cost(b));
    // Still fights anyone who has already struck at it.
    return new Set(rivals.filter((pid) => pid === victim || me.attackedBy?.includes(pid)));
  }

  return new Set(rivals);
}
