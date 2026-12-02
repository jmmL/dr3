import React, { useMemo, useRef, useState } from 'react';
import type {
  Counter,
  FactionId,
  HexCoord,
  PlayerView,
  ReferenceCatalog,
} from '@/engine/types';
import { hexKey } from '@/engine/types';
import {
  MINARIA_MAP_CALIBRATION,
  mapHexCenter,
  mapHexPolygonPoints,
} from '@/ui/map-calibration';

interface HexBoardProps {
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly selectedHex: HexCoord | null;
  readonly highlightedHexCosts: ReadonlyMap<string, number | null>;
  readonly attackableHexKeys: ReadonlySet<string>;
  readonly onSelectHex: (coord: HexCoord) => void;
}

const MIN_ZOOM = 0.75;
const MAX_ZOOM = 3.25;

function counterGlyph(counters: readonly Counter[]): string {
  if (counters.some((c) => c.type === 'monarch')) return '♛';
  if (counters.some((c) => c.type === 'fleet')) return '⛵';
  if (counters.some((c) => c.type === 'army')) return '⚔';
  return '📜';
}

function getStackFactionColor(
  counters: readonly Counter[],
  catalog: ReferenceCatalog,
): string {
  const first = counters[0];
  if (!first || first.factionId === 'mercenary') return '#c59b38';
  return catalog.factions.get(first.factionId as FactionId)?.color ?? '#94a3b8';
}

