import type {
  CardId,
  CastleId,
  CounterId,
  FactionId,
  GameLogEntry,
  HexCoord,
  PlayerId,
  TurnStage,
} from './common';
import type { AbilityId, CounterType } from './catalog';

export const STATE_SCHEMA_VERSION = 3 as const;
export const MAX_ROUNDS = 20 as const;

export interface RngState {
  readonly version: 1;
  readonly seed: string;
  readonly s0: number;
  readonly s1: number;
  readonly s2: number;
  readonly s3: number;
  readonly calls: number;
}

export type CounterLocation =
  | { readonly kind: 'hex'; readonly col: number; readonly row: number; readonly insideCastle: boolean }
  | { readonly kind: 'aboardFleet'; readonly fleetId: CounterId }
  | { readonly kind: 'reserve' }
  | { readonly kind: 'eliminated' }
  | { readonly kind: 'prison'; readonly captorPlayerId: PlayerId; readonly castleId: CastleId }
  | { readonly kind: 'castaway'; readonly col: number; readonly row: number }
  | { readonly kind: 'scheduledReturn'; readonly returnRound: number; readonly returnPlayerId: PlayerId };

export interface Counter {
  readonly id: CounterId;
  readonly definitionId: string;
  readonly factionId: FactionId | 'mercenary';
  readonly name: string;
  readonly type: CounterType;
  readonly movementAllowance: number;
  readonly abilities: readonly AbilityId[];
  readonly isMercenary: boolean;
  readonly startingHex: HexCoord | null;
  readonly startingCityId: CastleId | null;
  readonly ownerPlayerId: PlayerId | null;
  readonly location: CounterLocation;
  readonly movementRemaining: number;
  readonly hasMoved: boolean;
  readonly hasAttacked: boolean;
  readonly hasRetreated: boolean;
  /** Moved by a retreat: cannot count in a siege until its owner\'s movement step ends (p. 9). */
  readonly heldFromSiege?: boolean;
  readonly usedLeaderBonus: boolean;
  readonly leaderAssistMonarchId?: CounterId | null;
  readonly transportedThisTurn: boolean;
  readonly madeSiegeAttackThisTurn: boolean;
  readonly sortiedThisTurn?: boolean;
  readonly cannotActUntilRound: number | null;
}

export interface CastleState {
  readonly id: CastleId;
  readonly name: string;
  readonly col: number;
  readonly row: number;
  readonly originalFactionId: FactionId;
  readonly intrinsicDefense: number;
  readonly isRoyal: boolean;
  readonly isPort: boolean;
  readonly plundered: boolean;
  readonly controlledByPlayerId: PlayerId | null;
  readonly occupiedRoyalContestedRound?: number | null;
}

export type FactionStatus = 'player' | 'neutral' | 'allied' | 'confused' | 'eliminated';

export interface FactionState {
  readonly id: FactionId;
  readonly status: FactionStatus;
  readonly controllerPlayerId: PlayerId | null;
  readonly personalityCardId: number | null;
  readonly personalityRevealed: boolean;
  readonly diplomaticPenalties: Readonly<Record<PlayerId, number>>;
  readonly banishedUntilRound: Readonly<Record<PlayerId, number>>;
  readonly permanentlyBanishedPlayerIds: readonly PlayerId[];
  readonly ambassadorRecoveryRound: number | null;
  readonly confusionUntilRound: number | null;
  readonly forcedPeaceUntilRound?: number | null;
  readonly blackmailedByPlayerId: PlayerId | null;
  readonly curedByPlayerId: PlayerId | null;
  readonly deactivationGracePlayerIds?: readonly PlayerId[];
}

export type CpuArchetype = 'aggressive' | 'timid' | 'strategist' | 'friendly';

export interface PlayerState {
  readonly id: PlayerId;
  readonly name: string;
  readonly isCpu: boolean;
  readonly homeFactionId: FactionId;
  readonly hand: readonly CardId[];
  readonly victoryPoints: number;
  readonly eliminated: boolean;
  readonly eliminatedRound?: number | null;
  readonly usedAssassination: boolean;
  readonly duelledPlayerIds: readonly PlayerId[];
  /** Playing style of a CPU opponent. */
  readonly archetype?: CpuArchetype;
  /** Players who have declared an attack or siege against this one. Public knowledge. */
  readonly attackedBy?: readonly PlayerId[];
}

