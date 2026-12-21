import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { createInitialGameState } from '@/engine/rules/setup';
import { AUTOSAVE_STORAGE_KEY, readAutosave, writeAutosave } from './save-load';

function stubStorage() {
  const items = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
  });
  return items;
}

describe('autosave', () => {
  const catalog = loadReferenceCatalog();
  afterEach(() => vi.unstubAllGlobals());

  it('returns null when nothing has been saved', () => {
    stubStorage();
    expect(readAutosave(catalog)).toBeNull();
  });

  it('round-trips the current game', () => {
    stubStorage();
    const game = createInitialGameState(
      {
        seed: 'autosave',
        players: [
          { id: 'p0', name: 'You', isCpu: false, homeFactionId: 'hothior' },
          { id: 'p1', name: 'CPU', isCpu: true, homeFactionId: 'mivior' },
        ],
      },
      catalog,
    );
    if (!game.ok) throw new Error(game.reason);
    expect(writeAutosave(game.value).ok).toBe(true);
    expect(readAutosave(catalog)).toEqual({ ok: true, value: game.value });
  });

  it('keeps a copy of an unreadable autosave', () => {
    const items = stubStorage();
    items.set(AUTOSAVE_STORAGE_KEY, '{broken');
    expect(readAutosave(catalog)?.ok).toBe(false);
    expect(items.get(`${AUTOSAVE_STORAGE_KEY}:rejected`)).toBe('{broken');
  });
});
