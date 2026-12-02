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
  readonly ambassadorRecoveryRound: number | null;
}

export interface PlayerState {
  readonly id: PlayerId;
  readonly name: string;
  readonly isCpu: boolean;
  readonly homeFactionId: FactionId;
  readonly hand: readonly CardId[];
  readonly victoryPoints: number;
  readonly eliminated: boolean;
  readonly usedAssassination: boolean;
}

export type PendingDecision = {
  readonly id: string;
  readonly kind: 'zorn_deployment';
  readonly playerId: PlayerId;
  readonly counterIds: readonly CounterId[];
  readonly placedHexes: readonly HexCoord[];
  readonly ruleRef: string;
};

export interface GameOverSummary {
  readonly reason: 'round_limit_reached' | 'all_players_eliminated';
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

export interface GameState {
  readonly schemaVersion: typeof STATE_SCHEMA_VERSION;
  readonly revision: number;
  readonly rng: RngState;
  readonly phase: 'setup' | 'playing' | 'gameover';
  readonly round: number;
  readonly roundOrder: readonly PlayerId[];
  readonly turnOrderIndex: number;
  readonly stage: TurnStage;
  readonly players: Readonly<Record<PlayerId, PlayerState>>;
  readonly playerIds: readonly PlayerId[];
  readonly factions: Readonly<Record<FactionId, FactionState>>;
  readonly counters: Readonly<Record<CounterId, Counter>>;
  readonly castles: Readonly<Record<CastleId, CastleState>>;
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
}

export interface GameSetupConfig {
  readonly seed: string;
  readonly players: readonly PlayerConfig[];
}

export type GameAction =
  | { readonly type: 'placeZornUnit'; readonly playerId: PlayerId; readonly col: number; readonly row: number }
  | { readonly type: 'autoPlaceZornUnits'; readonly playerId: PlayerId }
  | { readonly type: 'advanceStage'; readonly playerId: PlayerId }
  | { readonly type: 'endPlayerTurn'; readonly playerId: PlayerId };

/**
 * Information-safe observation for a specific player (or CPU).
 * Conceals opponent hands, unrevealed monarch personalities, remaining deck order, and PRNG state.
 */
export interface PlayerView {
  readonly viewerPlayerId: PlayerId;
  readonly revision: number;
  readonly phase: GameState['phase'];
  readonly round: number;
  readonly roundOrder: readonly PlayerId[];
  readonly activePlayerId: PlayerId | null;
  readonly stage: TurnStage;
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
  readonly diplomacyDeckCount: number;
  readonly diplomacyDiscard: readonly CardId[];
  readonly pendingDecision: PendingDecision | null;
  readonly log: readonly GameLogEntry[];
  readonly gameOver: GameOverSummary | null;
}