export interface SiegeState {
  readonly castleId: CastleId;
  readonly besiegerPlayerId: PlayerId;
  readonly declaredRound: number;
}

export interface DeclaredAttack {
  readonly id: string;
  readonly attackerPlayerId: PlayerId;
  readonly defenderPlayerId: PlayerId;
  readonly attackerCounterIds: readonly CounterId[];
  readonly targetHex: HexCoord;
  /** Further enemy stacks adjacent to `targetHex`, fought as one stack with it (rulebook p. 14). */
  readonly additionalTargetHexes?: readonly HexCoord[];
  /** Target hexes whose defenders have already had their chance to retreat. */
  readonly retreatOfferedHexKeys?: readonly string[];
  readonly resolved: boolean;
}

export interface LastEventSummary {
  readonly dice: readonly [number, number];
  readonly total: number;
  readonly name: string;
  readonly detail: string;
}

export interface TurnStepState {
  readonly eventRolled: boolean;
  readonly lastEvent: LastEventSummary | null;
  readonly cardDrawn: boolean;
  readonly diplomacyDone: boolean;
  readonly badOmensFactionId: FactionId | null;
  readonly deactivatedFactionIds: readonly FactionId[];
  readonly resolvedSiegeCastleIds: readonly CastleId[];
  readonly sortiedCastleIds?: readonly CastleId[];
  readonly forcedPeaceRolledFactionIds?: readonly FactionId[];
  readonly declarationsClosed: boolean;
  readonly declaredAttacks: readonly DeclaredAttack[];
  readonly attackedHexKeys: readonly string[];
  readonly leaderFateRolledIds: readonly CounterId[];
}

export type PendingDecision =
  | {
      readonly id: string;
      readonly kind: 'zorn_deployment';
      readonly playerId: PlayerId;
      readonly counterIds: readonly CounterId[];
      readonly placedHexes: readonly HexCoord[];
      readonly ruleRef: string;
    }
  | {
      readonly id: string;
      readonly kind: 'event_loss_choice';
      readonly playerId: PlayerId;
      readonly eventName: string;
      readonly eligibleCounterIds: readonly CounterId[];
      readonly ruleRef: string;
    }
  | {
      readonly id: string;
      readonly kind: 'event_replacement_choice';
      readonly playerId: PlayerId;
      readonly eventName: string;
      readonly remainingCount: number;
      readonly allowRegular: boolean;
      readonly allowMercenary: boolean;
      readonly ruleRef: string;
    }
  | {
      readonly id: string;
      readonly kind: 'combat_retreat_choice';
      readonly playerId: PlayerId;
      readonly attackId: string;
      readonly targetHex: HexCoord;
      readonly defenderCounterIds: readonly CounterId[];
      readonly legalDestinations: readonly HexCoord[];
      readonly displacementByDestKey?: Readonly<
        Record<
          string,
          {
            readonly displacedCounterIds: readonly CounterId[];
            readonly displacedTo: HexCoord;
          }
        >
      >;
      readonly ruleRef: string;
    }
  | {
      readonly id: string;
      readonly kind: 'combat_casualty_choice';
      readonly playerId: PlayerId;
      readonly attackId: string;
      readonly side: 'attacker' | 'defender';
      readonly requiredLosses: number;
      readonly eligibleCounterIds: readonly CounterId[];
      readonly targetHex: HexCoord;
      readonly attackerCounterIds: readonly CounterId[];
      readonly defenderPlayerId: PlayerId;
      readonly pendingDefenderLosses: number;
      readonly ruleRef: string;
    }
  | {
      readonly id: string;
      readonly kind: 'combat_advance_choice';
      readonly playerId: PlayerId;
      readonly attackId: string;
      readonly targetHex: HexCoord;
      readonly eligibleCounterIds: readonly CounterId[];
      readonly reliefCastleId?: CastleId;
      readonly ruleRef: string;
    }
  | {
      readonly id: string;
      readonly kind: 'prisoner_capture_choice';
      readonly playerId: PlayerId;
      readonly monarchId: CounterId;
      readonly factionId: FactionId;
      readonly ruleRef: string;
    }
  | {
      readonly id: string;
      readonly kind: 'player_reentry_vote';
      readonly playerId: PlayerId;
      readonly eliminatedPlayerId: PlayerId;
      readonly remainingVoterIds: readonly PlayerId[];
      readonly ruleRef: string;
    };

