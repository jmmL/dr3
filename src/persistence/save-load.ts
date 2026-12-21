import type { DomainResult, GameState, ReferenceCatalog } from '@/engine/types';
import { STATE_SCHEMA_VERSION, fail, ok } from '@/engine/types';
import { validateStateInvariants } from '@/engine/invariants';

export const SAVE_ENVELOPE_VERSION = 3 as const;
export const DEFAULT_STORAGE_KEY = 'dr3:v3:save:slot-a';
export const AUTOSAVE_STORAGE_KEY = 'dr3:v3:autosave';

export interface SaveEnvelope {
  readonly envelopeVersion: typeof SAVE_ENVELOPE_VERSION;
  readonly savedAt: string;
  readonly state: GameState;
}

export function serializeSave(state: GameState, now = new Date(), indent = 2): string {
  const envelope: SaveEnvelope = {
    envelopeVersion: SAVE_ENVELOPE_VERSION,
    savedAt: now.toISOString(),
    state,
  };
  return JSON.stringify(envelope, null, indent);
}

export function deserializeSave(
  rawJson: string,
  catalog: ReferenceCatalog,
): DomainResult<GameState> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return fail('Save file is not valid JSON.');
  }

  if (!parsed || typeof parsed !== 'object') {
    return fail('Save payload must be a JSON object.');
  }

  const record = parsed as Record<string, unknown>;

  // Explicit compatibility check for prototype v1/v2 saves
  if (
    typeof record.version === 'number' &&
    record.version < SAVE_ENVELOPE_VERSION &&
    record.envelopeVersion === undefined
  ) {
    return fail(
      `Unsupported legacy prototype save (v${record.version}). Please start a new game in DR3 v3.`,
    );
  }

  if (record.envelopeVersion !== SAVE_ENVELOPE_VERSION) {
    return fail(
      `Unsupported save envelope version: ${String(record.envelopeVersion)} (expected ${SAVE_ENVELOPE_VERSION}).`,
    );
  }

  if (!record.state || typeof record.state !== 'object') {
    return fail('Save envelope is missing game state.');
  }

  const candidate = record.state as GameState;
  if (candidate.schemaVersion !== STATE_SCHEMA_VERSION) {
    return fail(
      `Incompatible game state schema version: ${String(candidate.schemaVersion)} (expected ${STATE_SCHEMA_VERSION}).`,
    );
  }

  // Validate structural presence of core fields before invariant check
  if (
    !candidate.rng ||
    typeof candidate.rng.s0 !== 'number' ||
    !Array.isArray(candidate.playerIds) ||
    !Array.isArray(candidate.roundOrder) ||
    !Array.isArray(candidate.diplomacyDeck) ||
    !Array.isArray(candidate.diplomacyDiscard) ||
    !Array.isArray(candidate.unusedPersonalityCardIds) ||
    !Array.isArray(candidate.pendingDecisions) ||
    !candidate.players ||
    !candidate.factions ||
    !candidate.counters ||
    !candidate.castles ||
    !candidate.turnState ||
    !candidate.activeSieges
  ) {
    return fail('Save state is malformed or missing required fields.');
  }

  const invariantErrors = validateStateInvariants(candidate, catalog);
  if (invariantErrors.length > 0) {
    return fail(`Save state failed validation: ${invariantErrors[0]}`);
  }

  return ok(candidate);
}

export function saveToLocalStorage(
  state: GameState,
  storageKey = DEFAULT_STORAGE_KEY,
): DomainResult<void> {
  try {
    localStorage.setItem(storageKey, serializeSave(state));
    return ok(undefined);
  } catch (err) {
    return fail(`Failed to write save to localStorage: ${String(err)}`);
  }
}

export function loadFromLocalStorage(
  catalog: ReferenceCatalog,
  storageKey = DEFAULT_STORAGE_KEY,
): DomainResult<GameState> {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) {
      return fail('No saved game found in this slot.');
    }
    return deserializeSave(raw, catalog);
  } catch (err) {
    return fail(`Failed to read save from localStorage: ${String(err)}`);
  }
}

