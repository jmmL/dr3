import { describe, expect, it } from 'vitest';
import { roll2d6 } from '@/engine/domain/rng';
import { assertValidRuntimeGameState } from '@/game/runtime-state';
import { buildInitialGameState } from '@/engine/domain/setup';
import type { RuntimeGameState } from '@/types';
import {
  SAVE_SCHEMA_VERSION,
  deleteSave,
  exportSave,
  importSave,
  listSaveMetadata,
  loadGame,
  saveGame,
} from './save-load';

class MemoryStorage {
  private readonly data = new Map<string, string>();

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }
}

function toRuntimeState(): RuntimeGameState {
  const fullState = buildInitialGameState({ seed: 'save-seed' });
  const runtime = Object.fromEntries(
    Object.entries(fullState).filter(([key]) => key !== 'hexMap'),
  ) as RuntimeGameState;
  return runtime;
}

describe('save-load', () => {
  it('saves and loads game state for a slot', () => {
    const storage = new MemoryStorage();
    const state = toRuntimeState();

    saveGame('slot-a', state, storage);
    const loaded = loadGame('slot-a', storage);

    expect(loaded).toBeTruthy();
    expect(loaded?.state.seed).toBe(state.seed);
  });

  it('exports and imports a save payload', () => {
    const state = toRuntimeState();
    const saved = {
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAtIso: new Date().toISOString(),
      state,
    };

    const exported = exportSave(saved);
    const imported = importSave(exported);
    expect(imported.state.seed).toBe(state.seed);
  });

  it('deletes and lists save metadata', () => {
    const storage = new MemoryStorage();
    const state = toRuntimeState();

    saveGame('slot-a', state, storage);
    saveGame('slot-b', state, storage);
    deleteSave('slot-b', storage);

    const metadata = listSaveMetadata(['slot-a', 'slot-b'], storage);
    expect(metadata).toHaveLength(1);
    expect(metadata[0]?.slotId).toBe('slot-a');
  });

  it('rejects malformed runtime state on import', () => {
    const invalidPayload = JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAtIso: new Date().toISOString(),
      state: {
        stage: 'movement',
        log: [],
      },
    });

    expect(() => importSave(invalidPayload)).toThrow(/state\.units/i);
  });
});

describe('versioned RNG persistence', () => {
  const validRng = {
    algorithm: 'alea-v1',
    c: 1,
    s0: 0.5287288371473551,
    s1: 0.9591505788266659,
    s2: 0.849952784134075,
  };

  it('saves Alea as schema v3 and continues the same dice stream after import', () => {
    const storage = new MemoryStorage();
    const state = toRuntimeState();
    state.rngState = roll2d6(state.rngState).nextState;
    const saved = saveGame('continuation', state, storage);
    expect(saved.schemaVersion).toBe(3);
    const imported = importSave(exportSave(saved));
    expect(imported.state.rngState).toEqual(state.rngState);
    expect(roll2d6(imported.state.rngState)).toEqual(roll2d6(state.rngState));
  });

  it('rejects prototype v2 imports and stored saves without changing them', () => {
    const raw = JSON.stringify({
      schemaVersion: 2,
      savedAtIso: '2026-09-06T12:00:00.000Z',
      state: { ...toRuntimeState(), rngState: [3611474090] },
    });
    const storage = new MemoryStorage();
    storage.setItem('dr3:save:legacy', raw);
    expect(() => importSave(raw)).toThrow(/prototype.*2.*incompatible/i);
    expect(() => loadGame('legacy', storage)).toThrow(
      /prototype.*2.*incompatible/i,
    );
    expect(storage.getItem('dr3:save:legacy')).toBe(raw);
  });

  it('rejects unknown future schemas explicitly', () => {
    const payload = JSON.stringify({
      schemaVersion: 999,
      savedAtIso: '2026-09-06T12:00:00.000Z',
      state: toRuntimeState(),
    });
    expect(() => importSave(payload)).toThrow(
      /unsupported save schema version 999/i,
    );
  });

  it.each([
    ['legacy numeric array', [1]],
    ['empty array', []],
    ['null', null],
    ['wrong algorithm', { ...validRng, algorithm: 'alea-v2' }],
    ['extra key', { ...validRng, extra: 0 }],
    ['missing key', { algorithm: 'alea-v1', c: 1, s0: 0.5, s1: 0.5 }],
    ['fractional carry', { ...validRng, c: 0.5 }],
    ['negative carry', { ...validRng, c: -1 }],
    ['too large carry', { ...validRng, c: 2091639 }],
    ['NaN carry', { ...validRng, c: NaN }],
    ['infinite carry', { ...validRng, c: Infinity }],
    ...['s0', 's1', 's2'].flatMap(
      (field): Array<[string, unknown]> => [
        [`${field} negative`, { ...validRng, [field]: -0.1 }],
        [`${field} upper limit`, { ...validRng, [field]: 1 }],
        [`${field} NaN`, { ...validRng, [field]: NaN }],
        [`${field} infinite`, { ...validRng, [field]: Infinity }],
        [`${field} string`, { ...validRng, [field]: '0.5' }],
      ],
    ),
  ])('rejects invalid RNG state: %s', (_label, rngState) => {
    const state = { ...toRuntimeState(), rngState };
    expect(() => assertValidRuntimeGameState(state)).toThrow(/rngState/);
    expect(() =>
      importSave(
        JSON.stringify({
          schemaVersion: SAVE_SCHEMA_VERSION,
          savedAtIso: '2026-09-06T12:00:00.000Z',
          state,
        }),
      ),
    ).toThrow(/rngState/);
  });

  it.each([0, 2091638])('accepts valid carry boundary %s', (c) => {
    expect(() =>
      assertValidRuntimeGameState({
        ...toRuntimeState(),
        rngState: { ...validRng, c, s0: 0, s1: 1 - 2 ** -32 },
      }),
    ).not.toThrow();
  });
});
