import React, { useCallback, useState } from 'react';
import { CrosshairIcon, GridIcon } from './Icons';
import { MapKeyModal } from './MapKeyModal';

interface MapToolbarProps {
  readonly drawerOpen: boolean;
  readonly devTools: boolean;
  readonly zoomPercent: number;
  readonly showGrid: boolean;
  readonly showAudit: boolean;
  readonly onZoomOut: () => void;
  readonly onZoomIn: () => void;
  readonly onFit: () => void;
  readonly onCenter: () => void;
  readonly onToggleGrid: () => void;
  readonly onToggleAudit: () => void;
}

export const MapToolbar: React.FC<MapToolbarProps> = ({
  drawerOpen,
  devTools,
  zoomPercent,
  showGrid,
  showAudit,
  onZoomOut,
  onZoomIn,
  onFit,
  onCenter,
  onToggleGrid,
  onToggleAudit,
}) => {
  const [showKey, setShowKey] = useState(false);
  const closeKey = useCallback(() => setShowKey(false), []);
  return (
    <>
      <div
        className={`map-controls ${drawerOpen ? 'map-controls--drawer-open' : ''}`}
        role="toolbar"
        aria-label="Map navigation controls"
      >
        <button
          type="button"
          className="seg-btn"
          onClick={onZoomOut}
          aria-label="Zoom out"
          title="Zoom out (-)"
        >
          −
        </button>
        <span className="seg-readout" data-testid="zoom-readout" aria-live="off">
          {zoomPercent}%
        </span>
        <button
          type="button"
          className="seg-btn"
          onClick={onZoomIn}
          aria-label="Zoom in"
          title="Zoom in (+)"
        >
          +
        </button>
        <button
          type="button"
          className="seg-btn"
          onClick={onFit}
          title="Fit full map (0)"
        >
          Fit
        </button>
        <button
          type="button"
          className="seg-btn"
          onClick={onCenter}
          title="Center on active stack / capital"
        >
          <CrosshairIcon size={13} />
          <span>Center</span>
        </button>
        <button
          type="button"
          className="seg-btn"
          data-testid="map-key-btn"
          onClick={() => setShowKey(true)}
          aria-haspopup="dialog"
          title="Map key and credits"
        >
          Key
        </button>
        {devTools && (
          <>
            <button
              type="button"
              className={`seg-btn ${showGrid ? 'seg-btn--active' : ''}`}
              onClick={onToggleGrid}
              aria-pressed={showGrid}
              title="Toggle SVG hex grid (G)"
            >
              <GridIcon size={13} />
              <span>Grid</span>
            </button>
            <button
              type="button"
              className={`seg-btn ${showAudit ? 'seg-btn--active' : ''}`}
              data-testid="toggle-audit-btn"
              onClick={onToggleAudit}
              aria-pressed={showAudit}
              title="Toggle edge and terrain audit overlay (A)"
            >
              <span>Audit</span>
            </button>
          </>
        )}
      </div>
      {showKey && <MapKeyModal onClose={closeKey} />}
    </>
  );
};
