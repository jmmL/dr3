import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { createInitialGameState } from '@/engine/rules/setup';
import { applyAction } from '@/engine/reduce';
import { getActivePlayerId } from '@/engine/rules/turns';
import { assertStateInvariants } from '@/engine/invariants';
import { pickCpuActionFromState } from '@/ai/cpu-driver';
import { MAX_ROUNDS, TURN_STAGES } from '@/engine/types';

describe('Sequence of Play & 20-Round Scheduler (Rules 1.7, 7)', () => {
  const catalog = loadReferenceCatalog();

  it('progresses A-F within one player turn, rejects out-of-turn moves atomically, and hands off cleanly', () => {
    const init = createInitialGameState(
      {
        seed: 'turn-handoff',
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

    // Out-of-turn action fails atomically
    const rngCallsBefore = state.rng.calls;
    const wrongTurn = applyAction(
      state,
      { type: 'advanceStage', playerId: secondPlayer },
      catalog,
    );
    expect(wrongTurn.ok).toBe(false);
    expect(state.rng.calls).toBe(rngCallsBefore);

    // Early endPlayerTurn fails before combat stage
    const earlyEnd = applyAction(
      state,
      { type: 'endPlayerTurn', playerId: firstPlayer },
      catalog,
    );
    expect(earlyEnd.ok).toBe(false);

    // Step through A -> B -> C -> D -> E -> F without advancing round or switching player
    for (let i = 0; i < TURN_STAGES.length - 1; i += 1) {
      expect(state.stage).toBe(TURN_STAGES[i]);
      expect(state.round).toBe(1);
      expect(getActivePlayerId(state)).toBe(firstPlayer);
      const next = applyAction(state, { type: 'advanceStage', playerId: firstPlayer }, catalog);
      expect(next.ok).toBe(true);
      if (!next.ok) return;
      state = next.value;
      assertStateInvariants(state, catalog);
    }

    expect(state.stage).toBe('combat');
    const handoff = applyAction(state, { type: 'endPlayerTurn', playerId: firstPlayer }, catalog);
    expect(handoff.ok).toBe(true);
    if (!handoff.ok) return;
    state = handoff.value;
    assertStateInvariants(state, catalog);

    // Control now belongs to the second player in Round 1 at Step A
    expect(state.round).toBe(1);
    expect(state.stage).toBe('rollEvents');
    expect(getActivePlayerId(state)).toBe(secondPlayer);
  });

  it('completes a full 20-round 2-player campaign cleanly with invariants holding on every step', () => {
    const init = createInitialGameState(
      {
        seed: 'soak-2p-zorn',
        players: [
          { id: 'p0', name: 'P0', isCpu: true, homeFactionId: 'zorn' },
          { id: 'p1', name: 'P1', isCpu: true, homeFactionId: 'trolls' },
        ],
      },
      catalog,
    );
    expect(init.ok).toBe(true);
    if (!init.ok) return;

    let state = init.value;
    const turnsPerPlayer = new Map<string, number>();
    const seenOrders = new Set<string>();
    let steps = 0;

    while (state.phase !== 'gameover') {
      steps += 1;
      expect(steps).toBeLessThan(500);
      const actor = getActivePlayerId(state)!;
      if (state.phase === 'playing' && state.stage === 'rollEvents') {
        turnsPerPlayer.set(actor, (turnsPerPlayer.get(actor) ?? 0) + 1);
        seenOrders.add(state.roundOrder.join(','));
      }
      const action = pickCpuActionFromState(state, actor, catalog);
      expect(action).not.toBeNull();
      const next = applyAction(state, action!, catalog);
      expect(next.ok).toBe(true);
      if (!next.ok) return;
      state = next.value;
      assertStateInvariants(state, catalog);
    }

    expect(state.round).toBe(MAX_ROUNDS);
    expect(turnsPerPlayer.get('p0')).toBe(MAX_ROUNDS);
    expect(turnsPerPlayer.get('p1')).toBe(MAX_ROUNDS);
    expect(seenOrders.size).toBe(2); // Both turn orders observed across 20 rounds
    expect(state.gameOver?.reason).toBe('round_limit_reached');
    expect(state.gameOver?.winnerIds).toEqual(['p0', 'p1']); // Explicit tie when equal VP
  });

  it('completes a full 20-round 6-player campaign cleanly with every player acting once per round', () => {
    const init = createInitialGameState(
      {
        seed: 'soak-6p',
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
    const turnsPerPlayer = new Map<string, number>();
    let steps = 0;

    while (state.phase !== 'gameover') {
      steps += 1;
      expect(steps).toBeLessThan(2000);
      const actor = getActivePlayerId(state)!;
      if (state.phase === 'playing' && state.stage === 'rollEvents') {
        turnsPerPlayer.set(actor, (turnsPerPlayer.get(actor) ?? 0) + 1);
      }
      const action = pickCpuActionFromState(state, actor, catalog);
      expect(action).not.toBeNull();
      const next = applyAction(state, action!, catalog);
      expect(next.ok).toBe(true);
      if (!next.ok) return;
      state = next.value;
    }

    assertStateInvariants(state, catalog);
    expect(state.round).toBe(MAX_ROUNDS);
    for (let i = 0; i < 6; i += 1) {
      expect(turnsPerPlayer.get(`p${i}`)).toBe(MAX_ROUNDS);
    }
  });
});
