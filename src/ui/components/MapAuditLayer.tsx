import React from 'react';
import type { HexCoord, HexData } from '@/engine/types';
import type { MapEdgeAuditReport } from '@/engine/map/terrain';
import { type MapCalibration, mapHexSharedEdge } from '@/ui/map-calibration';

const TERRAIN_SHORT: Record<string, string> = {
  clear: 'CLR',
  forest: 'FOR',
  hill: 'HIL',
  mountain: 'MTN',
  mountain_pass: 'PAS',
  swamp: 'SWP',
  minor_river: 'RIV',
  major_river: 'MRV',
  seashore: 'SEA',
  lakeshore: 'LAK',
  port: 'PRT',
  castle: 'CAS',
  royal: 'ROY',
  sea: 'WTR',
  lake: 'LKW',
  scenic: 'SCN',
};

export interface AuditGeometry {
  readonly report: MapEdgeAuditReport;
  readonly blockedWaterLines: ReadonlyArray<{ x1: number; y1: number; x2: number; y2: number }>;
  readonly blockedFleetLandLines: ReadonlyArray<{ x1: number; y1: number; x2: number; y2: number }>;
  readonly landWaterLines: ReadonlyArray<{ x1: number; y1: number; x2: number; y2: number }>;
  readonly majorRiverLines: ReadonlyArray<{ x1: number; y1: number; x2: number; y2: number }>;
}

export function buildAuditGeometry(
  report: MapEdgeAuditReport,
  cal: MapCalibration,
): AuditGeometry {
  const mapEdge = (entry: { from: HexCoord; to: HexCoord }) =>
    mapHexSharedEdge(entry.from, entry.to, cal);
  return {
    report,
    blockedWaterLines: report.blockedCoastalWaterEdges
      .map(mapEdge)
      .filter((l): l is NonNullable<typeof l> => l !== null),
    blockedFleetLandLines: report.blockedFleetLandEdges
      .map(mapEdge)
      .filter((l): l is NonNullable<typeof l> => l !== null),
    landWaterLines: report.landWaterBoundaryEdges
      .map(mapEdge)
      .filter((l): l is NonNullable<typeof l> => l !== null),
    majorRiverLines: report.majorRiverEdges
      .map(mapEdge)
      .filter((l): l is NonNullable<typeof l> => l !== null),
  };
}

interface MapAuditSvgLayerProps {
  readonly auditGeometry: AuditGeometry;
  readonly hexPolygons: ReadonlyArray<{
    readonly hex: HexData;
    readonly key: string;
    readonly points: string;
    readonly center: { readonly x: number; readonly y: number };
  }>;
  readonly showAuditLabels: boolean;
}

export const MapAuditSvgLayer: React.FC<MapAuditSvgLayerProps> = ({
  auditGeometry,
  hexPolygons,
  showAuditLabels,
}) => (
  <g className="audit-layer" data-testid="map-audit-overlay">
    {hexPolygons.map(({ key, points }) => (
      <polygon
        key={`aud-g-${key}`}
        points={points}
        fill="none"
        stroke="rgba(255, 255, 255, 0.22)"
        strokeWidth={0.75}
      />
    ))}
    {auditGeometry.landWaterLines.map((ln, idx) => (
      <line
        key={`aud-lw-${idx}`}
        x1={ln.x1}
        y1={ln.y1}
        x2={ln.x2}
        y2={ln.y2}
        stroke="#f87171"
        strokeWidth={2.5}
        strokeLinecap="round"
        opacity={0.82}
        data-audit-edge="land-water"
      />
    ))}
    {auditGeometry.blockedWaterLines.map((ln, idx) => (
      <line
        key={`aud-bw-${idx}`}
        x1={ln.x1}
        y1={ln.y1}
        x2={ln.x2}
        y2={ln.y2}
        stroke="#ef4444"
        strokeWidth={5.2}
        strokeLinecap="round"
        data-audit-edge="blocked-water"
      />
    ))}
    {auditGeometry.blockedFleetLandLines.map((ln, idx) => (
      <line
        key={`aud-bfl-${idx}`}
        x1={ln.x1}
        y1={ln.y1}
        x2={ln.x2}
        y2={ln.y2}
        stroke="#f59e0b"
        strokeWidth={3.2}
        strokeDasharray="4 4"
        strokeLinecap="round"
        data-audit-edge="blocked-fleet-land"
      />
    ))}
    {auditGeometry.majorRiverLines.map((ln, idx) => (
      <line
        key={`aud-mr-${idx}`}
        x1={ln.x1}
        y1={ln.y1}
        x2={ln.x2}
        y2={ln.y2}
        stroke="#38bdf8"
        strokeWidth={4.4}
        strokeLinecap="round"
        data-audit-edge="major-river"
      />
    ))}
    {showAuditLabels &&
      hexPolygons.map(({ hex, key, center }) => {
        const tCodes = hex.terrains
          .filter((t) => t !== 'clear' && t !== 'scenic')
          .map((t) => TERRAIN_SHORT[t] ?? t.slice(0, 3).toUpperCase());
        const labelTop = tCodes.length > 0 ? tCodes.slice(0, 2).join('/') : 'CLR';
        const kTag = hex.kingdom ? hex.kingdom.slice(0, 3).toUpperCase() : '';
        return (
          <g
            key={`aud-lbl-${key}`}
            transform={`translate(${center.x}, ${center.y})`}
            className="audit-label"
          >
            <text y={-2} textAnchor="middle" fontSize={6.5} fontWeight={700}>
              {labelTop}
            </text>
            <text y={6} textAnchor="middle" fontSize={6} fontWeight={600}>
              {kTag ? `${kTag} ` : ''}
              {hex.col},{hex.row}
            </text>
          </g>
        );
      })}
  </g>
);

interface MapAuditLegendProps {
  readonly report: MapEdgeAuditReport;
  readonly showAuditLabels: boolean;
  readonly onToggleLabels: (checked: boolean) => void;
}

export const MapAuditLegend: React.FC<MapAuditLegendProps> = ({
  report,
  showAuditLabels,
  onToggleLabels,
}) => (
  <div className="audit-legend" data-testid="map-audit-legend">
    <div className="audit-legend-title">Map Edge &amp; Terrain Audit</div>
    <div className="audit-legend-row">
      <span className="audit-swatch audit-swatch--red" />
      <span>
        Blocked Water ({report.stats.blockedCoastalWaterCount} coastal,{' '}
        {report.stats.landWaterBoundaryCount} shore · {report.stats.blockedFleetLandCount} fleet-land)
      </span>
    </div>
    <div className="audit-legend-row">
      <span className="audit-swatch audit-swatch--blue" />
      <span>Major River Crossings ({report.stats.majorRiverCount})</span>
    </div>
    <div className="audit-legend-meta num">
      {report.stats.totalHexes} hexes · {report.stats.castleHexes} castles ·{' '}
      {report.stats.totalEdges} edges
    </div>
    <label className="audit-legend-check">
      <input
        type="checkbox"
        checked={showAuditLabels}
        onChange={(e) => onToggleLabels(e.target.checked)}
      />
      <span>Terrain &amp; kingdom labels</span>
    </label>
  </div>
);
