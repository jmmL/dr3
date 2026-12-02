import type {
  DiplomacyCard,
  FactionId,
  FactionState,
  GameState,
  PlayerId,
  ReferenceCatalog,
} from '@/engine/types';

/**
 * Personality card IDs from docs/refs/personality_cards.json (1..20).
 */
export const PERSONALITY_IDS = {
  DISCIPLINED: 1,
  COWARDLY: 2,
  GALLANT: 3,
  INDOLENT: 4,
  AMOROUS: 5,
  NEGLIGENT: 6,
  OBSTINATE: 7,
  GULLIBLE: 8,
  IRASCIBLE: 9,
  INCOMPETENT: 10,
  GREEDY: 11,
  TREACHEROUS: 12,
  CURSED: 13,
  MAD: 14,
  LOYAL: 15,
  GENIUS: 16,
  INVALID: 17,
  COMPROMISED: 18,
  BELLICOSE: 19,
  PARANOID: 20,
} as const;

export interface DiplomacyModifierBreakdown {
  readonly cardModifier: number;
  readonly personalityModifier: number;
  readonly penaltyModifier: number;
  readonly totalModifier: number;
  readonly cardNote?: string;
  readonly personalityNote?: string;
  readonly blockedReason?: string;
}

export interface DiplomacyOddsBreakdown {
  readonly mode: 'activate' | 'deactivate';
  readonly threshold: 6 | 7;
  readonly cardModifier: number;
  readonly cardNote?: string;
  readonly personalityRevealed: boolean;
  readonly personalityName: string;
  readonly personalityModifier: number;
  readonly personalityNote?: string;
  readonly penaltyModifier: number;
  readonly totalModifier: number;
  readonly blockedReason?: string;
  readonly autoSuccess: boolean;
  readonly neededRoll: number | null;
  readonly successChancePercent: number;
  readonly banishmentWarning: string | null;
}

type DiplomacyStateSlice = Pick<GameState, 'playerIds' | 'factions'> & {
  readonly players: Readonly<Record<PlayerId, { readonly eliminated: boolean }>>;
};

function getAllianceSizes(state: DiplomacyStateSlice): Map<PlayerId, number> {
  const sizes = new Map<PlayerId, number>();
  for (const pid of state.playerIds) {
    if (!state.players[pid]!.eliminated) {
      sizes.set(pid, 1); // Home kingdom counts as 1 member
    }
  }
  for (const f of Object.values(state.factions)) {
    if (f.status === 'allied' && f.controllerPlayerId && sizes.has(f.controllerPlayerId)) {
      sizes.set(f.controllerPlayerId, sizes.get(f.controllerPlayerId)! + 1);
    }
  }
  return sizes;
}

/**
 * Computes diplomatic die-roll modifiers for all 20 personality cards per docs/refs/personality_cards.json.
 */
