import React, { useEffect, useMemo, useState } from 'react';
import type { Counter, HexCoord, PlayerView, ReferenceCatalog } from '@/engine/types';
import { hexKey } from '@/engine/types';
import type { ReachableDestination } from '@/engine/map/pathfinding';
import { getHex } from '@/engine/map/hex-grid';
import { computeMapEdgeAudit } from '@/engine/map/terrain';
import { getAttackTargetHexes } from '@/engine/rules/combat';
import {
  MINARIA_MAP_CALIBRATION,
  mapHexCenter,
  mapHexPolygonPoints,
} from '@/ui/map-calibration';
import { computeViewportInsets, useMapCamera } from '@/ui/useMapCamera';
import { useBoardKeyboard } from '@/ui/useBoardKeyboard';
import { CounterChitLayer } from './CounterChitLayer';
import { MapAuditLegend, MapAuditSvgLayer, buildAuditGeometry } from './MapAuditLayer';
import { MapCanvasLayer, useDevicePixelRatio } from './MapCanvasLayer';
import { MapMarkers } from './MapMarkers';
import { MapToolbar } from './MapToolbar';

interface HexBoardProps {
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly selectedHex: HexCoord | null;
  readonly focusHex: HexCoord;
  readonly drawerOpen: boolean;
  readonly reachableDestinations: ReadonlyMap<string, ReachableDestination>;
  readonly highlightedHexCosts: ReadonlyMap<string, number | null>;
  readonly attackableHexKeys: ReadonlySet<string>;
  readonly previewDestination?: ReachableDestination | null;
  /** Where opponents acted since the last turn. */
  readonly recapHexes: readonly HexCoord[];
  /** A new object each time the player asks to see a hex. */
  readonly focusRequest: HexCoord | null;
  readonly devTools: boolean;
  readonly onSelectHex: (coord: HexCoord, options?: { readonly preview?: boolean }) => void;
  readonly onHoverHexKey?: (key: string | null) => void;
}

