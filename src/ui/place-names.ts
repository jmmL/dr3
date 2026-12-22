import { getHex, getNeighborCoords } from '@/engine/map/hex-grid';
import type { Counter, PlayerView, ReferenceCatalog } from '@/engine/types';
import { rowIndexToLabel } from './map-calibration';

export function gridLabel(col: number, row: number): string {
  return `${rowIndexToLabel(row)}${col + 1}`;
}

/** A hex as a player would say it: its printed name, else a named neighbour, plus its grid label. */
export function describeHex(catalog: ReferenceCatalog, col: number, row: number): string {
  const hex = getHex(catalog.map, col, row);
  const label = gridLabel(col, row);
  if (hex?.name) return `${hex.name} (${label})`;
  for (const nb of getNeighborCoords(catalog.map, col, row)) {
    const name = getHex(catalog.map, nb.col, nb.row)?.name;
    if (name) return `near ${name} (${label})`;
  }
  const kingdom = hex?.kingdom ? catalog.factions.get(hex.kingdom)?.name : undefined;
  return kingdom ? `${kingdom} (${label})` : label;
}

export function describeUnitPlace(
  catalog: ReferenceCatalog,
  counters: PlayerView['counters'],
  unit: Counter,
): string | null {
  const loc = unit.location;
  if (loc.kind === 'hex') return describeHex(catalog, loc.col, loc.row);
  if (loc.kind === 'aboardFleet') return `aboard ${counters[loc.fleetId]?.name ?? 'a fleet'}`;
  return null;
}

const COORD = /\((\d+), ?(\d+)\)/g;

/** Swaps the engine's raw "(col, row)" pairs in a log message for place names. */
export function humanizeMessage(catalog: ReferenceCatalog, message: string): string {
  return message.replace(COORD, (raw, col: string, row: string) =>
    getHex(catalog.map, Number(col), Number(row))
      ? describeHex(catalog, Number(col), Number(row))
      : raw,
  );
}

export function hexesInMessage(
  catalog: ReferenceCatalog,
  message: string,
): Array<{ readonly col: number; readonly row: number }> {
  return Array.from(message.matchAll(COORD), (m) => ({ col: Number(m[1]), row: Number(m[2]) }))
    .filter((c) => getHex(catalog.map, c.col, c.row));
}