/** Compact write on every state change, separate from the manual save slot. */
export function writeAutosave(state: GameState): DomainResult<void> {
  try {
    localStorage.setItem(AUTOSAVE_STORAGE_KEY, serializeSave(state, new Date(), 0));
    return ok(undefined);
  } catch (err) {
    return fail(`Autosave failed: ${String(err)}`);
  }
}

/**
 * Returns null when there is nothing to resume. An unreadable autosave is copied
 * aside before the next write replaces it.
 */
export function readAutosave(catalog: ReferenceCatalog): DomainResult<GameState> | null {
  try {
    const raw = localStorage.getItem(AUTOSAVE_STORAGE_KEY);
    if (!raw) return null;
    const result = deserializeSave(raw, catalog);
    if (!result.ok) localStorage.setItem(`${AUTOSAVE_STORAGE_KEY}:rejected`, raw);
    return result;
  } catch {
    return null;
  }
}

/**
 * Safe undo stack: allows undoing reversible player actions, but clears history
 * whenever RNG is consumed or hidden information (e.g., personality card) is revealed,
 * preventing undo from being used to re-roll dice or peek at concealed cards.
 */
export interface UndoHistory {
  readonly past: readonly GameState[];
}

export function createUndoHistory(): UndoHistory {
  return { past: [] };
}

function countRevealedPersonalities(state: GameState): number {
  let count = 0;
  for (const f of Object.values(state.factions)) {
    if (f.personalityRevealed) count += 1;
  }
  return count;
}

export function recordUndoTransition(
  history: UndoHistory,
  previous: GameState,
  next: GameState,
  maxDepth = 50,
): UndoHistory {
  const rngAdvanced = next.rng.calls !== previous.rng.calls;
  const infoRevealed = countRevealedPersonalities(next) > countRevealedPersonalities(previous);
  const deckChanged = next.diplomacyDeck.length !== previous.diplomacyDeck.length;

  if (rngAdvanced || infoRevealed || deckChanged) {
    return { past: [] };
  }

  const nextPast = [...history.past, previous];
  if (nextPast.length > maxDepth) {
    return { past: nextPast.slice(nextPast.length - maxDepth) };
  }
  return { past: nextPast };
}

export function popUndo(
  history: UndoHistory,
): { readonly state: GameState; readonly history: UndoHistory } | null {
  if (history.past.length === 0) {
    return null;
  }
  const state = history.past[history.past.length - 1]!;
  return {
    state,
    history: { past: history.past.slice(0, -1) },
  };
}

/**
 * Generates a self-contained deterministic Vitest regression fixture from any live GameState.
 */
export function buildRegressionTestFixture(
  state: GameState,
  label = `round-${state.round}-${state.stage}`,
): string {
  const saveJson = serializeSave(state, new Date(0));
  const safeName = label.replace(/[^a-zA-Z0-9 _.-]/g, '-');
  return [
    `import { describe, expect, it } from 'vitest';`,
    `import { loadReferenceCatalog } from '@/data/load-refs';`,
    `import { deserializeSave } from '@/persistence/save-load';`,
    `import { assertStateInvariants } from '@/engine/invariants';`,
    ``,
    `const FIXTURE_JSON = ${JSON.stringify(saveJson)};`,
    ``,
    `describe('Regression fixture: ${safeName}', () => {`,
    `  it('deserializes cleanly and passes all engine invariants', () => {`,
    `    const catalog = loadReferenceCatalog();`,
    `    const restored = deserializeSave(FIXTURE_JSON, catalog);`,
    `    expect(restored.ok).toBe(true);`,
    `    if (!restored.ok) return;`,
    `    assertStateInvariants(restored.value, catalog);`,
    `    expect(restored.value.round).toBe(${state.round});`,
    `    expect(restored.value.stage).toBe(${JSON.stringify(state.stage)});`,
    `  });`,
    `});`,
    ``,
  ].join('\n');
}
