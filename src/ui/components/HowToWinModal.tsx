import React from 'react';
import { MAX_ROUNDS, type PlayerView, type ReferenceCatalog } from '@/engine/types';
import { FactionBadge } from './FactionBadge';
import { Modal } from './Modal';

export const HowToWinModal: React.FC<{
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly onClose: () => void;
}> = ({ view, catalog, onClose }) => (
  <Modal title="How to Win" testId="how-to-win-modal" onClose={onClose}>
    <p>
      Have the most victory points (VP) after round {MAX_ROUNDS}, or be the last player standing.
    </p>
    <ul className="rules-list">
      <li>Plunder a castle by siege: 5 VP per point of its defence, 10 for a royal castle.</li>
      <li>Kill or capture an opposing player&apos;s monarch: 70 VP. That player is out.</li>
      <li>Kill any other monarch: 40 VP. Capture one: 30 VP.</li>
      <li>Guard your own monarch. Losing them ends your game.</li>
    </ul>
    <h3 className="section-heading">Score</h3>
    <ul className="data-list">
      {[...view.playerIds]
        .sort((a, b) => view.players[b]!.victoryPoints - view.players[a]!.victoryPoints)
        .map((pid) => {
          const p = view.players[pid]!;
          return (
            <li key={pid} className="data-row">
              <span className="check-row">
                <FactionBadge factionId={p.homeFactionId} catalog={catalog} compact />
                <span>{p.name}</span>
              </span>
              <span className="num">
                {p.eliminated ? 'Out · ' : ''}
                {p.victoryPoints} VP
              </span>
            </li>
          );
        })}
    </ul>
  </Modal>
);