export interface GameOverSummary {
  readonly reason: 'round_limit_reached' | 'opponents_eliminated' | 'all_players_eliminated';
  readonly finalRound: number;
  readonly rankings: readonly {
    readonly rank: number;
    readonly playerId: PlayerId;
    readonly factionId: FactionId;
    readonly victoryPoints: number;
    readonly eliminated: boolean;
  }[];
  readonly winnerIds: readonly PlayerId[];
}

export interface GameOptions {
  readonly allowPlayerReentry: boolean;
}

export interface GameState {
  readonly schemaVersion: typeof STATE_SCHEMA_VERSION;
  readonly revision: number;
  readonly rng: RngState;
  readonly options?: GameOptions;
  readonly phase: 'setup' | 'playing' | 'gameover';
  readonly round: number;
  readonly roundOrder: readonly PlayerId[];
  readonly turnOrderIndex: number;
  readonly stage: TurnStage;
  readonly turnState: TurnStepState;
  readonly players: Readonly<Record<PlayerId, PlayerState>>;
  readonly playerIds: readonly PlayerId[];
  readonly factions: Readonly<Record<FactionId, FactionState>>;
  readonly counters: Readonly<Record<CounterId, Counter>>;
  readonly castles: Readonly<Record<CastleId, CastleState>>;
  readonly activeSieges: Readonly<Record<CastleId, SiegeState>>;
  readonly diplomacyDeck: readonly CardId[];
  readonly diplomacyDiscard: readonly CardId[];
  readonly unusedPersonalityCardIds: readonly number[];
  readonly pendingDecisions: readonly PendingDecision[];
  readonly log: readonly GameLogEntry[];
  readonly nextLogId: number;
  readonly gameOver: GameOverSummary | null;
}

export interface PlayerConfig {
  readonly id: PlayerId;
  readonly name: string;
  readonly isCpu: boolean;
  readonly homeFactionId?: FactionId;
  readonly archetype?: CpuArchetype;
}

export interface GameSetupConfig {
  readonly seed: string;
  readonly players: readonly PlayerConfig[];
  readonly options?: Partial<GameOptions>;
}

export type DiplomacyFunctionKind = 'activate' | 'deactivate' | 'assassinate' | 'duel';

