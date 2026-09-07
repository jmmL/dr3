import { describe, expect, it } from 'vitest';
import {
  nextInt,
  nextRng,
  normalizeSeed,
  roll2d6,
  rollDie,
  seedToState,
} from './rng';

describe('rng', () => {
  it('normalizes empty seed', () => {
    expect(normalizeSeed('')).toBe('dr3-default-seed');
  });

  it('produces deterministic 2d6 sequence from seed', () => {
    const stateA = seedToState('alpha');
    const stateB = seedToState('alpha');

    const firstA = roll2d6(stateA);
    const firstB = roll2d6(stateB);
    expect(firstA.total).toBe(firstB.total);

    const secondA = roll2d6(firstA.nextState);
    const secondB = roll2d6(firstB.nextState);
    expect(secondA.total).toBe(secondB.total);
  });
});

describe('seeded dice outcome coverage', () => {
  it('can produce every ordered pair of ordinary dice', () => {
    let state = seedToState('review');
    const pairs = new Set<string>();
    const totals = new Set<number>();
    for (let index = 0; index < 10_000; index += 1) {
      const roll = roll2d6(state);
      state = roll.nextState;
      pairs.add(`${roll.first},${roll.second}`);
      totals.add(roll.total);
    }
    expect(pairs.size).toBe(36);
    expect([...totals].sort((a, b) => a - b)).toEqual([
      2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
  });

  it('matches the pinned boardgame.io 0.50.2 Alea stream', () => {
    let state = seedToState('review');
    const values = Array.from({ length: 10 }, () => {
      const roll = nextRng(state);
      state = roll.nextState;
      return roll.value;
    });
    expect(values).toEqual([
      3677359833, 3254743045, 1683285801, 2638963041, 987232228, 1020403115,
      3487068227, 3349823276, 3968233096, 207487562,
    ]);
  });

  it('retains every consumed state when bounded sampling rejects words', () => {
    const state = seedToState('review');
    const before = structuredClone(state);
    // The first two upstream words exceed this bound; the third is accepted.
    expect(nextInt(state, 0x8000_0001)).toEqual({
      value: 1683285801,
      nextState: {
        algorithm: 'alea-v1',
        c: 1777794,
        s0: 0.8562020568642765,
        s1: 0.7578039180953056,
        s2: 0.3919205165002495,
      },
    });
    expect(state).toEqual(before);
  });

  it.each([0, -1, 1.5, NaN, Infinity, -Infinity, 0x1_0000_0001])(
    'rejects invalid integer bounds: %s',
    (bound) => {
      const state = seedToState('invalid-bound');
      const before = structuredClone(state);
      expect(() => nextInt(state, bound)).toThrow(/maxExclusive/);
      expect(() => rollDie(state, bound)).toThrow(/maxExclusive/);
      expect(state).toEqual(before);
    },
  );

  it.each([1, 2, 6, 45, 0x1_0000_0000])(
    'returns integers within bound %s',
    (bound) => {
      let state = seedToState('bounds');
      for (let index = 0; index < 100; index += 1) {
        const roll = nextInt(state, bound);
        expect(Number.isInteger(roll.value)).toBe(true);
        expect(roll.value).toBeGreaterThanOrEqual(0);
        expect(roll.value).toBeLessThan(bound);
        state = roll.nextState;
      }
    },
  );

  it('keeps repeatable streams pure and resumes after a JSON round trip', () => {
    let state = seedToState('continuation');
    let restored = JSON.parse(JSON.stringify(state));
    for (let index = 0; index < 100; index += 1) {
      const before = structuredClone(state);
      const roll = roll2d6(state);
      expect(state).toEqual(before);
      expect(roll.nextState).not.toEqual(state);
      expect(roll2d6(restored)).toEqual(roll);
      expect(Number.isInteger(roll.first)).toBe(true);
      expect(roll.first).toBeGreaterThanOrEqual(1);
      expect(roll.first).toBeLessThanOrEqual(6);
      expect(Number.isInteger(roll.second)).toBe(true);
      expect(roll.second).toBeGreaterThanOrEqual(1);
      expect(roll.second).toBeLessThanOrEqual(6);
      expect(roll.total).toBe(roll.first + roll.second);
      state = roll.nextState;
      restored = JSON.parse(JSON.stringify(roll.nextState));
    }
  });

  it('has no gross ordered-pair frequency degeneracy in a fixed sample', () => {
    const counts = Array<number>(36).fill(0);
    let state = seedToState('frequency-sanity');
    for (let index = 0; index < 36_000; index += 1) {
      const roll = roll2d6(state);
      const pairIndex = (roll.first - 1) * 6 + roll.second - 1;
      counts[pairIndex] = (counts[pairIndex] ?? 0) + 1;
      state = roll.nextState;
    }
    for (const count of counts) {
      expect(count).toBeGreaterThan(750);
      expect(count).toBeLessThan(1250);
    }
  });
});
