import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getActivePlayerId } from '@/engine/rules/turns';
import type { GameState, PlayerId, ReferenceCatalog } from '@/engine/types';
import { buildRecap } from './turn-recap';

const STORAGE_KEY = 'dr3:v3:recap-from';

function readStored(): number | null {
  const raw = localStorage.getItem(STORAGE_KEY);
  return raw === null ? null : Number(raw);
}

/** Collects what opponents did since the human's last turn ended. */
export function useTurnRecap(state: GameState, humanId: PlayerId, catalog: ReferenceCatalog) {
  const [fromId, setFromId] = useState<number | null>(readStored);
  const previous = useRef(state);

  const reset = useCallback((next: number | null) => {
    setFromId(next);
    if (next === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, String(next));
  }, []);

  useEffect(() => {
    const before = previous.current;
    previous.current = state;
    // Replaced games (new, load, import) don't continue the previous log.
    const last = before.log.length - 1;
    if (before === state || state.log[last] !== before.log[last]) return;
    // Whose turn it is, not who is being asked something: defenders answer mid-turn.
    const owner = (s: GameState) => s.roundOrder[s.turnOrderIndex];
    const endedTurn =
      owner(before) === humanId && (owner(state) !== humanId || state.round !== before.round);
    if (endedTurn) reset(before.nextLogId);
  }, [state, humanId, reset]);

  const isMyMoment =
    state.phase === 'gameover' ||
    (getActivePlayerId(state) === humanId &&
      state.stage === 'rollEvents' &&
      state.pendingDecisions.length === 0);

  const items = useMemo(
    () =>
      fromId === null || !isMyMoment ? [] : buildRecap(state.log, fromId, catalog, state.castles),
    [fromId, isMyMoment, state.log, state.castles, catalog],
  );

  return { items, reset, dismiss: () => reset(null) };
}
