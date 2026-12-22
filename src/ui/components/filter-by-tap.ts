import type { CounterId, HexCoord, PlayerView } from '@/engine/types';

/** Narrows a unit list to the tapped hex when that hex holds any of them. */
export function filterByTap(
  ids: readonly CounterId[],
  view: PlayerView,
  tapped: HexCoord | null,
): readonly CounterId[] {
  const here = ids.filter((id) => {
    const loc = view.counters[id]?.location;
    return loc?.kind === 'hex' && loc.col === tapped?.col && loc.row === tapped.row;
  });
  return here.length > 0 ? here : ids;
}
