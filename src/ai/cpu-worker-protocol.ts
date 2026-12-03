import type { GameAction, PlayerView } from '@/engine/types';

export interface CpuWorkerRequest {
  readonly requestId: number;
  readonly view: PlayerView;
  readonly legalActions: readonly GameAction[];
}

export interface CpuWorkerResponse {
  readonly requestId: number;
  readonly action: GameAction | null;
  readonly error?: string;
}
