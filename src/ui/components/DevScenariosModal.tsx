import React, { useEffect } from 'react';
import { DEV_SCENARIOS, type DevScenarioId } from '@/engine/scenarios/dev-scenarios';

interface DevScenariosModalProps {
  readonly onSelectScenario: (id: DevScenarioId) => void;
  readonly onClose: () => void;
}

export const DevScenariosModal: React.FC<DevScenariosModalProps> = ({
  onSelectScenario,
  onClose,
}) => {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dev-scenarios-title"
      data-testid="dev-scenarios-modal"
    >
      <div className="modal-card modal-card--wide">
        <div className="modal-header">
          <h2 id="dev-scenarios-title">Dev Test Scenarios</h2>
          <button type="button" className="btn-bar" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <p className="muted">
          Load a deterministic rule-edge fixture immediately for interactive testing or regression
          export.
        </p>

        <ul className="scenario-list">
          {DEV_SCENARIOS.map((sc) => (
            <li key={sc.id} className="scenario-item">
              <div className="scenario-info">
                <div className="scenario-title">{sc.title}</div>
                <div className="muted">{sc.subtitle}</div>
                <div className="scenario-refs">{sc.ruleRefs}</div>
              </div>
              <button
                type="button"
                className="btn-primary"
                data-testid={`scenario-btn-${sc.id}`}
                onClick={() => onSelectScenario(sc.id)}
              >
                Load
              </button>
            </li>
          ))}
        </ul>

        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
