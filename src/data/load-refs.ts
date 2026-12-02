import hexmapRaw from '../../docs/refs/hexmap.json';
import factionsRaw from '../../docs/refs/factions.json';
import startingUnitsRaw from '../../docs/refs/starting_units.json';
import abilitiesRaw from '../../docs/refs/abilities.json';
import personalityCardsRaw from '../../docs/refs/personality_cards.json';

import type {
  AbilityDefinition,
  AbilityId,
  CityDefinition,
  CounterType,
  DiplomacyCard,
  DiplomacyPloyKind,
  FactionDefinition,
  FactionId,
  FactionRace,
  HexData,
  HexMap,
  PersonalityCard,
  ReferenceCatalog,
  TerrainFeature,
  UnitDefinition,
} from '@/engine/types';
import { hexKey } from '@/engine/types';

interface RawHex {
  c: number;
  r: number;
  t?: string | string[];
  n?: string;
  k?: string;
  cid?: string;
  i?: number;
}

interface RawHexMapFile {
  map: {
    cols: number;
    rows: number;
    hexes: RawHex[];
  };
}

interface RawCity {
  n: string;
  id: string;
  p: [number, number];
  a?: number;
  sf?: number;
  cap?: boolean;
}

interface RawFaction {
  id: string;
  n: string;
  r: string;
  c: string;
  coa: string;
  cities: RawCity[];
  msl?: [number, number];
}

interface RawFactionsFile {
  f: RawFaction[];
}

interface RawUnit {
  id: string;
  n: string;
  t: string;
  c: number;
  mp: number;
  h?: [number, number];
  cid?: string;
  a?: string[];
  dep?: {
    type?: string;
  };
}

interface RawStartingUnitsEntry {
  f: string;
  u: RawUnit[];
}

interface RawAbilitiesFile {
  a: Array<{ id: string; n: string; refs?: string[] }>;
}

interface RawPersonalityCard {
  id: number;
  n: string;
  d: string;
}

/**
 * Exact 32-card Basic Game Diplomacy Deck per DR3 Rule 13.2 / 13.3.1.
 * Special Mercenary cards (13 cards) are excluded in Basic Game (Rule 3.1.2).
 */
const BASIC_DIPLOMACY_SPECS: ReadonlyArray<{
  readonly kind: DiplomacyPloyKind;
  readonly name: string;
  readonly bonus: 1 | 2 | 3;
  readonly count: number;
}> = [
  { kind: 'long_orations', name: 'Long Orations', bonus: 1, count: 3 },
  { kind: 'long_orations', name: 'Long Orations', bonus: 2, count: 2 },
  { kind: 'bribes', name: 'Bribes', bonus: 1, count: 3 },
  { kind: 'bribes', name: 'Bribes', bonus: 2, count: 2 },
  { kind: 'crass_bribes', name: 'Crass Bribes', bonus: 2, count: 3 },
  { kind: 'threats', name: 'Threats', bonus: 1, count: 2 },
  { kind: 'threats', name: 'Threats', bonus: 2, count: 2 },
  { kind: 'marriages', name: 'Marriages', bonus: 1, count: 3 },
  { kind: 'marriages', name: 'Marriage', bonus: 2, count: 1 },
  { kind: 'blackmail', name: 'Blackmail', bonus: 2, count: 2 },
  { kind: 'blackmail', name: 'Blackmail', bonus: 3, count: 1 },
  { kind: 'white_magic', name: 'White Magic', bonus: 1, count: 2 },
  { kind: 'white_magic', name: 'White Magic', bonus: 2, count: 2 },
  { kind: 'black_magic', name: 'Black Magic', bonus: 2, count: 3 },
  { kind: 'black_magic', name: 'Black Magic', bonus: 3, count: 1 },
];

function buildBasicDiplomacyDeck(): DiplomacyCard[] {
  const cards: DiplomacyCard[] = [];
  for (const spec of BASIC_DIPLOMACY_SPECS) {
    for (let i = 1; i <= spec.count; i += 1) {
      cards.push({
        id: `${spec.kind}_${spec.bonus}_${i}`,
        kind: spec.kind,
        name: `${spec.name} (+${spec.bonus})`,
        bonus: spec.bonus,
      });
    }
  }
  return cards;
}

function loadHexMap(): HexMap {
  const raw = hexmapRaw as unknown as RawHexMapFile;
  const hexes = new Map<string, HexData>();
  const hexList: HexData[] = [];

  for (const entry of raw.map.hexes) {
    const rawT = entry.t;
    const terrains: TerrainFeature[] =
      rawT === undefined
        ? ['clear']
        : Array.isArray(rawT)
          ? (rawT as TerrainFeature[])
          : [rawT as TerrainFeature];

    const hex: HexData = {
      col: entry.c,
      row: entry.r,
      terrains,
      ...(entry.n !== undefined ? { name: entry.n } : {}),
      ...(entry.k !== undefined ? { kingdom: entry.k as FactionId } : {}),
      ...(entry.cid !== undefined ? { cityId: entry.cid } : {}),
      ...(entry.i !== undefined ? { intrinsicDefense: entry.i } : {}),
    };

    hexes.set(hexKey(hex.col, hex.row), hex);
    hexList.push(hex);
  }

  return {
    cols: raw.map.cols,
    rows: raw.map.rows,
    hexes,
    hexList,
  };
}

