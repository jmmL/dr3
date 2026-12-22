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
  /** Fights only players who have attacked it or marched into its kingdom. */
  readonly peaceful: boolean;
  /** The home monarch stays behind walls instead of marching. */
  readonly guardMonarch: boolean;
  /** Weighs each embassy by its chance of success, and will assassinate. */
  readonly shrewdDiplomacy: boolean;
  /** Raises mercenaries where the fighting is. */
  readonly forwardMuster: boolean;
  /** Movement score for closing on a force besieging one of its castles. */
  readonly relieve: number;
  /** Extra pull towards the single most promising enemy castle. */
  readonly objective: number;
}

const BALANCED: CpuProfile = {
  minAttackMod: 0,
  retreatRatio: 1.01,
  neutralPenalty: 22,
  dangerPenalty: 0,
  garrison: 'none',
  minMarchSize: 1,
  sortieRatio: 1,
  peaceful: false,
  guardMonarch: false,
  shrewdDiplomacy: false,
  forwardMuster: false,
  relieve: 0,
  objective: 0,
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
  strategist: {
    ...BALANCED,
    retreatRatio: 2,
    dangerPenalty: 8,
    garrison: 'threatened',
    guardMonarch: true,
    shrewdDiplomacy: true,
    forwardMuster: true,
    relieve: 15,
    objective: 6,
  },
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

  return new Set(rivals);
}
