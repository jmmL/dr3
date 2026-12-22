import React from 'react';
import { Modal } from './Modal';

/** Text equivalent of the printed key, for screen readers. */
const KEY_DESCRIPTION = [
  'Anchor: sea port. Ship wheel: river port.',
  'Forest +1. Hills +1. Mountains +3, +1 to defender. Pass +1, 2x to defender. Swamp +2.',
  'Sea and lake coastal hexes. Strait.',
  'Shallow and deep minor river: +1 to enter and exit.',
  'Shallow and deep major river: stop and then +2.',
  'Castle moat. Crown: palace hex. Pentagram: haunted hex.',
].join(' ');

export const MapKeyModal: React.FC<{ readonly onClose: () => void }> = ({ onClose }) => (
  <Modal title="Map Key" testId="map-key-modal" onClose={onClose}>
    <img className="map-key-image" src="./assets/map-key.png" width={480} height={480} alt={KEY_DESCRIPTION} />
    <p className="muted">
      Map of Minaria by Barry Beadman, with Kenneth Rahman, David C. Sutherland III and David A. Trampier.
      Copyright Registration #1135321 2024 Barry Beadman.
    </p>
  </Modal>
);
