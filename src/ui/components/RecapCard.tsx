import React, { useState } from 'react';
import type { HexCoord } from '@/engine/types';
import type { RecapItem } from '@/ui/turn-recap';

interface RecapCardProps {
  readonly items: readonly RecapItem[];
  readonly onShow: (coord: HexCoord) => void;
  readonly onDismiss: () => void;
}

export const RecapCard: React.FC<RecapCardProps> = ({
  items,
  onShow,
  onDismiss,
}) => {
  // Folded away after "Show" so the card doesn't cover the hex being shown.
  const [folded, setFolded] = useState(false);
  return (
    <section
      className="recap-card"
      aria-label="Opponent's turn"
      data-testid="turn-recap"
    >
      <div className="section-header-row">
        <h2 className="section-heading">While you waited</h2>
        {folded && (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setFolded(false)}
          >
            List ({items.length})
          </button>
        )}
        <button
          type="button"
          className="btn-secondary"
          data-testid="dismiss-recap-btn"
          onClick={onDismiss}
        >
          Got it
        </button>
      </div>
      <ul className="recap-list" hidden={folded}>
        {items.map((item) => (
          <li key={item.id}>
            {item.hexes[0] ? (
              <button
                type="button"
                className="recap-item"
                onClick={() => {
                  setFolded(true);
                  onShow(item.hexes[0]!);
                }}
              >
                {item.text} <span className="recap-show">Show</span>
              </button>
            ) : (
              <span className="recap-item">{item.text}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
};
