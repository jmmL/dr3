import type { GameLogEntry, HexCoord, PlayerView, ReferenceCatalog } from '@/engine/types';
import { hexesInMessage, humanizeMessage } from './place-names';

export interface RecapItem {
  readonly id: number;
  readonly text: string;
  readonly hexes: readonly HexCoord[];
}

/** Bookkeeping that says nothing about what an opponent actually did. */
const NOISE = /advanced to \w+\.$|ended their turn|closed attack declarations|^Round \d+ begins|drew a diplomacy card|skipped diplomatic action| embarked aboard |— No Event/;

/** Event wording aimed at whoever rolled it, which reads as an order when it was an opponent. */
const INSTRUCTION = /: (Choose one of your|Deploy up to|Bring)[^!]*?\.(?=\s|$)/;

export function buildRecap(
  log: readonly GameLogEntry[],
  fromId: number,
  catalog: ReferenceCatalog,
  castles: PlayerView['castles'],
): RecapItem[] {
  return log
    .filter((entry) => entry.id >= fromId && entry.message && !NOISE.test(entry.message))
    .map((entry) => {
      const hexes = hexesInMessage(catalog, entry.message);
      if (hexes.length === 0) {
        // Sieges name the castle rather than its hex.
        const castle = Object.values(castles).find((c) => entry.message.includes(c.name));
        if (castle && /siege/i.test(entry.message)) hexes.push({ col: castle.col, row: castle.row });
      }
      const text = humanizeMessage(catalog, entry.message.replace(INSTRUCTION, ''));
      return { id: entry.id, text, hexes };
    });
}
