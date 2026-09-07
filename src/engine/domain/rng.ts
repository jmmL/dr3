import type { RngState } from '@/types';
import { advanceAlea, seedAlea } from './alea';

export type { RngState } from '@/types';

const MODULUS = 0x1_0000_0000;

export interface RngRoll {
  value: number;
  nextState: RngState;
}

export function hashSeed(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function seedToState(seed: string): RngState {
  return { algorithm: 'alea-v1', ...seedAlea(seed) };
}

export function nextRng(state: RngState): RngRoll {
  const nextState: RngState = { algorithm: 'alea-v1', ...advanceAlea(state) };
  return { value: Math.floor(nextState.s2 * MODULUS), nextState };
}

export function nextInt(state: RngState, maxExclusive: number): RngRoll {
  if (
    !Number.isInteger(maxExclusive) ||
    maxExclusive < 1 ||
    maxExclusive > MODULUS
  ) {
    throw new Error('maxExclusive must be an integer from 1 through 2^32');
  }
  const limit = Math.floor(MODULUS / maxExclusive) * maxExclusive;
  let cursor = state;
  for (;;) {
    const step = nextRng(cursor);
    cursor = step.nextState;
    if (step.value < limit)
      return { value: step.value % maxExclusive, nextState: cursor };
  }
}

export function rollDie(state: RngState, sides: number = 6): RngRoll {
  const roll = nextInt(state, sides);
  return { value: roll.value + 1, nextState: roll.nextState };
}

export function roll2d6(state: RngState): {
  first: number;
  second: number;
  total: number;
  nextState: RngState;
} {
  const first = rollDie(state);
  const second = rollDie(first.nextState);
  return {
    first: first.value,
    second: second.value,
    total: first.value + second.value,
    nextState: second.nextState,
  };
}

export function normalizeSeed(seed: string | undefined): string {
  if (!seed || seed.trim() === '') return 'dr3-default-seed';
  return seed;
}

export function normalizeRngState(
  seed: string,
  rngState: RngState | undefined,
): RngState {
  return rngState ?? seedToState(seed);
}

export function toUnitInterval(value: number): number {
  return value / MODULUS;
}
