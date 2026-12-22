import { createRng, shuffle } from '@/engine/rng';
import type { CpuArchetype, FactionId, PlayerConfig } from '@/engine/types';

export const HUMAN_PLAYER_ID = 'p0';
export const MAX_OPPONENTS = 5;

export const ARCHETYPES: ReadonlyArray<{ id: CpuArchetype; label: string; blurb: string }> = [
  { id: 'aggressive', label: 'Aggressive', blurb: 'Takes risky fights and rarely backs off.' },
  { id: 'timid', label: 'Timid', blurb: 'Guards home, fights only with the odds in its favour.' },
  { id: 'strategist', label: 'Strategist', blurb: 'The hardest to beat: guards its monarch, goes for weak castles and rescues its own.' },
  { id: 'friendly', label: 'Friendly', blurb: 'Leaves you alone until you attack or enter its kingdom.' },
];

export interface OpponentChoice {
  /** Undefined draws a random home kingdom. */
  readonly faction?: FactionId;
  /** Undefined draws a random personality. */
  readonly archetype?: CpuArchetype;
}

export interface NewGameOptions {
  readonly humanFaction?: FactionId;
  readonly opponents: readonly OpponentChoice[];
  readonly seed: string;
  readonly allowPlayerReentry?: boolean;
}

/** Seats the human and the CPU opponents, drawing any random personalities from the seed. */
export function buildPlayerConfigs(options: NewGameOptions): PlayerConfig[] {
  // Random draws avoid repeating a personality that is already at the table.
  const chosen = new Set(options.opponents.map((o) => o.archetype));
  const all = ARCHETYPES.map((a) => a.id);
  const drawn = shuffle(createRng(`${options.seed}:archetypes`), all).value;
  const pool = [...drawn.filter((a) => !chosen.has(a)), ...drawn.filter((a) => chosen.has(a))];
  let next = 0;

  const seen = new Map<CpuArchetype, number>();
  const cpus = options.opponents.map((opponent, index): PlayerConfig => {
    const archetype = opponent.archetype ?? pool[next++ % pool.length]!;
    const count = (seen.get(archetype) ?? 0) + 1;
    seen.set(archetype, count);
    const label = ARCHETYPES.find((a) => a.id === archetype)!.label;
    return {
      id: `p${index + 1}`,
      name: count > 1 ? `${label} CPU ${count}` : `${label} CPU`,
      isCpu: true,
      archetype,
      ...(opponent.faction ? { homeFactionId: opponent.faction } : {}),
    };
  });

  return [
    {
      id: HUMAN_PLAYER_ID,
      name: 'You',
      isCpu: false,
      ...(options.humanFaction ? { homeFactionId: options.humanFaction } : {}),
    },
    ...cpus,
  ];
}
