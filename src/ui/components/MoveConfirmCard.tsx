import React from 'react';
import type { ReferenceCatalog } from '@/engine/types';
import type { MovementRouteBreakdown } from '@/engine/map/pathfinding';

interface MoveConfirmCardProps {
  readonly catalog: ReferenceCatalog;
  readonly route: MovementRouteBreakdown;
  readonly unitCount: number;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export const MoveConfirmCard: React.FC<MoveConfirmCardProps> = ({
  catalog,
  route,
  unitCount,
  onConfirm,
  onCancel,
}) => (
  <section className="move-confirm" aria-label="Confirm move" data-testid="move-confirm">
    <strong className="num">
      Move {unitCount} {unitCount === 1 ? 'unit' : 'units'} · {route.totalCost} MP (
      {route.remainingAfter} left){route.mustStop ? ' · STOP' : ''}
    </strong>
    {route.borderViolations.length > 0 && (
      <div className="glassbox-warn">
        Enters{' '}
        {route.borderViolations.map((fid) => catalog.factions.get(fid)?.name ?? fid).join(', ')}: -1
        diplomatic penalty
      </div>
    )}
    <div className="btn-row">
      <button type="button" className="btn-primary" data-testid="confirm-move-btn" onClick={onConfirm}>
        Move
      </button>
      <button type="button" className="btn-secondary" data-testid="cancel-move-btn" onClick={onCancel}>
        Cancel
      </button>
    </div>
  </section>
);
