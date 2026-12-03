export type PlayerId = string;
export type FactionId =
  | 'hothior'
  | 'mivior'
  | 'muetar'
  | 'shucassam'
  | 'immer'
  | 'pon'
  | 'rombune'
  | 'neuth'
  | 'zorn'
  | 'ghem'
  | 'trolls';

export type CounterId = string;
export type CastleId = string;
export type CardId = string;

export interface HexCoord {
  readonly col: number;
  readonly row: number;
}

export function hexKey(col: number, row: number): string {
  return `${col},${row}`;
}

export function parseHexKey(key: string): HexCoord {
  const parts = key.split(',');
  const col = Number(parts[0]);
  const row = Number(parts[1]);
  if (!Number.isInteger(col) || !Number.isInteger(row)) {
    throw new Error(`Invalid hex key: ${key}`);
  }
  return { col, row };
}

export function sameHex(a: HexCoord, b: HexCoord): boolean {
  return a.col === b.col && a.row === b.row;
}

export const TURN_STAGES = [
  'rollEvents',
  'drawCard',
  'diplomacy',
  'siegeResolution',
  'movement',
  'combat',
] as const;

export type TurnStage = (typeof TURN_STAGES)[number];

export const TURN_STAGE_LABELS: Record<TurnStage, string> = {
  rollEvents: 'A. Random Events',
  drawCard: 'B. Draw Diplomacy Card',
  diplomacy: 'C. Conduct Diplomacy',
  siegeResolution: 'D. Resolve Sieges',
  movement: 'E. Movement',
  combat: 'F. Resolve Combat',
};

export type DomainResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string; readonly ruleRef?: string };

export function ok<T>(value: T): DomainResult<T> {
  return { ok: true, value };
}

export function fail<T = never>(reason: string, ruleRef?: string): DomainResult<T> {
  return ruleRef ? { ok: false, reason, ruleRef } : { ok: false, reason };
}

export interface VpAwardRecord {
  readonly playerId: PlayerId;
  readonly amount: number;
  readonly cause: 'castle_plunder' | 'monarch_kill' | 'monarch_capture' | 'reentry_reset';
  readonly targetId: string;
}

export interface GameLogEntry {
  readonly id: number;
  readonly round: number;
  readonly playerId: PlayerId | null;
  readonly stage: TurnStage | 'setup' | 'gameover';
  readonly message: string;
  readonly ruleRef?: string;
  readonly vpAwards?: readonly VpAwardRecord[];
}
