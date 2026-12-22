import React from 'react';
import type { HexCoord } from '@/engine/types';
import { MINARIA_MAP_CALIBRATION, mapHexCenter, mapHexPolygonPoints } from '@/ui/map-calibration';

/** Outlines where opponents acted and which hexes can be attacked. Never takes clicks. */
export const MapMarkers: React.FC<{
  readonly recapHexes: readonly HexCoord[];
  readonly attackableHexKeys: ReadonlySet<string>;
}> = ({ recapHexes, attackableHexKeys }) => (
  <g className="marker-layer" pointerEvents="none">
    {recapHexes.map((c, idx) => (
      <polygon
        key={`recap-${c.col},${c.row},${idx}`}
        points={mapHexPolygonPoints(c.col, c.row, MINARIA_MAP_CALIBRATION)}
        className="recap-hex"
        data-testid="recap-hex"
      />
    ))}
    {Array.from(attackableHexKeys, (key) => {
      const [col, row] = key.split(',').map(Number);
      const points = mapHexPolygonPoints(col!, row!, MINARIA_MAP_CALIBRATION);
      const center = mapHexCenter(col!, row!, MINARIA_MAP_CALIBRATION);
      return (
        <g key={key} data-testid="attack-marker">
          <polygon points={points} className="attack-halo" />
          <polygon points={points} className="attack-ring" />
          <g transform={`translate(${center.x}, ${center.y - 26})`}>
            <circle r={11} className="attack-badge" />
            <text y={5} textAnchor="middle" className="attack-badge-icon">
              {'⚔\uFE0E'}
            </text>
          </g>
        </g>
      );
    })}
  </g>
);