export function evaluateDiplomacyModifiers(
  state: DiplomacyStateSlice,
  actorPlayerId: PlayerId,
  targetFaction: FactionState,
  mode: 'activate' | 'deactivate',
  card: DiplomacyCard | null,
): DiplomacyModifierBreakdown {
  const pid = targetFaction.personalityCardId;
  const penalty = targetFaction.diplomaticPenalties[actorPlayerId] ?? 0;
  let cardMod = card ? card.bonus : 0;
  let cardNote = card ? card.name : 'No card';
  let personalityMod = 0;
  let personalityNote: string | undefined;

  // Rule: Loyal (#15) cannot be deactivated except by death
  if (mode === 'deactivate' && pid === PERSONALITY_IDS.LOYAL) {
    return {
      cardModifier: 0,
      personalityModifier: 0,
      penaltyModifier: -penalty,
      totalModifier: -99,
      cardNote,
      personalityNote: 'Loyal (#15)',
      blockedReason: 'Loyal monarch cannot be deactivated by diplomacy (only death).',
    };
  }

  // Rule: Cursed (#13) initial activation requires White Magic
  if (
    mode === 'activate' &&
    pid === PERSONALITY_IDS.CURSED &&
    targetFaction.curedByPlayerId === null
  ) {
    if (!card || card.kind !== 'white_magic') {
      return {
        cardModifier: 0,
        personalityModifier: 0,
        penaltyModifier: -penalty,
        totalModifier: -99,
        cardNote,
        personalityNote: 'Cursed (#13): requires White Magic',
        blockedReason: 'Cursed monarch can only be initially activated using White Magic.',
      };
    }
  }

  // Rule: Obstinate (#7) immune to Bribes, Crass Bribes, Threats, Marriages
  if (pid === PERSONALITY_IDS.OBSTINATE && card) {
    if (
      card.kind === 'bribes' ||
      card.kind === 'crass_bribes' ||
      card.kind === 'threats' ||
      card.kind === 'marriages'
    ) {
      cardMod = 0;
      cardNote = `${card.name} (ignored by Obstinate)`;
    }
  }

  // Personality-specific bonuses / penalties
  switch (pid) {
    case PERSONALITY_IDS.COWARDLY:
      if (card?.kind === 'threats') {
        personalityMod += 1;
        personalityNote = 'Cowardly +1 vs Threats';
      }
      break;
    case PERSONALITY_IDS.GALLANT:
      if (mode === 'activate' && targetFaction.status === 'neutral') {
        const sizes = getAllianceSizes(state);
        const actorSize = sizes.get(actorPlayerId) ?? 1;
        const allVals = Array.from(sizes.values());
        const minSize = Math.min(...allVals);
        const maxSize = Math.max(...allVals);
        if (minSize < maxSize) {
          if (actorSize === minSize) {
            personalityMod += 1;
            personalityNote = 'Gallant +1 (smallest alliance)';
          } else if (actorSize === maxSize) {
            personalityMod -= 1;
            personalityNote = 'Gallant -1 (largest alliance)';
          }
        }
      }
      break;
    case PERSONALITY_IDS.INDOLENT:
      if (mode === 'deactivate') {
        personalityMod += 1;
        personalityNote = 'Indolent +1 on deactivation';
      }
      break;
    case PERSONALITY_IDS.AMOROUS:
      if (card?.kind === 'marriages') {
        personalityMod += 1;
        personalityNote = 'Amorous +1 vs Marriages';
      }
      break;
    case PERSONALITY_IDS.GULLIBLE:
      personalityMod += 1;
      personalityNote = 'Gullible +1';
      break;
    case PERSONALITY_IDS.GREEDY:
      if (card?.kind === 'bribes' || card?.kind === 'crass_bribes') {
        personalityMod += 1;
        personalityNote = 'Greedy +1 vs Bribes';
      }
      break;
    case PERSONALITY_IDS.CURSED:
      if (targetFaction.curedByPlayerId !== null) {
        if (targetFaction.curedByPlayerId === actorPlayerId) {
          personalityMod += 1;
          personalityNote = 'Cured by you (+1)';
        } else {
          personalityMod -= 1;
          personalityNote = 'Cured by rival (-1)';
        }
      }
      break;
    case PERSONALITY_IDS.MAD:
      personalityMod += 1;
      personalityNote = 'Mad +1';
      break;
    case PERSONALITY_IDS.COMPROMISED:
      if (card?.kind === 'blackmail') {
        personalityMod += 1;
        personalityNote = 'Compromised +1 vs Blackmail';
      }
      if (
        mode === 'deactivate' &&
        targetFaction.blackmailedByPlayerId !== null &&
        card?.kind !== 'blackmail'
      ) {
        personalityMod -= 1;
        personalityNote = 'Previously blackmailed (-1)';
      }
      break;
    case PERSONALITY_IDS.BELLICOSE:
      personalityMod += mode === 'activate' ? 1 : -1;
      personalityNote = mode === 'activate' ? 'Bellicose +1 to activate' : 'Bellicose -1 to deactivate';
      break;
    default:
      break;
  }

  return {
    cardModifier: cardMod,
    personalityModifier: personalityMod,
    penaltyModifier: -penalty,
    totalModifier: cardMod + personalityMod - penalty,
    cardNote,
    ...(personalityNote ? { personalityNote } : {}),
  };
}

/**
 * Glass-Box diplomacy probability & modifier breakdown (safe on both GameState and PlayerView).
 */
export function explainDiplomacyOdds(
  state: DiplomacyStateSlice,
  catalog: ReferenceCatalog,
  actorPlayerId: PlayerId,
  targetFaction: FactionState,
  mode: 'activate' | 'deactivate',
  card: DiplomacyCard | null,
): DiplomacyOddsBreakdown {
  const threshold: 6 | 7 = mode === 'activate' ? 6 : 7;
  const mod = evaluateDiplomacyModifiers(state, actorPlayerId, targetFaction, mode, card);
  const revealed = targetFaction.personalityRevealed && targetFaction.personalityCardId !== null;
  const personalityName = revealed
    ? (catalog.personalityById.get(targetFaction.personalityCardId!)?.name ?? 'Unknown')
    : 'Hidden';
  const personalityNote = revealed
    ? (mod.personalityNote ?? 'No modifier')
    : 'Revealed upon ambassador arrival';

  if (mod.blockedReason) {
    return {
      mode,
      threshold,
      cardModifier: mod.cardModifier,
      cardNote: mod.cardNote,
      personalityRevealed: revealed,
      personalityName,
      personalityModifier: mod.personalityModifier,
      personalityNote,
      penaltyModifier: mod.penaltyModifier,
      totalModifier: mod.totalModifier,
      blockedReason: mod.blockedReason,
      autoSuccess: false,
      neededRoll: null,
      successChancePercent: 0,
      banishmentWarning: null,
    };
  }

  const rawNeeded = threshold - mod.totalModifier;
  const autoSuccess = rawNeeded <= 1;
  const neededRoll = rawNeeded > 6 ? null : Math.max(1, rawNeeded);
  const successChancePercent = neededRoll === null ? 0 : Math.round(((7 - neededRoll) / 6) * 100);

  let banishmentWarning: string | null = null;
  if (!autoSuccess) {
    const consequence = evaluateDiplomacyFailureConsequence(targetFaction, card);
    const parts: string[] = [];
    if (consequence.banishTurns > 0) {
      parts.push(`banished ${consequence.banishTurns} turn(s)`);
    }
    if (consequence.executeAmbassador) {
      parts.push('ambassador executed (Mad)');
    }
    if (parts.length > 0) {
      banishmentWarning = `On failure: ${parts.join(', ')}.`;
    }
  }

  return {
    mode,
    threshold,
    cardModifier: mod.cardModifier,
    ...(mod.cardNote ? { cardNote: mod.cardNote } : {}),
    personalityRevealed: revealed,
    personalityName,
    personalityModifier: mod.personalityModifier,
    personalityNote,
    penaltyModifier: mod.penaltyModifier,
    totalModifier: mod.totalModifier,
    autoSuccess,
    neededRoll,
    successChancePercent,
    banishmentWarning,
  };
}

