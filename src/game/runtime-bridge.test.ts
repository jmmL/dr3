import { describe, expect, it } from 'vitest';
import { buildInitialGameState } from '@/engine/domain/setup';
import { roll2d6 } from '@/engine/domain/rng';
import { applyDomainMove } from './runtime-bridge';

function createRuntime() {
  const { hexMap, ...runtime } = buildInitialGameState({ seed: 'atomic' });
  void hexMap;
  return runtime;
}

describe('runtime domain transactions', () => {
  it('discards nested mutations and root replacements when an operation rejects', () => {
    const runtime = createRuntime();
    const before = structuredClone(runtime);
    const result = applyDomainMove(runtime, (domain) => {
      domain.log.push('must not commit');
      domain.rngState = roll2d6(domain.rngState).nextState;
      domain.pendingCombats = [{
        attackerHex: { col: 1, row: 1 },
        defenderHex: { col: 2, row: 1 },
        declaredByPlayerId: '1',
      }];
      Object.values(domain.units)[0]!.movementRemaining = 0;
      return { ok: false, reason: 'wrong_player' };
    });
    expect(result).toEqual({ ok: false, reason: 'wrong_player' });
    expect(runtime).toEqual(before);
  });

  it('commits root replacements and nested updates without persisting the map', () => {
    const runtime = createRuntime();
    const rngBefore = structuredClone(runtime.rngState);
    const result = applyDomainMove(runtime, (domain) => {
      domain.rngState = roll2d6(domain.rngState).nextState;
      domain.log = ['committed'];
      domain.pendingCombats = [{
        attackerHex: { col: 1, row: 1 },
        defenderHex: { col: 2, row: 1 },
        declaredByPlayerId: '0',
      }];
      domain.players['0']!.isHuman = false;
      return { ok: true, eventRoll: 7 };
    });
    expect(result).toEqual({ ok: true, eventRoll: 7 });
    expect(runtime.rngState).not.toEqual(rngBefore);
    expect(runtime.log).toEqual(['committed']);
    expect(runtime.pendingCombats).toEqual([{
      attackerHex: { col: 1, row: 1 },
      defenderHex: { col: 2, row: 1 },
      declaredByPlayerId: '0',
    }]);
    expect(runtime.players['0']!.isHuman).toBe(false);
    expect(runtime).not.toHaveProperty('hexMap');
  });
});
