import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { createInitialGameState } from '@/engine/rules/setup';
import { applyAction } from '@/engine/reduce';
import { getActivePlayerId } from '@/engine/rules/turns';
import { assertStateInvariants } from '@/engine/invariants';
import { pickCpuActionFromState } from '@/ai/cpu-driver';
import { MAX_ROUNDS } from '@/engine/types';

describe('Sequence of Play, Full Turn Loop & Multi-Game CPU Soak (Rules 1.7, 7)', () => {
  const catalog = loadReferenceCatalog();

  it('progresses A-F with real Event Roll, Card Draw, Diplomacy, Sieges, Movement, Combat and hands off cleanly', () => {
    const init = createInitialGameState(
      {
        seed: 'turn-handoff-real',
        players: [
          { id: 'p0', name: 'You', isCpu: false, homeFactionId: 'hothior' },
          { id: 'p1', name: 'CPU', isCpu: true, homeFactionId: 'neuth' },
        ],
      },
      catalog,
    );
    expect(init.ok).toBe(true);
    if (!init.ok) return;

    let state = init.value;
    const firstPlayer = getActivePlayerId(state)!;
    const secondPlayer = state.roundOrder[1]!;
    expect(firstPlayer).not.toBe(secondPlayer);

    // Out-of-turn action fails atomically without touching RNG
    const rngCallsBefore = state.rng.calls;
    expect(
      applyAction(state, { type: 'rollRandomEvent', playerId: secondPlayer }, catalog).ok,
    ).toBe(false);
    expect(state.rng.calls).toBe(rngCallsBefore);

    // Drive firstPlayer through a complete real turn (Steps A-F) via CPU helper
    while (getActivePlayerId(state) === firstPlayer) {
      const action = pickCpuActionFromState(state, firstPlayer, catalog);
      expect(action).not.toBeNull();
      const next = applyAction(state, action!, catalog);
      expect(next.ok).toBe(true);
      if (!next.ok) return;
      state = next.value;
      assertStateInvariants(state, catalog);
    }

    // Control handed off cleanly to secondPlayer in Round 1 Step A!
    expect(state.round).toBe(1);
    expect(state.stage).toBe('rollEvents');
    expect(getActivePlayerId(state)).toBe(secondPlayer);
  });

  it('completes 5 full 20-round 2-player CPU vs CPU campaigns with active diplomacy, movement, combat, and zero invariant failures', () => {
    const seeds = ['soak-a', 'soak-b', 'soak-c', 'soak-d', 'soak-e'];
    let totalMoves = 0;
    let totalDiplomacy = 0;

    for (const seed of seeds) {
      const init = createInitialGameState(
        {
          seed,
          players: [
            { id: 'p0', name: 'P0', isCpu: true },
            { id: 'p1', name: 'P1', isCpu: true },
          ],
        },
        catalog,
      );
      expect(init.ok).toBe(true);
      if (!init.ok) return;

      let state = init.value;
      let steps = 0;
      while (state.phase !== 'gameover') {
        steps += 1;
        expect(steps).toBeLessThan(2500);
        const actor = getActivePlayerId(state)!;
        const action = pickCpuActionFromState(state, actor, catalog);
        expect(action).not.toBeNull();
        if (action!.type === 'moveCounters') totalMoves += 1;
        if (action!.type === 'attemptDiplomacy') totalDiplomacy += 1;

        const next = applyAction(state, action!, catalog);
        if (!next.ok) {
          throw new Error(
            `Seed ${seed} step ${steps} failed action ${JSON.stringify(action)}: ${next.reason}`,
          );
        }
        state = next.value;
        assertStateInvariants(state, catalog);
      }

      expect(state.gameOver).not.toBeNull();
      expect(state.round).toBeLessThanOrEqual(MAX_ROUNDS);
    }

    // Verify CPUs actually moved units and attempted diplomacy (not passively skipping!)
    expect(totalMoves).toBeGreaterThan(20);
    expect(totalDiplomacy).toBeGreaterThan(20);
  }, 60000);

  it('completes a full 20-round 6-player campaign cleanly', () => {
    const init = createInitialGameState(
      {
        seed: 'soak-6p-full',
        players: [
          { id: 'p0', name: 'P0', isCpu: true },
          { id: 'p1', name: 'P1', isCpu: true },
          { id: 'p2', name: 'P2', isCpu: true },
          { id: 'p3', name: 'P3', isCpu: true },
          { id: 'p4', name: 'P4', isCpu: true },
          { id: 'p5', name: 'P5', isCpu: true },
        ],
      },
      catalog,
    );
    expect(init.ok).toBe(true);
    if (!init.ok) return;

    let state = init.value;
    let steps = 0;
    while (state.phase !== 'gameover') {
      steps += 1;
      expect(steps).toBeLessThan(6000);
      const actor = getActivePlayerId(state)!;
      const action = pickCpuActionFromState(state, actor, catalog);
      expect(action).not.toBeNull();
      const next = applyAction(state, action!, catalog);
      expect(next.ok).toBe(true);
      if (!next.ok) return;
      state = next.value;
    }

    assertStateInvariants(state, catalog);
    expect(state.gameOver).not.toBeNull();
  }, 30000);
});
