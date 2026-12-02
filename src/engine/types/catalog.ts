import type { CastleId, FactionId, HexCoord } from './common';

export type TerrainFeature =
  | 'clear'
  | 'forest'
  | 'hill'
  | 'mountain'
  | 'mountain_pass'
  | 'swamp'
  | 'sea'
  | 'seashore'
  | 'lake'
  | 'lakeshore'
  | 'minor_river'
  | 'major_river'
  | 'castle'
  | 'port'
  | 'royal'
  | 'scenic'
  | 'ancient_battlefield';

export interface HexData {
  readonly col: number;
  readonly row: number;
  readonly terrains: readonly TerrainFeature[];
  readonly name?: string;
  readonly kingdom?: FactionId;
  readonly cityId?: CastleId;
  readonly intrinsicDefense?: number;
}

export interface HexMap {
  readonly cols: number;
  readonly rows: number;
  readonly hexes: ReadonlyMap<string, HexData>;
  readonly hexList: readonly HexData[];
}

export type FactionRace = 'human' | 'elves' | 'goblins' | 'dwarves' | 'trolls';

export interface CityDefinition {
  readonly id: CastleId;
  readonly name: string;
  readonly coord: HexCoord;
  readonly startingArmies: number;
  readonly startingFleets: number;
  readonly isCapital: boolean;
}

export interface FactionDefinition {
  readonly id: FactionId;
  readonly name: string;
  readonly race: FactionRace;
  readonly isHuman: boolean;
  readonly color: string;
  readonly coatOfArms: string;
  readonly cities: readonly CityDefinition[];
  readonly capitalId: CastleId;
  readonly capitalCoord: HexCoord;
  readonly monarchStartCoord: HexCoord;
}

export type CounterType = 'monarch' | 'ambassador' | 'army' | 'fleet';

export type AbilityId = 'forest_walking' | 'mountaineer' | 'diplomatic' | 'flying';

export interface AbilityDefinition {
  readonly id: AbilityId;
  readonly name: string;
  readonly ruleRefs: readonly string[];
}

export interface UnitDefinition {
  readonly id: string;
  readonly factionId: FactionId;
  readonly name: string;
  readonly type: CounterType;
  readonly count: number;
  readonly movementAllowance: number;
  readonly startHex: HexCoord | null;
  readonly cityId: CastleId | null;
  readonly abilities: readonly AbilityId[];
  readonly isScatteredNithmere: boolean;
}

export interface PersonalityCard {
  readonly id: number;
  readonly name: string;
  readonly description: string;
}

export type DiplomacyPloyKind =
  | 'long_orations'
  | 'bribes'
  | 'crass_bribes'
  | 'threats'
  | 'marriages'
  | 'blackmail'
  | 'white_magic'
  | 'black_magic';

export interface DiplomacyCard {
  readonly id: string;
  readonly kind: DiplomacyPloyKind;
  readonly name: string;
  readonly bonus: 1 | 2 | 3;
}

export interface ReferenceCatalog {
  readonly map: HexMap;
  readonly factions: ReadonlyMap<FactionId, FactionDefinition>;
  readonly factionOrder: readonly FactionId[];
  readonly unitDefinitions: readonly UnitDefinition[];
  readonly unitDefinitionsByFaction: ReadonlyMap<FactionId, readonly UnitDefinition[]>;
  readonly abilities: ReadonlyMap<AbilityId, AbilityDefinition>;
  readonly personalityCards: readonly PersonalityCard[];
  readonly personalityById: ReadonlyMap<number, PersonalityCard>;
  readonly diplomacyCards: readonly DiplomacyCard[];
  readonly diplomacyById: ReadonlyMap<string, DiplomacyCard>;
}