function loadFactions(): {
  factions: Map<FactionId, FactionDefinition>;
  factionOrder: FactionId[];
} {
  const raw = factionsRaw as unknown as RawFactionsFile;
  const factions = new Map<FactionId, FactionDefinition>();
  const factionOrder: FactionId[] = [];

  for (const f of raw.f) {
    const id = f.id as FactionId;
    const cities: CityDefinition[] = f.cities.map((c) => ({
      id: c.id,
      name: c.n,
      coord: { col: c.p[0], row: c.p[1] },
      startingArmies: c.a ?? 0,
      startingFleets: c.sf ?? 0,
      isCapital: Boolean(c.cap),
    }));
    const capital = cities.find((c) => c.isCapital) ?? cities[0];
    if (!capital) {
      throw new Error(`Faction ${id} has no cities defined`);
    }
    const monarchStartCoord = f.msl
      ? { col: f.msl[0], row: f.msl[1] }
      : capital.coord;

    const race = f.r as FactionRace;
    factions.set(id, {
      id,
      name: f.n,
      race,
      isHuman: race === 'human',
      color: f.c,
      coatOfArms: f.coa,
      cities,
      capitalId: capital.id,
      capitalCoord: capital.coord,
      monarchStartCoord,
    });
    factionOrder.push(id);
  }

  return { factions, factionOrder };
}

function loadUnitDefinitions(): {
  unitDefinitions: UnitDefinition[];
  unitDefinitionsByFaction: Map<FactionId, UnitDefinition[]>;
} {
  const raw = startingUnitsRaw as unknown as RawStartingUnitsEntry[];
  const unitDefinitions: UnitDefinition[] = [];
  const unitDefinitionsByFaction = new Map<FactionId, UnitDefinition[]>();

  for (const factionEntry of raw) {
    const factionId = factionEntry.f as FactionId;
    const defs: UnitDefinition[] = factionEntry.u.map((u) => ({
      id: u.id,
      factionId,
      name: u.n,
      type: u.t as CounterType,
      count: u.c,
      movementAllowance: u.mp,
      startHex: u.h ? { col: u.h[0], row: u.h[1] } : null,
      cityId: u.cid ?? null,
      abilities: (u.a ?? []) as AbilityId[],
      isScatteredNithmere: u.dep?.type === 'scattered',
    }));
    unitDefinitions.push(...defs);
    unitDefinitionsByFaction.set(factionId, defs);
  }

  return { unitDefinitions, unitDefinitionsByFaction };
}

function loadAbilities(): Map<AbilityId, AbilityDefinition> {
  const raw = abilitiesRaw as unknown as RawAbilitiesFile;
  const map = new Map<AbilityId, AbilityDefinition>();
  for (const a of raw.a) {
    const id = a.id as AbilityId;
    map.set(id, {
      id,
      name: a.n,
      ruleRefs: a.refs ?? [],
    });
  }
  return map;
}

function loadPersonalities(): {
  personalityCards: PersonalityCard[];
  personalityById: Map<number, PersonalityCard>;
} {
  const raw = personalityCardsRaw as unknown as RawPersonalityCard[];
  const personalityCards: PersonalityCard[] = raw.map((p) => ({
    id: p.id,
    name: p.n,
    description: p.d,
  }));
  const personalityById = new Map<number, PersonalityCard>();
  for (const card of personalityCards) {
    personalityById.set(card.id, card);
  }
  return { personalityCards, personalityById };
}

let cachedCatalog: ReferenceCatalog | null = null;

export function loadReferenceCatalog(): ReferenceCatalog {
  if (cachedCatalog) {
    return cachedCatalog;
  }

  const map = loadHexMap();
  const { factions, factionOrder } = loadFactions();
  const { unitDefinitions, unitDefinitionsByFaction } = loadUnitDefinitions();
  const abilities = loadAbilities();
  const { personalityCards, personalityById } = loadPersonalities();
  const diplomacyCards = buildBasicDiplomacyDeck();
  const diplomacyById = new Map<string, DiplomacyCard>();
  for (const card of diplomacyCards) {
    diplomacyById.set(card.id, card);
  }

  cachedCatalog = {
    map,
    factions,
    factionOrder,
    unitDefinitions,
    unitDefinitionsByFaction,
    abilities,
    personalityCards,
    personalityById,
    diplomacyCards,
    diplomacyById,
  };

  return cachedCatalog;
}