/**
 * Checks whether a failed diplomatic card triggers banishment per Rule 12.5 and personality exceptions.
 * Returns number of turns to banish (0 if none), plus whether ambassador is executed (Mad #14).
 */
export function evaluateDiplomacyFailureConsequence(
  targetFaction: FactionState,
  card: DiplomacyCard | null,
): { readonly banishTurns: number; readonly executeAmbassador: boolean } {
  const pid = targetFaction.personalityCardId;
  let banishTurns = 0;

  if (card) {
    const isOffendingCard =
      card.kind === 'black_magic' ||
      card.kind === 'threats' ||
      card.kind === 'blackmail' ||
      card.kind === 'crass_bribes';

    if (isOffendingCard) {
      const excusedByCowardly = pid === PERSONALITY_IDS.COWARDLY && card.kind === 'threats';
      const excusedByGreedy = pid === PERSONALITY_IDS.GREEDY && card.kind === 'crass_bribes';
      if (!excusedByCowardly && !excusedByGreedy) {
        banishTurns += card.bonus + 1; // Rule 12.5.3: modifier + 1 turns
      }
    }
  }

  if (pid === PERSONALITY_IDS.IRASCIBLE) {
    banishTurns += 2;
  }

  const executeAmbassador = pid === PERSONALITY_IDS.MAD;
  return { banishTurns, executeAmbassador };
}

/**
 * Computes combat die-roll bonus & descriptive notes from Disciplined (#1), Negligent (#6), and Genius (#16).
 * Does NOT apply to sieges.
 */
export function explainPersonalityCombatModifier(
  state: Pick<GameState, 'counters' | 'factions'>,
  engagedCounterIds: readonly string[],
): { readonly total: number; readonly notes: readonly string[] } {
  const engaged = engagedCounterIds
    .map((id) => state.counters[id])
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  const combatUnits = engaged.filter((c) => c.type === 'army' || c.type === 'fleet');
  const totalCombat = combatUnits.length;
  let mod = 0;
  const notes: string[] = [];

  // Count regulars by faction for Disciplined (#1) and Negligent (#6)
  if (totalCombat > 0) {
    const byFaction = new Map<FactionId, number>();
    for (const c of combatUnits) {
      if (c.factionId !== 'mercenary') {
        byFaction.set(c.factionId, (byFaction.get(c.factionId) ?? 0) + 1);
      }
    }
    for (const [fid, count] of byFaction.entries()) {
      if (count * 2 >= totalCombat) {
        const pid = state.factions[fid]?.personalityCardId;
        if (pid === PERSONALITY_IDS.DISCIPLINED) {
          mod += 1;
          notes.push('Disciplined (+1)');
        }
        if (pid === PERSONALITY_IDS.NEGLIGENT) {
          mod -= 1;
          notes.push('Negligent (-1)');
        }
      }
    }
  }

  // Genius (#16): +1 whenever monarch leads troops in battle (multiple may combine per Rule 26.4.2)
  const seenGenius = new Set<FactionId>();
  for (const c of engaged) {
    if (c.type === 'monarch' && c.factionId !== 'mercenary' && !seenGenius.has(c.factionId)) {
      if (state.factions[c.factionId]?.personalityCardId === PERSONALITY_IDS.GENIUS) {
        seenGenius.add(c.factionId);
        mod += 1;
        notes.push('Genius Monarch (+1)');
      }
    }
  }

  return { total: mod, notes };
}

export function computePersonalityCombatModifier(
  state: Pick<GameState, 'counters' | 'factions'>,
  engagedCounterIds: readonly string[],
): number {
  return explainPersonalityCombatModifier(state, engagedCounterIds).total;
}