export const HexBoard: React.FC<HexBoardProps> = ({
  view,
  catalog,
  selectedHex,
  focusHex,
  drawerOpen,
  reachableDestinations,
  highlightedHexCosts,
  attackableHexKeys,
  previewDestination,
  recapHexes,
  focusRequest,
  devTools,
  onSelectHex,
  onHoverHexKey,
}) => {
  const pointerTypeRef = React.useRef('mouse');
  const cal = MINARIA_MAP_CALIBRATION;
  const [showGrid, setShowGrid] = useState(false);
  const [showAudit, setShowAudit] = useState(false);
  const [showAuditLabels, setShowAuditLabels] = useState(true);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  useEffect(() => {
    onHoverHexKey?.(hoveredKey);
  }, [hoveredKey, onHoverHexKey]);

  const initialFocusPoint = useMemo(
    () => mapHexCenter(focusHex.col, focusHex.row, cal),
    [focusHex.col, focusHex.row, cal],
  );
  const cam = useMapCamera({
    imageWidth: cal.imageWidth,
    imageHeight: cal.imageHeight,
    initialFocusPoint,
    ...computeViewportInsets(drawerOpen),
  });

  // Re-frame camera cleanly when starting a new game, switching faction, or loading a scenario
  const viewerHomeFactionId = view.players[view.viewerPlayerId]?.homeFactionId ?? null;
  const lastCampaignKeyRef = React.useRef<string | null>(null);
  useEffect(() => {
    const campaignKey = `${viewerHomeFactionId}:${view.phase === 'setup' ? 'setup' : 'play'}:${view.revision === 0 ? `${focusHex.col},${focusHex.row}` : 'active'}`;
    if (lastCampaignKeyRef.current === null) {
      lastCampaignKeyRef.current = campaignKey;
      return;
    }
    if (view.revision === 0 && lastCampaignKeyRef.current !== campaignKey) {
      lastCampaignKeyRef.current = campaignKey;
      const pt = mapHexCenter(focusHex.col, focusHex.row, cal);
      cam.centerOnMapPoint(pt.x, pt.y, 1.25);
    } else if (view.revision > 0) {
      lastCampaignKeyRef.current = campaignKey;
    }
  }, [viewerHomeFactionId, view.phase, view.revision, focusHex.col, focusHex.row, cal, cam]);

  const centerRef = React.useRef(cam.centerOnMapPoint);
  centerRef.current = cam.centerOnMapPoint;
  useEffect(() => {
    if (!focusRequest) return;
    const pt = mapHexCenter(focusRequest.col, focusRequest.row, cal);
    centerRef.current(pt.x, pt.y, 1.8);
  }, [focusRequest, cal]);

  const boardKeyboard = useBoardKeyboard({
    view,
    catalog,
    cal,
    selectedHex,
    focusHex,
    zoomByStep: cam.zoomByStep,
    fitToViewport: cam.fitToViewport,
    panBy: cam.panBy,
    centerOnMapPoint: cam.centerOnMapPoint,
    onSelectHex,
    onHoverHexKey: (k) => onHoverHexKey?.(k),
    onToggleGrid: () => setShowGrid((v) => !v),
    onToggleAudit: () => setShowAudit((v) => !v),
  });

  useEffect(() => {
    window.addEventListener('keydown', boardKeyboard.handleKeyDown);
    return () => window.removeEventListener('keydown', boardKeyboard.handleKeyDown);
  }, [boardKeyboard.handleKeyDown]);

  const cursorPoints = useMemo(
    () =>
      boardKeyboard.cursorHex
        ? mapHexPolygonPoints(boardKeyboard.cursorHex.col, boardKeyboard.cursorHex.row, cal)
        : null,
    [boardKeyboard.cursorHex, cal],
  );

  const auditGeometry = useMemo(() => {
    if (!showAudit) return null;
    return buildAuditGeometry(computeMapEdgeAudit(catalog.map), cal);
  }, [showAudit, catalog.map, cal]);

  const stacksByHex = useMemo(() => {
    const grouped = new Map<string, Counter[]>();
    for (const counter of Object.values(view.counters)) {
      if (counter.location.kind !== 'hex') continue;
      const key = hexKey(counter.location.col, counter.location.row);
      const existing = grouped.get(key);
      if (existing) existing.push(counter);
      else grouped.set(key, [counter]);
    }
    return grouped;
  }, [view.counters]);

  const hexPolygons = useMemo(
    () =>
      catalog.map.hexList.map((hex) => ({
        hex,
        key: hexKey(hex.col, hex.row),
        points: mapHexPolygonPoints(hex.col, hex.row, cal),
        center: mapHexCenter(hex.col, hex.row, cal),
      })),
    [catalog.map.hexList, cal],
  );

  const selectedKey = selectedHex ? hexKey(selectedHex.col, selectedHex.row) : null;
  const hoveredDest =
    previewDestination ?? (hoveredKey ? reachableDestinations.get(hoveredKey) : undefined);
  const pathPreviewPoints = useMemo(() => {
    if (!hoveredDest || !selectedHex) return null;
    const coords: HexCoord[] = [selectedHex, ...hoveredDest.path];
    return coords.map((c) => mapHexCenter(c.col, c.row, cal));
  }, [hoveredDest, selectedHex, cal]);

  const hoveredDestHex = hoveredDest ? getHex(catalog.map, hoveredDest.col, hoveredDest.row) : undefined;

  const attackArrows = useMemo(() => {
    const arrows: Array<{ id: string; x1: number; y1: number; x2: number; y2: number }> = [];
    for (const atk of view.turnState.declaredAttacks) {
      if (atk.resolved) continue;
      const seenOrigins = new Set<string>();
      for (const cid of atk.attackerCounterIds) {
        const c = view.counters[cid];
        if (!c || c.location.kind !== 'hex') continue;
        const okKey = hexKey(c.location.col, c.location.row);
        if (seenOrigins.has(okKey)) continue;
        seenOrigins.add(okKey);
        const from = mapHexCenter(c.location.col, c.location.row, cal);
        for (const target of getAttackTargetHexes(atk)) {
          const to = mapHexCenter(target.col, target.row, cal);
          const id = `${atk.id}:${okKey}:${hexKey(target.col, target.row)}`;
          arrows.push({ id, x1: from.x, y1: from.y, x2: to.x, y2: to.y });
        }
      }
    }
    return arrows;
  }, [view.turnState.declaredAttacks, view.counters, cal]);

  const handleHexClick = (col: number, row: number) => {
    if (cam.consumeClickSuppression()) return;
    boardKeyboard.setCursorHex({ col, row });
    // A finger can't hover to check a route first, so touch and pen taps preview the move.
    onSelectHex({ col, row }, { preview: pointerTypeRef.current !== 'mouse' });
  };

  const handleCenterOnFocus = () => {
    const pt = mapHexCenter(focusHex.col, focusHex.row, cal);
    cam.centerOnMapPoint(pt.x, pt.y, 1.8);
  };

  const dpr = useDevicePixelRatio();
  const vw = Math.max(1, cam.viewportSize.width);
  const vh = Math.max(1, cam.viewportSize.height);
  const scale = Math.max(0.05, cam.camera.scale);
  const snappedX = Math.round(cam.camera.x * dpr) / dpr;
  const snappedY = Math.round(cam.camera.y * dpr) / dpr;
  const viewBox = `${(-snappedX / scale).toFixed(4)} ${(-snappedY / scale).toFixed(4)} ${(vw / scale).toFixed(4)} ${(vh / scale).toFixed(4)}`;

  return (
    <section className="board-stage" aria-label="Minaria Game Board">
      <div
        ref={cam.viewportRef}
        className={`board-viewport ${cam.isDragging ? 'board-viewport--dragging' : ''}`}
        data-testid="board-viewport"
        tabIndex={0}
        role="application"
        aria-label="Interactive hex map of Minaria. Arrow keys pan, Shift+Arrow moves hex cursor, Enter or Space selects hex, N and P cycle friendly stacks."
        onPointerDownCapture={(e) => {
          pointerTypeRef.current = e.pointerType;
        }}
        onPointerDown={cam.handlePointerDown}
        onPointerMove={cam.handlePointerMove}
        onPointerUp={cam.handlePointerUpOrCancel}
        onPointerCancel={cam.handlePointerUpOrCancel}
      >
        <MapCanvasLayer
          imagePath={cal.imagePath}
          imageWidth={cal.imageWidth}
          imageHeight={cal.imageHeight}
          viewportWidth={vw}
          viewportHeight={vh}
          dpr={dpr}
          cameraX={snappedX}
          cameraY={snappedY}
          scale={scale}
        />

        <svg
          className="board-svg"
          data-testid="board-svg"
          width={vw}
          height={vh}
          viewBox={viewBox}
          preserveAspectRatio="none"
          role="img"
          aria-label="Map of Minaria"
        >
          <defs>
            <marker
              id="attack-arrow"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill="#dc2626" />
            </marker>
          </defs>

          <g className="hex-layer">
              {hexPolygons.map(({ hex, key, points }) => {
                const isSelected = key === selectedKey;
                const isHighlighted = highlightedHexCosts.has(key);
                const isAttackable = attackableHexKeys.has(key);
                const cls = [
                  'hex-cell',
                  showGrid ? 'hex-cell--grid' : 'hex-cell--clean',
                  isHighlighted ? 'hex-cell--highlighted' : '',
                  isAttackable ? 'hex-cell--attackable' : '',
                  isSelected ? 'hex-cell--selected' : '',
                ]
                  .filter(Boolean)
                  .join(' ');
                return (
                  <polygon
                    key={key}
                    points={points}
                    className={cls}
                    data-hex={key}
                    data-highlighted={isHighlighted ? 'true' : undefined}
                    data-attackable={isAttackable ? 'true' : undefined}
                    onPointerEnter={(e) => e.pointerType === 'mouse' && setHoveredKey(key)}
                    onMouseLeave={() => setHoveredKey((cur) => (cur === key ? null : cur))}
                    onClick={() => handleHexClick(hex.col, hex.row)}
                  />
                );
              })}
            </g>

            {auditGeometry && (
              <MapAuditSvgLayer
                auditGeometry={auditGeometry}
                hexPolygons={hexPolygons}
                showAuditLabels={showAuditLabels}
              />
            )}

            <g className="cost-layer">
              {Array.from(highlightedHexCosts.entries()).map(([key, cost]) => {
                if (cost === null) return null;
                const [cs, rs] = key.split(',');
                const center = mapHexCenter(Number(cs), Number(rs), cal);
                return (
                  <g key={key} transform={`translate(${center.x}, ${center.y})`}>
                    <circle r={9.5} fill="rgba(17, 18, 20, 0.82)" stroke="#34d399" strokeWidth={1.2} />
                    <text x={0} y={3.8} textAnchor="middle" fontSize={11} fontWeight={700} fill="#ecfdf5">
                      {cost}
                    </text>
                  </g>
                );
              })}
            </g>

            {pathPreviewPoints && pathPreviewPoints.length > 1 && (
              <g className="path-layer" data-testid="movement-path-preview">
                <polyline
                  points={pathPreviewPoints.map((p) => `${p.x},${p.y}`).join(' ')}
                  fill="none"
                  stroke="#111214"
                  strokeWidth={5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={0.85}
                />
                <polyline
                  points={pathPreviewPoints.map((p) => `${p.x},${p.y}`).join(' ')}
                  fill="none"
                  stroke="#f4f5f7"
                  strokeWidth={2.2}
                  strokeDasharray="6 4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {pathPreviewPoints.slice(1).map((p, idx) => (
                  <circle key={idx} cx={p.x} cy={p.y} r={3.5} fill="#f4f5f7" stroke="#111214" strokeWidth={1.5} />
                ))}
              </g>
            )}

            <g className="arrow-layer">
              {attackArrows.map((a) => (
                <line
                  key={a.id}
                  x1={a.x1}
                  y1={a.y1}
                  x2={a.x2}
                  y2={a.y2}
                  stroke="#dc2626"
                  strokeWidth={3.5}
                  strokeDasharray="7 4"
                  markerEnd="url(#attack-arrow)"
                />
              ))}
            </g>

            <CounterChitLayer stacksByHex={stacksByHex} view={view} catalog={catalog} selectedKey={selectedKey} />

            <MapMarkers recapHexes={recapHexes} attackableHexKeys={attackableHexKeys} />

            {cursorPoints && (
              <polygon
                points={cursorPoints}
                className="hex-cell--kbd-focus"
                data-testid="keyboard-focus-hex"
                pointerEvents="none"
              />
            )}

            {hoveredDest && hoveredDestHex && pathPreviewPoints && (() => {
              const tipText = `${hoveredDest.cost} MP · ${hoveredDestHex.terrains.join('/').replace(/_/g, ' ')}${hoveredDest.mustStop ? ' · STOP' : ''}`;
              const tipWidth = Math.max(118, Math.round(tipText.length * 6.5 + 18));
              const endPt = pathPreviewPoints[pathPreviewPoints.length - 1]!;
              const tipX = Math.min(cal.imageWidth - tipWidth - 10, Math.max(12, endPt.x + 18));
              const tipY = Math.max(24, endPt.y - 26);
              return (
                <g className="path-tooltip" transform={`translate(${tipX}, ${tipY})`}>
                  <rect x={0} y={-14} width={tipWidth} height={24} rx={2} fill="#18191c" stroke="#3a3e47" strokeWidth={1.2} />
                  <text x={8} y={2} fontSize={11} fontWeight={600} fill="#eceef2">
                    {tipText}
                  </text>
                </g>
              );
            })()}
        </svg>

        {auditGeometry && (
          <MapAuditLegend report={auditGeometry.report} showAuditLabels={showAuditLabels} onToggleLabels={setShowAuditLabels} />
        )}

        <MapToolbar
          drawerOpen={drawerOpen}
          devTools={devTools}
          zoomPercent={cam.zoomPercent}
          showGrid={showGrid}
          showAudit={showAudit}
          onZoomOut={() => cam.zoomByStep(1 / 1.25)}
          onZoomIn={() => cam.zoomByStep(1.25)}
          onFit={() => cam.fitToViewport()}
          onCenter={handleCenterOnFocus}
          onToggleGrid={() => setShowGrid((v) => !v)}
          onToggleAudit={() => setShowAudit((v) => !v)}
        />
      </div>
    </section>
  );
};
