import { useCallback, useMemo, useState } from 'react';
import type React from 'react';
import type { HexCoord, PlayerView, ReferenceCatalog } from '@/engine/types';
import { hexKey } from '@/engine/types';
import { getHex } from '@/engine/map/hex-grid';
import { type MapCalibration, mapHexCenter } from '@/ui/map-calibration';

interface UseBoardKeyboardOptions {
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly cal: MapCalibration;
  readonly selectedHex: HexCoord | null;
  readonly focusHex: HexCoord;
  readonly zoomByStep: (factor: number) => void;
  readonly fitToViewport: () => void;
  readonly panBy: (dx: number, dy: number) => void;
  readonly centerOnMapPoint: (x: number, y: number, targetScale?: number) => void;
  readonly onSelectHex: (coord: HexCoord) => void;
  readonly onHoverHexKey: (key: string | null) => void;
  readonly onToggleGrid: () => void;
  readonly onToggleAudit: () => void;
}

export function useBoardKeyboard({
  view,
  catalog,
  cal,
  selectedHex,
  focusHex,
  zoomByStep,
  fitToViewport,
  panBy,
  centerOnMapPoint,
  onSelectHex,
  onHoverHexKey,
  onToggleGrid,
  onToggleAudit,
}: UseBoardKeyboardOptions) {
  const [cursorHex, setCursorHex] = useState<HexCoord | null>(null);

  const friendlyStackCoords = useMemo(() => {
    const seen = new Set<string>();
    const list: HexCoord[] = [];
    for (const c of Object.values(view.counters)) {
      if (
        c.ownerPlayerId === view.viewerPlayerId &&
        c.location.kind === 'hex' &&
        c.type !== 'ambassador'
      ) {
        const k = hexKey(c.location.col, c.location.row);
        if (!seen.has(k)) {
          seen.add(k);
          list.push({ col: c.location.col, row: c.location.row });
        }
      }
    }
    return list.sort((a, b) => (a.row !== b.row ? a.row - b.row : a.col - b.col));
  }, [view.counters, view.viewerPlayerId]);

  const moveCursor = useCallback(
    (nextCoord: HexCoord, centerCamera = false) => {
      setCursorHex(nextCoord);
      onHoverHexKey(hexKey(nextCoord.col, nextCoord.row));
      if (centerCamera) {
        const pt = mapHexCenter(nextCoord.col, nextCoord.row, cal);
        centerOnMapPoint(pt.x, pt.y);
      }
    },
    [cal, centerOnMapPoint, onHoverHexKey],
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent | KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')
      ) {
        return;
      }

      const origin = cursorHex ?? selectedHex ?? focusHex;
      if (event.shiftKey && event.key.startsWith('Arrow')) {
        event.preventDefault();
        let nextCol = origin.col;
        let nextRow = origin.row;
        if (event.key === 'ArrowLeft') nextCol -= 1;
        else if (event.key === 'ArrowRight') nextCol += 1;
        else if (event.key === 'ArrowUp') nextRow -= 1;
        else if (event.key === 'ArrowDown') nextRow += 1;

        const maxCol = Math.max(0, catalog.map.cols - 1);
        const maxRow = Math.max(0, catalog.map.rows - 1);
        const clampedRow = Math.max(0, Math.min(maxRow, nextRow));
        const clampedCol = Math.max(0, Math.min(maxCol, nextCol));
        if (getHex(catalog.map, clampedCol, clampedRow)) {
          moveCursor({ col: clampedCol, row: clampedRow }, true);
        } else if (getHex(catalog.map, clampedCol - 1, clampedRow)) {
          moveCursor({ col: clampedCol - 1, row: clampedRow }, true);
        }
        return;
      }

      const viewportFocused =
        target?.getAttribute('data-testid') === 'board-viewport';

      if ((event.key === 'Enter' || event.key === ' ') && viewportFocused) {
        event.preventDefault();
        const activeHex = cursorHex ?? selectedHex ?? focusHex;
        setCursorHex(activeHex);
        onSelectHex(activeHex);
        return;
      }

      if ((event.key === 'n' || event.key === 'N' || event.key === 'p' || event.key === 'P') && friendlyStackCoords.length > 0) {
        event.preventDefault();
        const curIdx = friendlyStackCoords.findIndex(
          (c) => c.col === origin.col && c.row === origin.row,
        );
        const step = event.key === 'p' || event.key === 'P' ? -1 : 1;
        const nextIdx =
          curIdx === -1
            ? 0
            : (curIdx + step + friendlyStackCoords.length) % friendlyStackCoords.length;
        moveCursor(friendlyStackCoords[nextIdx]!, true);
        return;
      }

      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        zoomByStep(1.22);
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        zoomByStep(1 / 1.22);
      } else if (event.key === '0') {
        event.preventDefault();
        fitToViewport();
      } else if (event.key === 'g' || event.key === 'G') {
        onToggleGrid();
      } else if (event.key === 'a' || event.key === 'A') {
        onToggleAudit();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        panBy(90, 0);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        panBy(-90, 0);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        panBy(0, 90);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        panBy(0, -90);
      }
    },
    [
      catalog.map,
      cursorHex,
      fitToViewport,
      focusHex,
      friendlyStackCoords,
      moveCursor,
      onSelectHex,
      onToggleAudit,
      onToggleGrid,
      panBy,
      selectedHex,
      zoomByStep,
    ],
  );

  return {
    cursorHex,
    setCursorHex,
    handleKeyDown,
  };
}