export type GameAction =
  | { readonly type: 'placeZornUnit'; readonly playerId: PlayerId; readonly col: number; readonly row: number }
  | { readonly type: 'autoPlaceZornUnits'; readonly playerId: PlayerId }
  | { readonly type: 'rollRandomEvent'; readonly playerId: PlayerId }
  | { readonly type: 'resolveEventLoss'; readonly playerId: PlayerId; readonly counterId: CounterId }
  | {
      readonly type: 'resolveEventReplacement';
      readonly playerId: PlayerId;
      readonly choice:
        | { readonly kind: 'regular'; readonly counterId: CounterId }
        | { readonly kind: 'mercenary'; readonly counterId: CounterId; readonly col: number; readonly row: number }
        | { readonly kind: 'skip' };
    }
  | { readonly type: 'drawDiplomacyCard'; readonly playerId: PlayerId }
  | {
      readonly type: 'attemptDiplomacy';
      readonly playerId: PlayerId;
      readonly fn: DiplomacyFunctionKind;
      readonly targetFactionId?: FactionId;
      readonly targetPlayerId?: PlayerId;
      readonly cardId?: CardId;
    }
  | { readonly type: 'skipDiplomacy'; readonly playerId: PlayerId }
  | { readonly type: 'declareSiege'; readonly playerId: PlayerId; readonly castleId: CastleId }
  | { readonly type: 'resolveSiege'; readonly playerId: PlayerId; readonly castleId: CastleId }
  | { readonly type: 'declareSiegeSortie'; readonly playerId: PlayerId; readonly castleId: CastleId }
  | { readonly type: 'attemptForcedPeace'; readonly playerId: PlayerId; readonly targetFactionId: FactionId }
  | { readonly type: 'executePrisoner'; readonly playerId: PlayerId; readonly monarchId: CounterId }
  | { readonly type: 'resolvePrisonerCaptureChoice'; readonly playerId: PlayerId; readonly execute: boolean }
  | { readonly type: 'resolvePlayerReentryVote'; readonly playerId: PlayerId; readonly approve: boolean }
  | {
      readonly type: 'moveCounters';
      readonly playerId: PlayerId;
      readonly counterIds: readonly CounterId[];
      readonly to: HexCoord;
      readonly enterCastle?: boolean;
    }
  | {
      readonly type: 'toggleCastlePosition';
      readonly playerId: PlayerId;
      readonly counterIds: readonly CounterId[];
      readonly insideCastle: boolean;
    }
  | { readonly type: 'embarkCounter'; readonly playerId: PlayerId; readonly counterId: CounterId; readonly fleetId: CounterId }
  | { readonly type: 'debarkCounter'; readonly playerId: PlayerId; readonly counterId: CounterId; readonly to: HexCoord }
  | {
      readonly type: 'declareAttack';
      readonly playerId: PlayerId;
      readonly attackerCounterIds: readonly CounterId[];
      readonly targetHex: HexCoord;
      readonly additionalTargetHexes?: readonly HexCoord[];
    }
  | { readonly type: 'closeAttackDeclarations'; readonly playerId: PlayerId }
  | { readonly type: 'resolveBattle'; readonly playerId: PlayerId; readonly attackId: string }
  | {
      readonly type: 'resolveRetreatChoice';
      readonly playerId: PlayerId;
      readonly attemptRetreat: boolean;
      readonly destination?: HexCoord;
    }
  | {
      readonly type: 'resolveCasualtyChoice';
      readonly playerId: PlayerId;
      readonly counterIds: readonly CounterId[];
    }
  | {
      readonly type: 'resolveAdvanceChoice';
      readonly playerId: PlayerId;
      readonly counterIds: readonly CounterId[];
      readonly enterReliefCastle?: boolean;
      readonly reliefInsideCastle?: boolean;
    }
  | { readonly type: 'advanceStage'; readonly playerId: PlayerId }
  | { readonly type: 'endPlayerTurn'; readonly playerId: PlayerId };

/**
 * Information-safe observation for a specific player (or CPU).
 * Conceals opponent hands, unrevealed monarch personalities, remaining deck order, and PRNG state.
 */
export interface PlayerView {
  readonly viewerPlayerId: PlayerId;
  readonly revision: number;
  readonly options?: GameOptions;
  readonly phase: GameState['phase'];
  readonly round: number;
  readonly roundOrder: readonly PlayerId[];
  readonly activePlayerId: PlayerId | null;
  readonly stage: TurnStage;
  readonly turnState: TurnStepState;
  readonly players: Readonly<
    Record<
      PlayerId,
      Omit<PlayerState, 'hand'> & {
        readonly handCount: number;
        readonly hand: readonly CardId[] | null;
      }
    >
  >;
  readonly playerIds: readonly PlayerId[];
  readonly factions: Readonly<
    Record<
      FactionId,
      Omit<FactionState, 'personalityCardId'> & {
        readonly personalityCardId: number | null;
      }
    >
  >;
  readonly counters: GameState['counters'];
  readonly castles: GameState['castles'];
  readonly activeSieges: GameState['activeSieges'];
  readonly diplomacyDeckCount: number;
  readonly diplomacyDiscard: readonly CardId[];
  readonly pendingDecision: PendingDecision | null;
  readonly log: readonly GameLogEntry[];
  readonly gameOver: GameOverSummary | null;
}

export function createFreshTurnStepState(): TurnStepState {
  return {
    eventRolled: false,
    lastEvent: null,
    cardDrawn: false,
    diplomacyDone: false,
    badOmensFactionId: null,
    deactivatedFactionIds: [],
    resolvedSiegeCastleIds: [],
    sortiedCastleIds: [],
    forcedPeaceRolledFactionIds: [],
    declarationsClosed: false,
    declaredAttacks: [],
    attackedHexKeys: [],
    leaderFateRolledIds: [],
  };
}
