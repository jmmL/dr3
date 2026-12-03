import type { FactionId, ReferenceCatalog } from '@/engine/types';

export type FactionShapeKind = 'shield' | 'diamond' | 'circle' | 'triangle' | 'hex' | 'star';

export interface FactionBadgeMeta {
  readonly code: string;
  readonly name: string;
  readonly color: string;
  readonly shape: FactionShapeKind;
}

const FACTION_CODES: Readonly<Record<string, { readonly code: string; readonly shape: FactionShapeKind }>> = {
  hothior: { code: 'HO', shape: 'shield' },
  mivior: { code: 'MI', shape: 'diamond' },
  muetar: { code: 'MU', shape: 'triangle' },
  shucassam: { code: 'SH', shape: 'circle' },
  pon: { code: 'PO', shape: 'hex' },
  rombune: { code: 'RO', shape: 'star' },
  neuth: { code: 'NE', shape: 'triangle' },
  ghem: { code: 'GH', shape: 'hex' },
  zorn: { code: 'ZO', shape: 'diamond' },
  trolls: { code: 'TR', shape: 'star' },
  immer: { code: 'IM', shape: 'circle' },
  mercenary: { code: 'MC', shape: 'diamond' },
};

export function isLightHexColor(hex: string): boolean {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b > 148;
}

export function getFactionBadgeMeta(
  factionId: FactionId | 'mercenary' | string,
  catalog: ReferenceCatalog,
): FactionBadgeMeta {
  if (factionId === 'mercenary') {
    return {
      code: 'MC',
      name: 'Mercenaries',
      color: '#c8a24b',
      shape: 'diamond',
    };
  }
  const def = catalog.factions.get(factionId as FactionId);
  const entry = FACTION_CODES[factionId];
  return {
    code: entry?.code ?? factionId.slice(0, 2).toUpperCase(),
    name: def?.name ?? factionId,
    color: def?.color ?? '#94a3b8',
    shape: entry?.shape ?? 'shield',
  };
}
