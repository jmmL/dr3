import React, { useMemo } from 'react';
import type { Counter, PlayerView, ReferenceCatalog } from '@/engine/types';
import { MINARIA_MAP_CALIBRATION, mapHexCenter } from '@/ui/map-calibration';
import { getFactionBadgeMeta, isLightHexColor } from '@/ui/faction-badges';

interface CounterChitLayerProps {
  readonly stacksByHex: ReadonlyMap<string, readonly Counter[]>;
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly selectedKey: string | null;
}

function getStackBadgeMeta(counters: readonly Counter[], catalog: ReferenceCatalog) {
  const first = counters[0];
  return getFactionBadgeMeta(first ? first.factionId : 'mercenary', catalog);
}

function renderChitSymbol(counters: readonly Counter[], inkColor: string) {
  if (counters.some((c) => c.type === 'monarch')) {
    return (
      <path
        d="M-7,5 L7,5 L7,7 L-7,7 Z M-7,3.5 L-8,-4 L-3.5,-0.5 L0,-6.5 L3.5,-0.5 L8,-4 L7,3.5 Z"
        fill={inkColor}
      />
    );
  }
  if (counters.some((c) => c.type === 'fleet')) {
    return (
      <path
        d="M-0.8,-7.5 L0.8,-7.5 L0.8,2 L-0.8,2 Z M0.8,-6.5 L7,1.5 L0.8,1.5 Z M-1.2,-4.5 L-6,1.5 L-1.2,1.5 Z M-8,2.5 L8,2.5 L6,6.5 L-6,6.5 Z"
        fill={inkColor}
      />
    );
  }
  if (counters.some((c) => c.type === 'army')) {
    return (
      <g stroke={inkColor} strokeWidth="2" strokeLinecap="square" fill="none">
        <path d="M-6,6 L6,-6 M3,-6 L6,-6 L6,-3 M-4.5,2.5 L-2.5,4.5" />
        <path d="M6,6 L-6,-6 M-3,-6 L-6,-6 L-6,-3 M4.5,2.5 L2.5,4.5" />
      </g>
    );
  }
  return (
    <g stroke={inkColor} strokeWidth="1.5" fill="none">
      <rect x="-5" y="-6.5" width="10" height="13" rx="1" />
      <path d="M-2.5,-2.5 H2.5 M-2.5,0.5 H2.5 M-2.5,3.5 H1" />
    </g>
  );
}

