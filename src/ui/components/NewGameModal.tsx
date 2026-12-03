import React, { useEffect, useState } from 'react';
import type { FactionId, ReferenceCatalog } from '@/engine/types';

interface NewGameModalProps {
  readonly catalog: ReferenceCatalog;
  readonly onStart: (opts: {
    humanFaction?: FactionId;
    cpuFaction?: FactionId;
    seed: string;
    allowPlayerReentry: boolean;
  }) => void;
  readonly onClose?: () => void;
}

export const NewGameModal: React.FC<NewGameModalProps> = ({
  catalog,
  onStart,
  onClose,
}) => {
  const [humanChoice, setHumanChoice] = useState<string>('random');
  const [cpuChoice, setCpuChoice] = useState<string>('random');
  const [seed, setSeed] = useState<string>(() => `dr3-${Math.floor(Math.random() * 90000 + 10000)}`);
  const [allowPlayerReentry, setAllowPlayerReentry] = useState<boolean>(false);

  useEffect(() => {
    if (!onClose) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const factionList = catalog.factionOrder.map((id) => catalog.factions.get(id)!);
  const conflict = humanChoice !== 'random' && humanChoice === cpuChoice;

  const handleSubmit: React.FormEventHandler = (event) => {
    event.preventDefault();
    if (conflict) return;
    onStart({
      humanFaction: humanChoice === 'random' ? undefined : (humanChoice as FactionId),
      cpuFaction: cpuChoice === 'random' ? undefined : (cpuChoice as FactionId),
      seed: seed.trim() || 'dr3-seed',
      allowPlayerReentry,
    });
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="new-game-title">
      <form className="modal-card" onSubmit={handleSubmit}>
        <div className="modal-header">
          <h2 id="new-game-title">New Basic Game</h2>
          {onClose && (
            <button type="button" className="btn-bar" onClick={onClose} aria-label="Close">
              ×
            </button>
          )}
        </div>
        <p className="muted">
          20 rounds · 11 Basic Game kingdoms · 32 Diplomacy cards · 20 hidden personalities.
        </p>

        <div className="form-field">
          <label htmlFor="human-faction">Your Home Kingdom</label>
          <select
            id="human-faction"
            value={humanChoice}
            onChange={(e) => setHumanChoice(e.target.value)}
          >
            <option value="random">Random Identity Card</option>
            {factionList.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name} ({f.race})
              </option>
            ))}
          </select>
        </div>

        <div className="form-field">
          <label htmlFor="cpu-faction">CPU Opponent Kingdom</label>
          <select
            id="cpu-faction"
            value={cpuChoice}
            onChange={(e) => setCpuChoice(e.target.value)}
          >
            <option value="random">Random Identity Card</option>
            {factionList.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name} ({f.race})
              </option>
            ))}
          </select>
        </div>

        {conflict && (
          <p className="form-error" role="alert">
            You and the CPU cannot rule the same home kingdom.
          </p>
        )}

        <div className="form-field">
          <label htmlFor="game-seed">Deterministic Seed</label>
          <input
            id="game-seed"
            type="text"
            value={seed}
            onChange={(e) => setSeed(e.target.value)}
            required
          />
        </div>

        <label className="check-row" style={{ marginBottom: '0.6rem' }}>
          <input
            type="checkbox"
            data-testid="reentry-option-checkbox"
            checked={allowPlayerReentry}
            onChange={(e) => setAllowPlayerReentry(e.target.checked)}
          />
          <span>Allow Optional Player Re-Entry After Elimination (Rule 28.2.7)</span>
        </label>

        <div className="modal-actions">
          {onClose && (
            <button type="button" className="btn-secondary" onClick={onClose}>
              Cancel
            </button>
          )}
          <button type="submit" className="btn-primary" disabled={conflict}>
            Start Campaign
          </button>
        </div>
      </form>
    </div>
  );
};
