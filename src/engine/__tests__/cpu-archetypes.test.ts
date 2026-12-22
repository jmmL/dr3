import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { buildDevScenario } from '@/engine/scenarios/dev-scenarios';
import { createInitialGameState } from '@/engine/rules/setup';
import { applyAction } from '@/engine/reduce';
import { getPlayerView } from '@/engine/view';
import { listHostilePlayerIds } from '@/ai/cpu-archetypes';
import { chooseCombatDeclaration, pickCpuActionFromState } from '@/ai/cpu-driver';
import { chooseReinforcement } from '@/ai/cpu-strategist';
import { buildPlayerConfigs } from '@/ui/new-game';
import type { CpuArchetype, GameState } from '@/engine/types';

const catalog = loadReferenceCatalog();

/** The mountain pass scenario, with the human's stack about to attack the CPU's. */
function ambush(archetype: CpuArchetype): GameState {
  const base = buildDevScenario('mountain_pass_ambush', catalog).state;
  return {
    ...base,
    players: { ...base.players, p1: { ...base.players['p1']!, archetype } },
  };
}

describe('new game opponents', () => {
  it('seats up to five CPUs, each with a personality', () => {
    const players = buildPlayerConfigs({ seed: 's', opponents: [{}, {}, {}, {}, {}] });
    expect(players).toHaveLength(6);
    const cpus = players.slice(1);
    expect(new Set(cpus.map((p) => p.archetype)).size).toBe(4);
    expect(new Set(cpus.map((p) => p.name)).size).toBe(5);
    const game = createInitialGameState({ seed: 's', players }, catalog);
    expect(game.ok && game.value.players['p5']!.archetype).toBe(cpus[4]!.archetype);
  });

  it('keeps chosen personalities and does not draw a repeat of them', () => {
    const players = buildPlayerConfigs({
      seed: 's',
      opponents: [{ archetype: 'timid' }, {}, {}, {}],
    });
    expect(players[1]!.archetype).toBe('timid');
    expect(players.slice(2).map((p) => p.archetype)).not.toContain('timid');
  });
});

describe('friendly CPU', () => {
  it('is at peace until it is attacked', () => {
    const state = ambush('friendly');
    const hostile = (s: GameState) => listHostilePlayerIds(getPlayerView(s, 'p1'), catalog, 'p1');
    expect(hostile(state).has('p0')).toBe(false);

    const attacked = applyAction(
      state,
      {
        type: 'declareAttack',
        playerId: 'p0',
        attackerCounterIds: ['port_lork_unit#1', 'port_lork_unit#2', 'tadafat_unit#1', 'tadafat_unit#2'],
        targetHex: { col: 7, row: 14 },
      },
      catalog,
    );
    if (!attacked.ok) throw new Error(attacked.reason);
    expect(attacked.value.players['p1']!.attackedBy).toEqual(['p0']);
    expect(hostile(attacked.value).has('p0')).toBe(true);
  });

  it('does not start a fight it would otherwise take', () => {
    const declare = (archetype: CpuArchetype) => {
      const base = ambush(archetype);
      const counters = { ...base.counters };
      // Six attackers against one defender.
      for (const id of ['hothior_monarch#1', 'port_lork_unit#1', 'port_lork_unit#2', 'tadafat_unit#1', 'tadafat_unit#2']) {
        counters[id] = { ...counters[id]!, location: { kind: 'reserve' } };
      }
      for (let i = 0; i < 4; i += 1) {
        const id = Object.keys(counters).filter((k) => k.startsWith('mivior') || k.startsWith('colist'))[i]!;
        counters[id] = { ...counters[id]!, location: { kind: 'hex', col: 7, row: 14, insideCastle: false } };
      }
      counters['port_lork_unit#1'] = {
        ...base.counters['port_lork_unit#1']!,
        location: { kind: 'hex', col: 7, row: 15, insideCastle: false },
      };
      const state: GameState = { ...base, roundOrder: ['p1', 'p0'], counters };
      return chooseCombatDeclaration(getPlayerView(state, 'p1'), catalog);
    };
    expect(declare('aggressive')).not.toBeNull();
    expect(declare('friendly')).toBeNull();
  });
});

describe('mandatory attacks', () => {
  it('has a leftover attacker join the attack already declared on its only target', () => {
    const state = ambush('aggressive');
    const first = applyAction(
      state,
      {
        type: 'declareAttack',
        playerId: 'p0',
        attackerCounterIds: ['port_lork_unit#1'],
        targetHex: { col: 7, row: 14 },
      },
      catalog,
    );
    if (!first.ok) throw new Error(first.reason);

    const next = chooseCombatDeclaration(getPlayerView(first.value, 'p0'), catalog);
    expect(next).toMatchObject({ type: 'declareAttack', targetHex: { col: 7, row: 14 } });
    const joined = applyAction(first.value, next!, catalog);
    expect(joined.ok).toBe(true);
  });
});

describe('strategist', () => {
  it('keeps its monarch out of the marching armies', () => {
    const players = buildPlayerConfigs({ seed: 'guard', opponents: [{ archetype: 'strategist' }] });
    const game = createInitialGameState({ seed: 'guard', players }, catalog);
    if (!game.ok) throw new Error(game.reason);
    let state: GameState = {
      ...game.value,
      phase: 'playing',
      pendingDecisions: [],
      roundOrder: ['p1', 'p0'],
      stage: 'movement',
    };
    const monarch = Object.values(state.counters).find(
      (c) => c.type === 'monarch' && c.factionId === state.players['p1']!.homeFactionId,
    )!;
    for (let i = 0; i < 40 && state.stage === 'movement'; i += 1) {
      const action = pickCpuActionFromState(state, 'p1', catalog)!;
      if (action.type === 'moveCounters') expect(action.counterIds).not.toContain(monarch.id);
      const result = applyAction(state, action, catalog);
      if (!result.ok) throw new Error(result.reason);
      state = result.value;
    }
    expect(state.stage).not.toBe('movement');
  });
});

describe('strategist reinforcements', () => {
  it('raises a mercenary at the site nearest the fighting', () => {
    const muster = (col: number, row: number) => ({
      type: 'resolveEventReplacement' as const,
      playerId: 'p1',
      choice: { kind: 'mercenary' as const, counterId: 'merc_army#1', col, row },
    });
    const [far, near] = [muster(2, 2), muster(20, 12)];
    expect(chooseReinforcement([far, near], [{ col: 21, row: 12 }])).toBe(near);
  });
});