export const CounterChitLayer: React.FC<CounterChitLayerProps> = ({
  stacksByHex,
  view,
  catalog,
  selectedKey,
}) => {
  const cal = MINARIA_MAP_CALIBRATION;
  const viewerHomeFactionId = view.players[view.viewerPlayerId]?.homeFactionId ?? null;

  const cargoCountByFleetId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const counter of Object.values(view.counters)) {
      if (counter.location.kind === 'aboardFleet') {
        const fid = counter.location.fleetId;
        counts.set(fid, (counts.get(fid) ?? 0) + 1);
      }
    }
    return counts;
  }, [view.counters]);

  const plunderedCastles = useMemo(
    () => Object.values(view.castles).filter((c) => c.plundered),
    [view.castles],
  );

  const castaways = useMemo(
    () => Object.values(view.counters).filter((c) => c.location.kind === 'castaway'),
    [view.counters],
  );

  const siegeList = useMemo(
    () =>
      Object.values(view.activeSieges)
        .map((s) => ({ siege: s, castle: view.castles[s.castleId] }))
        .filter((item): item is { siege: typeof item.siege; castle: NonNullable<typeof item.castle> } => Boolean(item.castle)),
    [view.activeSieges, view.castles],
  );

  return (
    <g className="counter-layer">
      {plunderedCastles.map((castle) => {
        const center = mapHexCenter(castle.col, castle.row, cal);
        return (
          <g
            key={`plunder-${castle.id}`}
            data-testid={`plunder-badge-${castle.id}`}
            transform={`translate(${center.x}, ${center.y + 18})`}
          >
            <rect x={-16} y={-7} width={32} height={13} rx={2} fill="#111214" stroke="#71717a" strokeWidth={1} />
            <text x={0} y={2.5} textAnchor="middle" fontSize={7.5} fontWeight={700} fill="#d4d4d8">
              RAZED
            </text>
          </g>
        );
      })}

      {siegeList.map(({ siege, castle }) => {
        const center = mapHexCenter(castle.col, castle.row, cal);
        return (
          <g
            key={`siege-${siege.castleId}`}
            data-testid={`siege-ring-${siege.castleId}`}
            transform={`translate(${center.x}, ${center.y})`}
          >
            <circle
              r={24}
              fill="none"
              stroke="#111214"
              strokeWidth={4}
              opacity={0.75}
            />
            <circle
              r={24}
              fill="none"
              stroke="#ef4444"
              strokeWidth={2.2}
              strokeDasharray="6 3"
            />
          </g>
        );
      })}

      {Array.from(stacksByHex.entries()).map(([key, counters]) => {
        const first = counters[0]!;
        if (first.location.kind !== 'hex') return null;
        const center = mapHexCenter(first.location.col, first.location.row, cal);
        const isFriendly = first.ownerPlayerId === view.viewerPlayerId;
        const isMercenaryStack = counters.every((c) => c.factionId === 'mercenary');
        const isFriendlyAlly =
          isFriendly && !isMercenaryStack && viewerHomeFactionId !== null && first.factionId !== viewerHomeFactionId;
        const isHexSelected = key === selectedKey;
        const badgeMeta = getStackBadgeMeta(counters, catalog);
        const fill = badgeMeta.color;
        const ink = isLightHexColor(fill) ? '#111214' : '#f8f9fa';
        const hasStackDepth = counters.length > 1;
        const combatCount = counters.filter((c) => c.type === 'army' || c.type === 'fleet').length;
        const embarkedCargo = counters.reduce(
          (sum, c) => sum + (c.type === 'fleet' ? (cargoCountByFleetId.get(c.id) ?? 0) : 0),
          0,
        );
        const ownershipKind = isFriendly ? (isFriendlyAlly ? 'ally' : 'own') : 'enemy';

        return (
          <g
            key={key}
            className={`counter-stack ${isFriendly ? 'counter-stack--friendly' : 'counter-stack--enemy'}`}
            data-testid={`stack-${key}`}
            data-ownership={ownershipKind}
            data-faction-code={badgeMeta.code}
            transform={`translate(${center.x}, ${center.y})`}
          >
            <title>
              {badgeMeta.name} ({badgeMeta.code}) · {counters.length} counter(s) · {ownershipKind}
            </title>
            <rect x={-13} y={-13} width={30} height={30} rx={2} fill="rgba(0,0,0,0.48)" />
            {hasStackDepth && (
              <rect
                x={-13.5}
                y={-13.5}
                width={29}
                height={29}
                rx={2}
                fill={fill}
                stroke="#111214"
                strokeWidth={1.4}
              />
            )}
            <rect
              x={-16}
              y={-16}
              width={30}
              height={30}
              rx={2}
              fill={fill}
              stroke={isHexSelected ? '#ffffff' : '#111214'}
              strokeWidth={isHexSelected ? 2.6 : 1.6}
            />
            <rect
              x={-14}
              y={-14}
              width={26}
              height={26}
              rx={1}
              fill="none"
              stroke={isFriendly ? 'rgba(255,255,255,0.52)' : 'rgba(17,18,20,0.38)'}
              strokeWidth={1}
              strokeDasharray={isFriendlyAlly ? '3 2' : undefined}
            />
            <g transform="translate(-1, -1)">{renderChitSymbol(counters, ink)}</g>
            <g transform="translate(11, 11)">
              <rect
                x={-8.5}
                y={-8.5}
                width={17}
                height={17}
                rx={2}
                fill="#111214"
                stroke={isFriendly ? '#e5e7eb' : '#6b7280'}
                strokeWidth={1.1}
              />
              <text x={0} y={3.8} textAnchor="middle" fontSize={10.5} fontWeight={700} fill="#f8f9fa">
                {counters.length}
              </text>
            </g>
            {isMercenaryStack && (
              <path
                d="M-11.5,-15 L-8,-11.5 L-11.5,-8 L-15,-11.5 Z"
                fill="#111214"
                stroke="#f8f9fa"
                strokeWidth={0.9}
              />
            )}
            {!isMercenaryStack && counters.some((c) => c.type === 'monarch') && combatCount > 0 && (
              <rect
                x={-15.5}
                y={-15.5}
                width={7}
                height={7}
                rx={1}
                fill="#111214"
                stroke="#f8f9fa"
                strokeWidth={0.9}
              />
            )}
            {ownershipKind === 'enemy' && (
              <path
                d="M14,-16 L14,-8 L6,-16 Z"
                fill="#dc2626"
                stroke="#111214"
                strokeWidth={0.8}
              />
            )}
            <g transform="translate(-8, -16)">
              <rect
                x={-8.5}
                y={-5}
                width={17}
                height={10}
                rx={2}
                fill="#111214"
                stroke={isFriendly ? '#e5e7eb' : '#f87171'}
                strokeWidth={0.8}
              />
              <text x={0} y={2.4} textAnchor="middle" fontSize={6.8} fontWeight={700} fill="#f8f9fa">
                {badgeMeta.code}
              </text>
            </g>
            {embarkedCargo > 0 && (
              <g transform="translate(-12, 11)" data-testid={`cargo-badge-${key}`}>
                <rect
                  x={-8}
                  y={-7.5}
                  width={16}
                  height={15}
                  rx={2}
                  fill="#0f172a"
                  stroke="#93c5fd"
                  strokeWidth={1}
                />
                <text x={0} y={3.4} textAnchor="middle" fontSize={9.5} fontWeight={700} fill="#e0f2fe">
                  +{embarkedCargo}
                </text>
              </g>
            )}
          </g>
        );
      })}

      {castaways.map((monarch, idx) => {
        if (monarch.location.kind !== 'castaway') return null;
        const center = mapHexCenter(monarch.location.col, monarch.location.row, cal);
        const offset = idx * 14;
        return (
          <g
            key={`castaway-${monarch.id}`}
            data-testid={`castaway-${monarch.id}`}
            transform={`translate(${center.x + offset}, ${center.y - 12})`}
          >
            <rect x={-20} y={-9} width={40} height={16} rx={3} fill="#78350f" stroke="#fbbf24" strokeWidth={1.3} />
            <text x={0} y={2.5} textAnchor="middle" fontSize={7.5} fontWeight={700} fill="#fef3c7">
              CASTAWAY
            </text>
          </g>
        );
      })}
    </g>
  );
};
