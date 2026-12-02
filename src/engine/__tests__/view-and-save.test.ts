import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { createInitialGameState } from '@/engine/rules/setup';
import { applyAction } from '@/engine/reduce';
import { getPlayerView } from '@/engine/view';
import { getActivePlayerId } from '@/engine/rules/turns';
import { pickCpuActionFromState } from '@/ai/cpu-driver';
import {
  createUndoHistory,
  deserializeSave,
  popUndo,
  recordUndoTransition,
  serializeSave,
} from '@/persistence/save-load';

describe('PlayerView hidden info, Persistence & Safe Undo', () => {
  const catalog = loadReferenceCatalog();

  it('masks opponent hands, unrevealed personalities, deck order, and RNG in PlayerView', () => {
    const res = createInitialGameState(
      {
        seed: 'hidden-info-test',
        players: [
          { id: 'p0', name: 'Human', isCpu: false, homeFactionId: 'hothior' },
          { id: 'p1', name: 'CPU', isCpu: true, homeFactionId: 'mivior' },
        ],
      },
      catalog,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const state = {
      ...res.value,
      players: {
        ...res.value.players,
        p0: { ...res.value.players.p0!, hand: ['bribes_1_1'] },
        p1: { ...res.value.players.p1!, hand: ['blackmail_3_1', 'threats_2_1'] },
      },
    };

    const humanView = getPlayerView(state, 'p0');
    expect(humanView.players.p0?.hand).toEqual(['bribes_1_1']);
    expect(humanView.players.p1?.hand).toBeNull();
    expect(humanView.players.p1?.handCount).toBe(2);
    expect(humanView.factions.muetar.personalityCardId).toBeNull();
    expect('rng' in humanView).toBe(false);
    expect('diplomacyDeck' in humanView).toBe(false);

    // CPU picks identical action even if concealed deck order and hidden personalities change
    const active = getActivePlayerId(state)!;
    const altState = {
      ...state,
      diplomacyDeck: [...state.diplomacyDeck].reverse(),
    };
    expect(pickCpuActionFromState(state, active, catalog)).toEqual(
      pickCpuActionFromState(altState, active, catalog),
    );
  });

  it('round-trips saves cleanly with identical RNG continuation and rejects legacy v2 saves', () => {
    const init = createInitialGameState(
      {
        seed: 'save-roundtrip',
        players: [
          { id: 'p0', name: 'Human', isCpu: false, homeFactionId: 'hothior' },
          { id: 'p1', name: 'CPU', isCpu: true, homeFactionId: 'pon' },
        ],
      },
      catalog,
    );
    expect(init.ok).toBe(true);
    if (!init.ok) return;

    const json = serializeSave(init.value);
    const restored = deserializeSave(json, catalog);
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.value).toEqual(init.value);

    const legacy = deserializeSave(JSON.stringify({ version: 2, state: {} }), catalog);
    expect(legacy.ok).toBe(false);
    if (!legacy.ok) {
      expect(legacy.reason).toContain('legacy prototype save');
    }

    expect(deserializeSave('{not json', catalog).ok).toBe(false);
  });

  it('allows undoing deterministic moves but clears undo history when RNG advances', () => {
    const init = createInitialGameState(
      {
        seed: 'undo-boundary',
        players: [
          { id: 'p0', name: 'P0', isCpu: false, homeFactionId: 'hothior' },
          { id: 'p1', name: 'P1', isCpu: false, homeFactionId: 'mivior' },
        ],
      },
      catalog,
    );
    expect(init.ok).toBe(true);
    if (!init.ok) return;

    const base = {
      ...init.value,
      stage: 'siegeResolution' as const,
      turnState: { ...init.value.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
    };
    const first = getActivePlayerId(base)!;

    // Deterministic stage advance (Step D -> Step E) is undoable
    let history = createUndoHistory();
    const step1 = applyAction(base, { type: 'advanceStage', playerId: first }, catalog);
    expect(step1.ok).toBe(true);
    if (!step1.ok) return;
    history = recordUndoTransition(history, base, step1.value);
    expect(history.past).toHaveLength(1);
    expect(popUndo(history)?.state).toEqual(base);

    // Rolling random events consumes RNG -> undo stack must clear!
    const rolled = applyAction(init.value, { type: 'rollRandomEvent', playerId: first }, catalog);
    expect(rolled.ok).toBe(true);
    if (!rolled.ok) return;
    const afterRng = recordUndoTransition(history, init.value, rolled.value);
    expect(afterRng.past).toHaveLength(0);
  });
});
