import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { DEV_SCENARIOS, buildDevScenario } from '@/engine/scenarios/dev-scenarios';
import { applyAction } from '@/engine/reduce';
import { assertStateInvariants } from '@/engine/invariants';
import { createRng } from '@/engine/rng';
import { buildRegressionTestFixture, deserializeSave, serializeSave } from '@/persistence/save-load';

describe('Epic 2: Dev Scenarios & Export-as-Regression-Test', () => {
  const catalog = loadReferenceCatalog();

  it('builds all 5 Dev Scenarios cleanly, passes invariants, and round-trips through JSON & regression export', () => {
    expect(DEV_SCENARIOS).toHaveLength(5);

    for (const meta of DEV_SCENARIOS) {
      const built = buildDevScenario(meta.id, catalog);
      expect(built.meta.id).toBe(meta.id);
      assertStateInvariants(built.state, catalog);

      const json = serializeSave(built.state, new Date(0));
      const restored = deserializeSave(json, catalog);
      expect(restored.ok).toBe(true);
      if (restored.ok) {
        expect(restored.value).toEqual(built.state);
      }

      const fixtureCode = buildRegressionTestFixture(built.state, meta.id);
      expect(fixtureCode).toContain('deserializeSave');
      expect(fixtureCode).toContain('assertStateInvariants');
      expect(fixtureCode).toContain(meta.id);
    }
  });

  it('exercises Mountain Pass Ambush combat declaration & resolution via applyAction', () => {
    let state = buildDevScenario('mountain_pass_ambush', catalog).state;
    const decl = applyAction(
      state,
      {
        type: 'declareAttack',
        playerId: 'p0',
        attackerCounterIds: [
          'hothior_monarch#1',
          'port_lork_unit#1',
          'port_lork_unit#2',
          'tadafat_unit#1',
          'tadafat_unit#2',
        ],
        targetHex: { col: 7, row: 14 },
      },
      catalog,
    );
    expect(decl.ok).toBe(true);
    if (!decl.ok) return;
    state = decl.value;

    const closed = applyAction(state, { type: 'closeAttackDeclarations', playerId: 'p0' }, catalog);
    expect(closed.ok).toBe(true);
    if (!closed.ok) return;
    state = closed.value;

    const battle = applyAction(
      state,
      { type: 'resolveBattle', playerId: 'p0', attackId: state.turnState.declaredAttacks[0]!.id },
      catalog,
    );
    expect(battle.ok).toBe(true);
    if (!battle.ok) return;
    assertStateInvariants(battle.value, catalog);
  });

  it('exercises Castle Siege resolution and Amphibious Landing debarkation via applyAction', () => {
    const siegeBuilt = buildDevScenario('castle_siege', catalog);
    const siegeRes = applyAction(
      siegeBuilt.state,
      { type: 'resolveSiege', playerId: 'p0', castleId: 'boran' },
      catalog,
    );
    expect(siegeRes.ok).toBe(true);
    if (siegeRes.ok) {
      assertStateInvariants(siegeRes.value, catalog);
    }

    const landBuilt = buildDevScenario('amphibious_landing', catalog);
    const debark = applyAction(
      landBuilt.state,
      { type: 'debarkCounter', playerId: 'p0', counterId: 'port_lork_unit#1', to: { col: 7, row: 19 } },
      catalog,
    );
    expect(debark.ok).toBe(true);
    if (debark.ok) {
      expect(debark.value.counters['port_lork_unit#1']!.location).toEqual({
        kind: 'hex',
        col: 7,
        row: 19,
        insideCastle: false,
      });
      assertStateInvariants(debark.value, catalog);
    }
  });

  it('exercises Treacherous Diplomacy side switch including relocating when stacked with former-ally mercenaries', () => {
    const base = buildDevScenario('treacherous_diplomacy', catalog).state;
    // Place a p1-owned mercenary on Muetar army's hex (19,11) before p0 plays Blackmail(+3)
    const stackedWithMerc = {
      ...base,
      counters: {
        ...base.counters,
        'merc_army#1': {
          ...base.counters['merc_army#1']!,
          ownerPlayerId: 'p1',
          location: { kind: 'hex' as const, col: 19, row: 11, insideCastle: false },
        },
      },
    };
    assertStateInvariants(stackedWithMerc, catalog);

    // Search for a seed where Blackmail(+3) succeeds on Muetar (needs 4+ on 1d6 with +3)
    let switched = false;
    for (let i = 0; i < 20 && !switched; i += 1) {
      const tryState = {
        ...stackedWithMerc,
        rng: createRng(`treacherous-try-${i}`),
      };
      const res = applyAction(
        tryState,
        {
          type: 'attemptDiplomacy',
          playerId: 'p0',
          fn: 'deactivate',
          targetFactionId: 'muetar',
          cardId: 'blackmail_3_1',
        },
        catalog,
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      assertStateInvariants(res.value, catalog);
      if (res.value.factions.muetar.controllerPlayerId === 'p0') {
        switched = true;
        // Muetar units moved out of (19,11) so p0 Muetar and p1 merc_army#1 do not share a hex
        const pennolLoc = res.value.counters['pennol_unit#1']!.location;
        expect(pennolLoc.kind).toBe('hex');
        if (pennolLoc.kind === 'hex') {
          expect(pennolLoc.col === 19 && pennolLoc.row === 11).toBe(false);
        }
      }
    }
    expect(switched).toBe(true);
  });
});
