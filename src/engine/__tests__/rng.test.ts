import { describe, expect, it } from 'vitest';
import { createRng, nextInt, roll2d6, rollDie, shuffle } from '@/engine/rng';

describe('xoshiro128** seeded PRNG', () => {
  it('produces identical sequences from the same seed and diverges for different seeds', () => {
    let a = createRng('minaria-seed-1');
    let b = createRng('minaria-seed-1');
    let c = createRng('minaria-seed-2');

    const seqA: number[] = [];
    const seqB: number[] = [];
    const seqC: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const ra = rollDie(a);
      const rb = rollDie(b);
      const rc = rollDie(c);
      a = ra.rng;
      b = rb.rng;
      c = rc.rng;
      seqA.push(ra.value);
      seqB.push(rb.value);
      seqC.push(rc.value);
    }

    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
    expect(a.calls).toBe(30);
  });

  it('reaches all 36 ordered 2d6 pairs including all even and odd totals without parity bias', () => {
    let rng = createRng('review');
    const seenPairs = new Set<string>();
    const totalCounts = new Map<number, number>();

    for (let i = 0; i < 6000; i += 1) {
      const res = roll2d6(rng);
      rng = res.rng;
      seenPairs.add(`${res.dice[0]},${res.dice[1]}`);
      totalCounts.set(res.total, (totalCounts.get(res.total) ?? 0) + 1);
    }

    expect(seenPairs.size).toBe(36);
    for (let sum = 2; sum <= 12; sum += 1) {
      expect(totalCounts.get(sum) ?? 0).toBeGreaterThan(80);
    }
    // Total 7 should be the most frequent sum
    expect(totalCounts.get(7)!).toBeGreaterThan(totalCounts.get(2)! * 3);
    expect(totalCounts.get(7)!).toBeGreaterThan(totalCounts.get(12)! * 3);
  });

  it('handles bound=1 and throws on invalid bounds', () => {
    const rng = createRng('bound-test');
    expect(nextInt(rng, 1).value).toBe(0);
    expect(() => nextInt(rng, 0)).toThrow();
    expect(() => nextInt(rng, -5)).toThrow();
  });

  it('shuffles without mutating input or dropping elements', () => {
    const input = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const res = shuffle(createRng('shuffle-seed'), input);
    expect(input).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect([...res.value].sort((a, b) => a - b)).toEqual(input);
    expect(res.value).not.toEqual(input);
  });
});
