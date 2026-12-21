import type {
  Counter,
  CounterId,
  FactionId,
  FactionState,
  GameState,
  PlayerId,
  ReferenceCatalog,
} from '@/engine/types';
import { rollDie } from '@/engine/rng';
import { grantDeactivationGraceIfOccupied } from './diplomacy';

/**
 * First round in which something lasting `fullTurns` complete game turns is over. The current turn
 * does not count: a monarch killed on turn 7 with a roll of 4 is replaced on turn 12
 * (rulebook p. 16; Rules 12.5.3, 17.13.9.1, 28.1.2).
 */
export function firstRoundAfterFullTurns(currentRound: number, fullTurns: number): number {
  return currentRound + fullTurns + 1;
}

/**
 * Rules 12.3.3.5, 28.1: a non-player monarch dies. The kingdom leaves its alliance and enters
 * confusion for 1-6 turns; its units withdraw at the end of the current player turn.
 */
export function killNonPlayerMonarch(
  state: GameState,
  catalog: ReferenceCatalog,
  factionId: FactionId,
): { readonly state: GameState; readonly confusionTurns: number } {
  const faction = state.factions[factionId]!;
  const roll = rollDie(state.rng, 6);
  const counters: Record<CounterId, Counter> = { ...state.counters };
  for (const c of Object.values(state.counters)) {
    if (c.type === 'monarch' && c.factionId === factionId) {
      counters[c.id] = { ...c, ownerPlayerId: null, location: { kind: 'eliminated' } };
    }
  }
  const deactivated = state.turnState.deactivatedFactionIds;

  return {
    confusionTurns: roll.value,
    state: {
      ...state,
      rng: roll.rng,
      counters,
      factions: {
        ...state.factions,
        [factionId]: {
          ...faction,
          status: 'confused',
          controllerPlayerId: null,
          confusionUntilRound: firstRoundAfterFullTurns(state.round, roll.value),
          deactivationGracePlayerIds: grantDeactivationGraceIfOccupied(
            state,
            catalog,
            factionId,
            faction.controllerPlayerId,
          ),
        },
      },
      turnState: {
        ...state.turnState,
        deactivatedFactionIds: deactivated.includes(factionId)
          ? deactivated
          : [...deactivated, factionId],
      },
    },
  };
}

/**
 * Rules 28.1.4, 28.1.5.2, 28.2.4: confusion ends and a new monarch is crowned. The successor has a
 * new hidden personality, and grudges and debts personal to the old monarch are forgotten
 * (assassination bans per Rule 12.3.3.6, blackmail, and the Cursed cure).
 */
export function crownNewMonarch(
  state: GameState,
  catalog: ReferenceCatalog,
  factionId: FactionId,
): GameState {
  const faction = state.factions[factionId]!;
  const [drawnCardId, ...remainingCardIds] = state.unusedPersonalityCardIds;
  const nextFaction: FactionState = {
    ...faction,
    status: 'neutral',
    controllerPlayerId: null,
    confusionUntilRound: null,
    personalityCardId: drawnCardId ?? faction.personalityCardId,
    personalityRevealed: false,
    permanentlyBanishedPlayerIds: [],
    blackmailedByPlayerId: null,
    curedByPlayerId: null,
  };

  const counters: Record<CounterId, Counter> = { ...state.counters };
  for (const c of Object.values(state.counters)) {
    if (c.type !== 'monarch' || c.factionId !== factionId) continue;
    // An Incompetent predecessor had a reduced allowance; the successor starts from the printed one.
    const movementAllowance =
      catalog.unitDefinitions.find((def) => def.id === c.definitionId)?.movementAllowance ??
      c.movementAllowance;
    counters[c.id] = {
      ...c,
      ownerPlayerId: null,
      location: { kind: 'reserve' },
      movementAllowance,
      movementRemaining: movementAllowance,
      cannotActUntilRound: null,
    };
  }

  return {
    ...state,
    counters,
    unusedPersonalityCardIds: remainingCardIds,
    factions: { ...state.factions, [factionId]: nextFaction },
  };
}

/**
 * Rules 12.3.2.5, 15.4: when kingdoms leave the board, their intact castles become neutral again and
 * any siege on them ends, so a new siege is a fresh violation of a neutral kingdom.
 */
export function returnCastlesToNeutral(
  state: GameState,
  factionIds: ReadonlySet<FactionId>,
): GameState {
  const reverting = Object.values(state.castles).filter(
    (castle) =>
      factionIds.has(castle.originalFactionId) &&
      !castle.plundered &&
      castle.controlledByPlayerId !== null,
  );
  if (reverting.length === 0) return state;

  const castles = { ...state.castles };
  const activeSieges = { ...state.activeSieges };
  const counters: Record<CounterId, Counter> = { ...state.counters };
  for (const castle of reverting) {
    castles[castle.id] = { ...castle, controlledByPlayerId: null };
    delete activeSieges[castle.id];
    // Mercenaries left behind by the former ally no longer hold the walls.
    for (const c of Object.values(counters)) {
      if (
        c.location.kind === 'hex' &&
        c.location.insideCastle &&
        c.location.col === castle.col &&
        c.location.row === castle.row
      ) {
        counters[c.id] = { ...c, location: { ...c.location, insideCastle: false } };
      }
    }
  }
  return { ...state, castles, activeSieges, counters };
}

/** The player with combat units in the castle hex, if any. */
export function findCastleOccupier(
  state: Pick<GameState, 'counters'>,
  castle: { readonly col: number; readonly row: number },
): PlayerId | null {
  const occupier = Object.values(state.counters).find(
    (c) =>
      (c.type === 'army' || c.type === 'fleet') &&
      c.ownerPlayerId !== null &&
      c.location.kind === 'hex' &&
      c.location.col === castle.col &&
      c.location.row === castle.row,
  );
  return occupier?.ownerPlayerId ?? null;
}

/**
 * Rules 10.1.3, 20.2.5-20.2.6: a plundered castle is friendly to whoever occupies it, and to its
 * original kingdom's current controller while it stands empty.
 */
export function reconcilePlunderedCastles(state: GameState): GameState {
  let castles: Record<string, GameState['castles'][string]> | null = null;
  for (const castle of Object.values(state.castles)) {
    if (!castle.plundered) continue;
    const controller =
      findCastleOccupier(state, castle) ??
      state.factions[castle.originalFactionId]?.controllerPlayerId ??
      null;
    if (controller === castle.controlledByPlayerId) continue;
    castles ??= { ...state.castles };
    castles[castle.id] = { ...castle, controlledByPlayerId: controller };
  }
  return castles ? { ...state, castles } : state;
}
