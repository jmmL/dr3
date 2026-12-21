import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { createInitialGameState } from '@/engine/rules/setup';
import { applyAction } from '@/engine/reduce';
import { getHex, getNeighborCoords, hexDistance } from '@/engine/map/hex-grid';
import { pickCpuActionFromState } from '@/ai/cpu-driver';
import { listSiegeHoldIds } from '@/ai/cpu-siege';
import type { Counter, GameAction, GameState, HexCoord } from '@/engine/types';

const catalog = loadReferenceCatalog();

/** Two CPU armies stacked next to an inland enemy castle, with every other unit off the board. */
function stackBesideCastle(): { state: GameState; armies: Counter[]; castleId: string } {
  const res = createInitialGameState(
    {
      seed: 'siege-split',
      players: [
        { id: 'p0', name: 'Human', isCpu: false, homeFactionId: 'hothior' },
        { id: 'p1', name: 'CPU', isCpu: true, homeFactionId: 'muetar' },
      ],
    },
    catalog,
  );
  if (!res.ok) throw new Error(res.reason);
  const base: GameState = {
    ...res.value,
    stage: 'movement',
    roundOrder: ['p1', 'p0'],
    turnOrderIndex: 0,
    turnState: { ...res.value.turnState, eventRolled: true, cardDrawn: true, diplomacyDone: true },
  };
  const armies = Object.values(base.counters)
    .filter((c) => c.ownerPlayerId === 'p1' && c.type === 'army')
    .slice(0, 2);

  // Try each inland enemy castle until one can be encircled by the two armies this turn.
  for (const castle of Object.values(base.castles)) {
    if (castle.controlledByPlayerId !== 'p0' || castle.isPort || castle.intrinsicDefense > 2) continue;
    for (const start of getNeighborCoords(catalog.map, castle.col, castle.row)) {
      if (getHex(catalog.map, start.col, start.row)?.cityId) continue;
      const counters: Record<string, Counter> = {};
      for (const c of Object.values(base.counters)) {
        counters[c.id] = { ...c, location: { kind: 'reserve' } };
      }
      for (const army of armies) {
        counters[army.id] = {
          ...army,
          location: { kind: 'hex', col: start.col, row: start.row, insideCastle: false },
          movementRemaining: army.movementAllowance,
        };
      }
      const state = { ...base, counters };
      const action = pickCpuActionFromState(state, 'p1', catalog);
      if (action?.type === 'moveCounters' && action.counterIds.length === 1) {
        return { state, armies, castleId: castle.id };
      }
    }
  }
  throw new Error('No castle on the map can be encircled by two adjacent armies.');
}

function step(state: GameState): { state: GameState; action: GameAction } {
  const action = pickCpuActionFromState(state, 'p1', catalog)!;
  const res = applyAction(state, action, catalog);
  if (!res.ok) throw new Error(res.reason);
  return { state: res.value, action };
}

describe('CPU encirclement', () => {
  it('splits a stack around an enemy castle, declares the siege and keeps the ring', () => {
    const setup = stackBesideCastle();
    let { state } = setup;
    const destinations: HexCoord[] = [];
    for (let i = 0; i < 3 && !state.activeSieges[setup.castleId]; i += 1) {
      const next = step(state);
      if (next.action.type === 'moveCounters') destinations.push(next.action.to);
      state = next.state;
    }
    expect(state.activeSieges[setup.castleId]?.besiegerPlayerId).toBe('p1');

    const castle = state.castles[setup.castleId]!;
    const ends = setup.armies.map((a) => state.counters[a.id]!.location as HexCoord);
    expect(hexDistance(ends[0]!, ends[1]!)).toBe(2);
    ends.forEach((end) => expect(hexDistance(end, castle)).toBe(1));
    expect(destinations.length).toBeGreaterThan(0);

    const held = listSiegeHoldIds(state, catalog, 'p1');
    expect([...held].sort()).toEqual(setup.armies.map((a) => a.id).sort());
    expect(step(state).action.type).toBe('advanceStage');
  });
});