export const HexBoard: React.FC<HexBoardProps> = ({
  view,
  catalog,
  selectedHex,
  highlightedHexCosts,
  attackableHexKeys,
  onSelectHex,
}) => {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [showGrid, setShowGrid] = useState(true);
  const dragRef = useRef({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    origPanX: 0,
    origPanY: 0,
  });

  const cal = MINARIA_MAP_CALIBRATION;

  const stacksByHex = useMemo(() => {
    const grouped = new Map<string, Counter[]>();
    for (const counter of Object.values(view.counters)) {
      if (counter.location.kind !== 'hex') continue;
      const key = hexKey(counter.location.col, counter.location.row);
      const existing = grouped.get(key);
      if (existing) {
        existing.push(counter);
      } else {
        grouped.set(key, [counter]);
      }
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

  const handleWheel: React.WheelEventHandler<HTMLDivElement> = (event) => {
    if (event.cancelable) event.preventDefault();
    const factor = event.deltaY < 0 ? 1.12 : 0.89;
    setZoom((z) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number((z * factor).toFixed(3)))));
  };

  const handlePointerDown: React.PointerEventHandler<HTMLDivElement> = (event) => {
    if (event.button !== 0) return;
    dragRef.current = {
      active: true,
      moved: false,
      startX: event.clientX,
      startY: event.clientY,
      origPanX: pan.x,
      origPanY: pan.y,
    };
  };

  const handlePointerMove: React.PointerEventHandler<HTMLDivElement> = (event) => {
    if (!dragRef.current.active) return;
    const dx = event.clientX - dragRef.current.startX;
    const dy = event.clientY - dragRef.current.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      dragRef.current.moved = true;
    }
    if (dragRef.current.moved) {
      setPan({ x: dragRef.current.origPanX + dx, y: dragRef.current.origPanY + dy });
    }
  };

  const handlePointerUp = () => {
    dragRef.current.active = false;
  };

  const handleHexClick = (col: number, row: number) => {
    if (dragRef.current.moved) {
      dragRef.current.moved = false;
      return;
    }
    onSelectHex({ col, row });
  };

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // Attack arrows for declared battles in Step F
  const attackArrows = useMemo(() => {
    const arrows: Array<{ id: string; x1: number; y1: number; x2: number; y2: number }> = [];
    for (const atk of view.turnState.declaredAttacks) {
      if (atk.resolved) continue;
      const to = mapHexCenter(atk.targetHex.col, atk.targetHex.row, cal);
      const seenOrigins = new Set<string>();
      for (const cid of atk.attackerCounterIds) {
        const c = view.counters[cid];
        if (!c || c.location.kind !== 'hex') continue;
        const okKey = hexKey(c.location.col, c.location.row);
        if (seenOrigins.has(okKey)) continue;
        seenOrigins.add(okKey);
        const from = mapHexCenter(c.location.col, c.location.row, cal);
        arrows.push({ id: `${atk.id}:${okKey}`, x1: from.x, y1: from.y, x2: to.x, y2: to.y });
      }
    }
    return arrows;
  }, [view.turnState.declaredAttacks, view.counters, cal]);

  return (
    <section className="board-stage" aria-label="Minaria Game Board">
      <div className="board-toolbar">
        <div className="board-toolbar-group">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setZoom((z) => Math.max(MIN_ZOOM, Number((z - 0.25).toFixed(2))))}
            aria-label="Zoom out"
          >
            −
          </button>
          <span className="zoom-readout" data-testid="zoom-readout">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setZoom((z) => Math.min(MAX_ZOOM, Number((z + 0.25).toFixed(2))))}
            aria-label="Zoom in"
          >
            +
          </button>
          <button type="button" className="btn-ghost" onClick={resetView}>
            Reset View
          </button>
        </div>
        <label className="grid-toggle">
          <input
            type="checkbox"
            checked={showGrid}
            onChange={(e) => setShowGrid(e.target.checked)}
          />
          <span>Hex Grid</span>
        </label>
      </div>

      <div
        className="board-viewport"
        data-testid="board-viewport"
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
      >
        <div
          className="board-transform"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          }}
        >
          <svg
            className="board-svg"
            data-testid="board-svg"
            viewBox={`0 0 ${cal.imageWidth} ${cal.imageHeight}`}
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
                <path d="M 0 0 L 10 5 L 0 10 z" fill="#ef4444" />
              </marker>
            </defs>

            <image
              href={cal.imagePath}
              x={0}
              y={0}
              width={cal.imageWidth}
              height={cal.imageHeight}
              preserveAspectRatio="none"
            />

            <g className="hex-layer">
              {hexPolygons.map(({ hex, key, points }) => {
                const isSelected = key === selectedKey;
                const isHighlighted = highlightedHexCosts.has(key);
                const isAttackable = attackableHexKeys.has(key);
                const cls = [
                  'hex-cell',
                  showGrid ? 'hex-cell--grid' : 'hex-cell--hidden-grid',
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
                    onClick={() => handleHexClick(hex.col, hex.row)}
                  />
                );
              })}
            </g>

            {/* Movement cost labels on reachable hexes */}
            <g className="cost-layer">
              {Array.from(highlightedHexCosts.entries()).map(([key, cost]) => {
                if (cost === null) return null;
                const [cs, rs] = key.split(',');
                const center = mapHexCenter(Number(cs), Number(rs), cal);
                return (
                  <text
                    key={key}
                    x={center.x}
                    y={center.y + 5}
                    textAnchor="middle"
                    fontSize={13}
                    fontWeight={800}
                    fill="#ecfdf5"
                    stroke="#064e3b"
                    strokeWidth={3}
                    paintOrder="stroke"
                  >
                    {cost}
                  </text>
                );
              })}
            </g>

            {/* Declared attack arrows */}
            <g className="arrow-layer">
              {attackArrows.map((a) => (
                <line
                  key={a.id}
                  x1={a.x1}
                  y1={a.y1}
                  x2={a.x2}
                  y2={a.y2}
                  stroke="#ef4444"
                  strokeWidth={4}
                  strokeDasharray="8 4"
                  markerEnd="url(#attack-arrow)"
                />
              ))}
            </g>

            <g className="counter-layer">
              {Array.from(stacksByHex.entries()).map(([key, counters]) => {
                const first = counters[0]!;
                if (first.location.kind !== 'hex') return null;
                const center = mapHexCenter(first.location.col, first.location.row, cal);
                const isFriendly = first.ownerPlayerId === view.viewerPlayerId;
                const fill = getStackFactionColor(counters, catalog);
                const combatCount = counters.filter(
                  (c) => c.type === 'army' || c.type === 'fleet',
                ).length;
                const hasMonarch = counters.some((c) => c.type === 'monarch');

                return (
                  <g
                    key={key}
                    className={`counter-stack ${isFriendly ? 'counter-stack--friendly' : 'counter-stack--enemy'}`}
                    data-testid={`stack-${key}`}
                    transform={`translate(${center.x}, ${center.y})`}
                  >
                    <rect
                      x={-16}
                      y={-16}
                      width={32}
                      height={32}
                      rx={5}
                      fill={fill}
                      stroke={isFriendly ? '#fef08a' : '#0f172a'}
                      strokeWidth={isFriendly ? 3 : 2.5}
                    />
                    <text
                      x={0}
                      y={4}
                      textAnchor="middle"
                      fontSize={16}
                      fontWeight={700}
                      fill="#0f172a"
                      className="counter-glyph"
                    >
                      {counterGlyph(counters)}
                    </text>
                    {hasMonarch && combatCount > 0 && (
                      <circle
                        cx={-12}
                        cy={-12}
                        r={5}
                        fill="#fbbf24"
                        stroke="#0f172a"
                        strokeWidth={1.2}
                      />
                    )}
                    <g transform="translate(12, 12)">
                      <circle r={9.5} fill="#0f172a" stroke="#f8fafc" strokeWidth={1.4} />
                      <text
                        x={0}
                        y={3.5}
                        textAnchor="middle"
                        fontSize={10.5}
                        fontWeight={700}
                        fill="#f8fafc"
                      >
                        {counters.length}
                      </text>
                    </g>
                  </g>
                );
              })}
            </g>
          </svg>
        </div>
      </div>
    </section>
  );
};
