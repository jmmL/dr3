import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { buildDevScenario } from '@/engine/scenarios/dev-scenarios';
import { listAttackableHexKeys, hasOpenAttack } from '@/ui/attack-targets';
import { describeHex, humanizeMessage } from '@/ui/place-names';
import { buildRecap } from '@/ui/turn-recap';

const catalog = loadReferenceCatalog();
const entry = (id: number, message: string) => ({
  id,
  message,
  round: 1,
  playerId: 'p1',
  stage: 'movement' as const,
});

describe('place names', () => {
  it('names a hex by its printed name and grid label', () => {
    expect(describeHex(catalog, 9, 17)).toBe('Port Lork (R10)');
  });

  it('falls back to a neighbouring name for an unnamed hex', () => {
    expect(describeHex(catalog, 7, 15)).toMatch(/\(P8\)$/);
  });

  it('replaces raw coordinates but leaves other bracketed numbers alone', () => {
    expect(humanizeMessage(catalog, 'CPU moved 2 units (5 vs 3+) to (9, 17).')).toBe(
      'CPU moved 2 units (5 vs 3+) to Port Lork (R10).',
    );
  });
});

describe('turn recap', () => {
  it('keeps what opponents did since the given entry and drops bookkeeping', () => {
    const items = buildRecap(
      [
        entry(1, 'CPU moved Old Unit to (9, 17).'),
        entry(2, 'CPU advanced to movement.'),
        entry(3, 'CPU moved New Unit to (9, 17).'),
        entry(4, 'CPU ended their turn. Now You’s turn (Round 2).'),
      ],
      2,
      catalog,
      {},
    );
    expect(items.map((i) => i.text)).toEqual(['CPU moved New Unit to Port Lork (R10).']);
    expect(items[0]!.hexes).toEqual([{ col: 9, row: 17 }]);
  });

  it('drops instructions meant for the opponent', () => {
    const [item] = buildRecap(
      [entry(1, 'CPU rolled 6+3=9 — Plague: Choose one of your units to eliminate.')],
      0,
      catalog,
      {},
    );
    expect(item!.text).toBe('CPU rolled 6+3=9 — Plague');
  });
});

describe('attack targets', () => {
  it('finds the open attack in the mountain pass scenario', () => {
    const { state } = buildDevScenario('mountain_pass_ambush', catalog);
    const stack = Object.values(state.counters).filter(
      (c) => c.location.kind === 'hex' && c.location.col === 7 && c.location.row === 15,
    );
    expect([...listAttackableHexKeys(state, catalog, 'p0', stack)]).toEqual(['7,14']);
    expect(hasOpenAttack(state, catalog, 'p0')).toBe(true);
  });
});
