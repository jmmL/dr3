import React from 'react';
import type { FactionId, ReferenceCatalog } from '@/engine/types';
import { getFactionBadgeMeta, isLightHexColor } from '@/ui/faction-badges';

interface FactionBadgeProps {
  readonly factionId: FactionId | 'mercenary' | string;
  readonly catalog: ReferenceCatalog;
  readonly compact?: boolean;
  readonly testId?: string;
}

export const FactionBadge: React.FC<FactionBadgeProps> = ({
  factionId,
  catalog,
  compact = false,
  testId,
}) => {
  const meta = getFactionBadgeMeta(factionId, catalog);
  const ink = isLightHexColor(meta.color) ? '#111214' : '#f8f9fa';
  return (
    <span
      className={`faction-badge ${compact ? 'faction-badge--compact' : ''}`}
      style={{ backgroundColor: meta.color, color: ink }}
      title={`${meta.name} (${meta.code})`}
      aria-label={`${meta.name} (${meta.code})`}
      data-testid={testId ?? `faction-badge-${factionId}`}
      data-shape={meta.shape}
    >
      {meta.code}
    </span>
  );
};
