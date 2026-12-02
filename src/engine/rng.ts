import type { RngState } from './types';

function rotl32(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

/**
 * Deterministic 128-bit string hash (cyrb128) to initialize xoshiro128** state.
 * Guarantees a non-zero 128-bit state for any seed string.
 */
function hashSeedTo128(seed: string): [number, number, number, number] {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < seed.length; i += 1) {
    const k = seed.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  const s0 = (h1 ^ h2 ^ h3 ^ h4) >>> 0;
  const s1 = (h2 ^ s0) >>> 0;
  const s2 = (h3 ^ s0) >>> 0;
  const s3 = (h4 ^ s0) >>> 0;
  if ((s0 | s1 | s2 | s3) === 0) {
    return [0x9e3779b9, 0x243f6a88, 0xb7e15162, 0x8aed2a6b];
  }
  return [s0, s1, s2, s3];
}

export function createRng(seed: string): RngState {
  const [s0, s1, s2, s3] = hashSeedTo128(seed);
  return {
    version: 1,
    seed,
    s0,
    s1,
    s2,
    s3,
    calls: 0,
  };
}

/**
 * Pure xoshiro128** step: returns an unbiased 32-bit unsigned integer and the next RngState.
 */
export function nextUint32(rng: RngState): { readonly value: number; readonly rng: RngState } {
  const result = Math.imul(rotl32(Math.imul(rng.s1, 5) >>> 0, 7), 9) >>> 0;
  const t = (rng.s1 << 9) >>> 0;

  let s0 = rng.s0 >>> 0;
  let s1 = rng.s1 >>> 0;
  let s2 = (rng.s2 ^ s0) >>> 0;
  let s3 = (rng.s3 ^ s1) >>> 0;
  s1 = (s1 ^ s2) >>> 0;
  s0 = (s0 ^ s3) >>> 0;
  s2 = (s2 ^ t) >>> 0;
  s3 = rotl32(s3, 11);

  return {
    value: result,
    rng: {
      ...rng,
      s0,
      s1,
      s2,
      s3,
      calls: rng.calls + 1,
    },
  };
}

/**
 * Unbiased integer in [0, bound) using Lemire's / rejection sampling over 32-bit outputs.
 */
export function nextInt(
  rng: RngState,
  bound: number,
): { readonly value: number; readonly rng: RngState } {
  if (!Number.isInteger(bound) || bound <= 0) {
    throw new Error(`Invalid RNG bound: ${bound}`);
  }
  if (bound === 1) {
    return { value: 0, rng };
  }
  const threshold = (0x100000000 - bound) % bound;
  let current = rng;
  while (true) {
    const step = nextUint32(current);
    current = step.rng;
    if (step.value >= threshold) {
      return { value: step.value % bound, rng: current };
    }
  }
}

export function rollDie(
  rng: RngState,
  sides = 6,
): { readonly value: number; readonly rng: RngState } {
  const step = nextInt(rng, sides);
  return { value: step.value + 1, rng: step.rng };
}

export function roll2d6(rng: RngState): {
  readonly dice: readonly [number, number];
  readonly total: number;
  readonly rng: RngState;
} {
  const first = rollDie(rng, 6);
  const second = rollDie(first.rng, 6);
  return {
    dice: [first.value, second.value],
    total: first.value + second.value,
    rng: second.rng,
  };
}

/**
 * Fisher-Yates shuffle returning a new array and updated RngState.
 */
export function shuffle<T>(
  rng: RngState,
  items: readonly T[],
): { readonly value: T[]; readonly rng: RngState } {
  const copy = [...items];
  let current = rng;
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const pick = nextInt(current, i + 1);
    current = pick.rng;
    const j = pick.value;
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return { value: copy, rng: current };
}
