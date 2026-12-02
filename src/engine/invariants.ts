import type { FactionId, GameState, ReferenceCatalog } from '@/engine/types';
import { MAX_ROUNDS, STATE_SCHEMA_VERSION, TURN_STAGES } from '@/engine/types';
import { isAdjacent, isValidHex } from './map/hex-grid';
import { MERCENARY_ARMY_COUNT, MERCENARY_FLEET_COUNT } from './rules/setup';
import { isZornMountainOrPass } from './rules/deployment';

export function validateStateInvariants(state: GameState, catalog: ReferenceCatalog): string[] {
  const errors: string[] = [];

  if (state.schemaVersion !== STATE_SCHEMA_VERSION) {
    errors.push(`Unexpected schemaVersion ${state.schemaVersion} (expected ${STATE_SCHEMA_VERSION}).`);
  }
  if (state.round < 1 || state.round > MAX_ROUNDS) {
    errors.push(`Round ${state.round} out of range 1..${MAX_ROUNDS}.`);
  }
  if (!TURN_STAGES.includes(state.stage)) {
    errors.push(`Invalid stage: ${String(state.stage)}.`);
  }
  if (state.playerIds.length < 2 || state.playerIds.length > 6) {
    errors.push(`Player count ${state.playerIds.length} outside 2..6.`);
  }

  // Round order integrity
  const activePlayerIds = state.playerIds.filter((pid) => !state.players[pid]?.eliminated);
  if (state.phase !== 'gameover') {
    const orderSet = new Set(state.roundOrder);
    if (orderSet.size !== state.roundOrder.length) {
      errors.push('roundOrder contains duplicate player IDs.');
    }
    for (const pid of activePlayerIds) {
      if (!orderSet.has(pid)) {
        errors.push(`Active player "${pid}" missing from roundOrder.`);
      }
    }
    if (state.turnOrderIndex < 0 || state.turnOrderIndex >= state.roundOrder.length) {
      errors.push(`turnOrderIndex ${state.turnOrderIndex} out of bounds for roundOrder.`);
    }
  }

  // Counter conservation & location validity
  const expectedNationalCounters = catalog.unitDefinitions.reduce((sum, def) => sum + def.count, 0);
  const expectedTotalCounters =
    expectedNationalCounters + MERCENARY_ARMY_COUNT + MERCENARY_FLEET_COUNT;
  const counterEntries = Object.values(state.counters);
  if (counterEntries.length !== expectedTotalCounters) {
    errors.push(
      `Counter conservation violated: found ${counterEntries.length}, expected ${expectedTotalCounters}.`,
    );
  }

  const placedNithmereHexes: Array<{ col: number; row: number }> = [];
  for (const counter of counterEntries) {
    if (counter.location.kind === 'hex') {
      if (!isValidHex(catalog.map, counter.location.col, counter.location.row)) {
        errors.push(
          `Counter ${counter.id} is on invalid hex (${counter.location.col},${counter.location.row}).`,
        );
      }
      if (counter.factionId !== 'mercenary') {
        const faction = state.factions[counter.factionId];
        if (faction && faction.status === 'neutral') {
          errors.push(`Neutral faction counter ${counter.id} must not be on the map.`);
        }
      }
      if (counter.definitionId === 'nithmere_unit') {
        if (!isZornMountainOrPass(catalog, counter.location)) {
          errors.push(
            `Nithmere unit ${counter.id} on non-Zorn-mountain/pass hex (${counter.location.col},${counter.location.row}).`,
          );
        }
        placedNithmereHexes.push({ col: counter.location.col, row: counter.location.row });
      }
    } else if (counter.location.kind === 'aboardFleet') {
      const fleet = state.counters[counter.location.fleetId];
      if (!fleet || fleet.type !== 'fleet') {
        errors.push(`Counter ${counter.id} aboard invalid fleet ${counter.location.fleetId}.`);
      }
    }
  }

  // Check Zorn Nithmere non-adjacency during setup (before units have moved)
  if (state.phase === 'setup' || (state.round === 1 && state.stage === 'rollEvents')) {
    for (let i = 0; i < placedNithmereHexes.length; i += 1) {
      for (let j = i + 1; j < placedNithmereHexes.length; j += 1) {
        const a = placedNithmereHexes[i]!;
        const b = placedNithmereHexes[j]!;
        if ((a.col === b.col && a.row === b.row) || isAdjacent(a, b)) {
          errors.push(
            `Nithmere units at (${a.col},${a.row}) and (${b.col},${b.row}) violate setup non-adjacency.`,
          );
        }
      }
    }
  }

  // Diplomacy deck conservation (all 32 Basic Game cards accounted for with zero duplicates)
  const seenDiplomacy = new Set<string>();
  const allDiplomacySources: readonly string[][] = [
    [...state.diplomacyDeck],
    [...state.diplomacyDiscard],
    ...state.playerIds.map((pid) => [...state.players[pid]!.hand]),
  ];
  let totalDiplomacy = 0;
  for (const list of allDiplomacySources) {
    for (const cardId of list) {
      totalDiplomacy += 1;
      if (!catalog.diplomacyById.has(cardId)) {
        errors.push(`Unknown diplomacy card "${cardId}".`);
      }
      if (seenDiplomacy.has(cardId)) {
        errors.push(`Duplicate diplomacy card "${cardId}" across zones.`);
      }
      seenDiplomacy.add(cardId);
    }
  }
  if (totalDiplomacy !== catalog.diplomacyCards.length) {
    errors.push(
      `Diplomacy card conservation violated: found ${totalDiplomacy}, expected ${catalog.diplomacyCards.length}.`,
    );
  }

  // Personality card conservation (all 20 cards accounted for, none assigned to player kingdoms)
  const seenPersonalities = new Set<number>();
  for (const fid of catalog.factionOrder) {
    const f = state.factions[fid as FactionId];
    if (!f) {
      errors.push(`Missing faction state for "${fid}".`);
      continue;
    }
    if (f.status === 'player' && f.personalityCardId !== null) {
      errors.push(`Player kingdom "${fid}" must not have a personality card.`);
    }
    if (f.personalityCardId !== null) {
      if (!catalog.personalityById.has(f.personalityCardId)) {
        errors.push(`Unknown personality card ${f.personalityCardId} on "${fid}".`);
      }
      if (seenPersonalities.has(f.personalityCardId)) {
        errors.push(`Duplicate personality card ${f.personalityCardId}.`);
      }
      seenPersonalities.add(f.personalityCardId);
    }
  }
  for (const pid of state.unusedPersonalityCardIds) {
    if (!catalog.personalityById.has(pid)) {
      errors.push(`Unknown unused personality card ${pid}.`);
    }
    if (seenPersonalities.has(pid)) {
      errors.push(`Duplicate unused personality card ${pid}.`);
    }
    seenPersonalities.add(pid);
  }
  if (seenPersonalities.size !== catalog.personalityCards.length) {
    errors.push(
      `Personality card conservation violated: found ${seenPersonalities.size}, expected ${catalog.personalityCards.length}.`,
    );
  }

  // Pending decision actor validity
  for (const pending of state.pendingDecisions) {
    if (!state.players[pending.playerId]) {
      errors.push(`Pending decision "${pending.id}" references unknown player "${pending.playerId}".`);
    }
  }

  return errors;
}

export function assertStateInvariants(state: GameState, catalog: ReferenceCatalog): void {
  const errors = validateStateInvariants(state, catalog);
  if (errors.length > 0) {
    throw new Error(`GameState invariant violation(s):\n- ${errors.join('\n- ')}`);
  }
}
