import type { GameState, RuntimeGameState } from '@/types';
import { loadHexMap } from '@/data/load-refs';
import type { DomainResult } from '@/engine/domain/rules';

const STATIC_HEX_MAP = loadHexMap();

export function toDomainState(runtime: RuntimeGameState): GameState {
  return { ...runtime, hexMap: STATIC_HEX_MAP };
}

export function applyDomainMove<R extends DomainResult>(
  runtime: RuntimeGameState,
  operation: (domain: GameState) => R,
): R {
  // Moves receive Immer proxies; materialise serialisable fields before detaching.
  const draft = JSON.parse(JSON.stringify(runtime)) as RuntimeGameState;
  const domain = toDomainState(draft);
  const result = operation(domain);
  if (result.ok) {
    const { hexMap, ...next } = domain;
    void hexMap;
    Object.assign(runtime, next);
  }
  return result;
}
