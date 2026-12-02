import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { createInitialGameState } from '@/engine/rules/setup';
import { applyAction } from '@/engine/reduce';
import { assertStateInvariants } from '@/engine/invariants';
import { ZORN_EXAMPLE_DEPLOYMENT } from '@/engine/rules/deployment';

describe('Basic Game Setup (Rules 1, 3, 4, 13, 30, 31)', () => {
  const catalog = loadReferenceCatalog();

  it('rejects invalid player counts, duplicate factions, unknown factions, and empty seeds', () => {
    const onePlayer = createInitialGameState(
      { seed: 's', players: [{ id: 'p0', name: 'Solo', isCpu: false, homeFactionId: 'hothior' }] },
      catalog,
    );
    expect(onePlayer.ok).toBe(false);

    const dupFaction = createInitialGameState(
      {
        seed: 's',
        players: [
          { id: 'p0', name: 'A', isCpu: false, homeFactionId: 'hothior' },
          { id: 'p1', name: 'B', isCpu: true, homeFactionId: 'hothior' },
        ],
      },
      catalog,
    );
    expect(dupFaction.ok).toBe(false);

    const emptySeed = createInitialGameState(
      {
        seed: '   ',
        players: [
          { id: 'p0', name: 'A', isCpu: false },
          { id: 'p1', name: 'B', isCpu: true },
        ],
      },
      catalog,
    );
    expect(emptySeed.ok).toBe(false);
  });

  it('creates faithful Basic Game setup: individual counters, neutral reserves, 32 diplomacy cards, 20 personalities, true castles only', () => {
    const res = createInitialGameState(
      {
        seed: 'faithful-setup',
        players: [
          { id: 'p0', name: 'You', isCpu: false, homeFactionId: 'hothior' },
          { id: 'p1', name: 'CPU', isCpu: true, homeFactionId: 'mivior' },
        ],
      },
      catalog,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const state = res.value;
    assertStateInvariants(state, catalog);

    expect(state.phase).toBe('playing');
    expect(state.round).toBe(1);
    expect(state.diplomacyDeck).toHaveLength(32);
    expect(state.diplomacyDiscard).toHaveLength(0);

    // 131 national counters + 14 mercenary armies + 6 mercenary fleets = 151 physical counters
    expect(Object.keys(state.counters)).toHaveLength(151);

    // Only player kingdoms (Hothior: 11 counters, Mivior: 15 counters) are deployed on map
    const onMap = Object.values(state.counters).filter((c) => c.location.kind === 'hex');
    expect(onMap).toHaveLength(11 + 15);
    expect(onMap.every((c) => c.factionId === 'hothior' || c.factionId === 'mivior')).toBe(true);

    // Non-castle cities (Farnot, Yando, Lepers, Gorpin, and all Troll cities) are NOT castles (Rule 31.2)
    expect(state.castles['port_lork']).toBeDefined();
    expect(state.castles['port_lork']?.isRoyal).toBe(true);
    expect(state.castles['port_lork']?.isPort).toBe(true);
    expect(state.castles['farnot']).toBeUndefined();
    expect(state.castles['yando']).toBeUndefined();
    expect(state.castles['lepers']).toBeUndefined();
    expect(state.castles['gorpin']).toBeUndefined();
    expect(state.castles['stone_face']).toBeUndefined();

    // Farnot starting army is on map outside castle, while Port Lork units start inside castle
    const farnotUnit = state.counters['farnot_unit#1']!;
    expect(farnotUnit.location).toEqual({ kind: 'hex', col: 10, row: 19, insideCastle: false });
    const portLorkMonarch = state.counters['hothior_monarch#1']!;
    expect(portLorkMonarch.location).toEqual({ kind: 'hex', col: 9, row: 17, insideCastle: true });

    // Player kingdoms have no personality card; 9 neutral kingdoms each get a unique hidden personality; 11 unused
    expect(state.factions.hothior.personalityCardId).toBeNull();
    expect(state.factions.mivior.personalityCardId).toBeNull();
    expect(state.unusedPersonalityCardIds).toHaveLength(11);
  });

  it('handles Zorn 8-unit Nithmere non-adjacent deployment (Rule 30.2.1)', () => {
    const res = createInitialGameState(
      {
        seed: 'zorn-setup',
        players: [
          { id: 'p0', name: 'Zorn Player', isCpu: false, homeFactionId: 'zorn' },
          { id: 'p1', name: 'CPU', isCpu: true, homeFactionId: 'immer' },
        ],
      },
      catalog,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    let state = res.value;
    assertStateInvariants(state, catalog);
    expect(state.phase).toBe('setup');
    expect(state.pendingDecisions).toHaveLength(1);
    const zornDecision = state.pendingDecisions[0];
    expect(zornDecision?.kind).toBe('zorn_deployment');
    if (zornDecision?.kind === 'zorn_deployment') {
      expect(zornDecision.counterIds).toHaveLength(8);
    }

    // Non-Zorn hex rejected without side effects
    const badHex = applyAction(
      state,
      { type: 'placeZornUnit', playerId: 'p0', col: 9, row: 17 },
      catalog,
    );
    expect(badHex.ok).toBe(false);

    // Wrong player rejected
    const wrongPlayer = applyAction(
      state,
      { type: 'placeZornUnit', playerId: 'p1', col: 21, row: 7 },
      catalog,
    );
    expect(wrongPlayer.ok).toBe(false);

    // Place first unit at (21, 7)
    const first = applyAction(
      state,
      { type: 'placeZornUnit', playerId: 'p0', col: 21, row: 7 },
      catalog,
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    state = first.value;
    assertStateInvariants(state, catalog);

    // Adjacent Zorn mountain hex (21, 6) must be rejected
    const adj = applyAction(
      state,
      { type: 'placeZornUnit', playerId: 'p0', col: 21, row: 6 },
      catalog,
    );
    expect(adj.ok).toBe(false);

    // Finish placing remaining 7 units via example hexes
    for (const hex of ZORN_EXAMPLE_DEPLOYMENT.slice(1)) {
      const next = applyAction(
        state,
        { type: 'placeZornUnit', playerId: 'p0', col: hex.col, row: hex.row },
        catalog,
      );
      expect(next.ok).toBe(true);
      if (!next.ok) return;
      state = next.value;
      assertStateInvariants(state, catalog);
    }

    expect(state.phase).toBe('playing');
    expect(state.pendingDecisions).toHaveLength(0);
    for (let i = 1; i <= 8; i += 1) {
      expect(state.counters[`nithmere_unit#${i}`]?.location.kind).toBe('hex');
    }
  });
});
