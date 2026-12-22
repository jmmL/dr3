import React, { useEffect, useState } from 'react';
import type { CpuArchetype, FactionId, ReferenceCatalog } from '@/engine/types';
import { ARCHETYPES, MAX_OPPONENTS, type NewGameOptions } from '@/ui/new-game';

interface NewGameModalProps {
  readonly catalog: ReferenceCatalog;
  readonly onStart: (opts: NewGameOptions) => void;
  readonly onClose?: () => void;
  readonly showSeed: boolean;
}

export const NewGameModal: React.FC<NewGameModalProps> = ({
  catalog,
  onStart,
  onClose,
  showSeed,
}) => {
  const [humanChoice, setHumanChoice] = useState<string>('random');
  const [opponentCount, setOpponentCount] = useState(1);
  const [cpuChoices, setCpuChoices] = useState(() =>
    Array.from({ length: MAX_OPPONENTS }, () => ({ faction: 'random', archetype: 'random' })),
  );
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
  const opponents = cpuChoices.slice(0, opponentCount);
  const picked = [humanChoice, ...opponents.map((o) => o.faction)].filter((f) => f !== 'random');
  const conflict = new Set(picked).size < picked.length;
  const setChoice = (index: number, change: Partial<(typeof cpuChoices)[number]>) =>
    setCpuChoices((list) => list.map((c, i) => (i === index ? { ...c, ...change } : c)));
  const factionOptions = (
    <>
      <option value="random">Random Kingdom</option>
      {factionList.map((f) => (
        <option key={f.id} value={f.id}>
          {f.name} ({f.race})
        </option>
      ))}
    </>
  );

  const handleSubmit: React.FormEventHandler = (event) => {
    event.preventDefault();
    if (conflict) return;
    onStart({
      humanFaction: humanChoice === 'random' ? undefined : (humanChoice as FactionId),
      opponents: opponents.map((o) => ({
        faction: o.faction === 'random' ? undefined : (o.faction as FactionId),
        archetype: o.archetype === 'random' ? undefined : (o.archetype as CpuArchetype),
      })),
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
          <select id="human-faction" value={humanChoice} onChange={(e) => setHumanChoice(e.target.value)}>
            {factionOptions}
          </select>
        </div>

        <div className="form-field">
          <label htmlFor="opponent-count">Number of CPU Opponents</label>
          <select
            id="opponent-count"
            value={opponentCount}
            onChange={(e) => setOpponentCount(Number(e.target.value))}
          >
            {Array.from({ length: MAX_OPPONENTS }, (_, i) => (
              <option key={i + 1} value={i + 1}>
                {i + 1}
              </option>
            ))}
          </select>
        </div>

        {opponents.map((opponent, index) => {
          const suffix = index === 0 ? '' : `-${index + 1}`;
          const who = opponentCount === 1 ? 'CPU Opponent' : `Opponent ${index + 1}`;
          const style = ARCHETYPES.find((a) => a.id === opponent.archetype);
          return (
            <fieldset key={index} className="opponent-fields">
              <legend>{who}</legend>
              <select
                id={`cpu-faction${suffix}`}
                aria-label={`${who} Kingdom`}
                value={opponent.faction}
                onChange={(e) => setChoice(index, { faction: e.target.value })}
              >
                {factionOptions}
              </select>
              <select
                id={`cpu-archetype${suffix}`}
                aria-label={`${who} Personality`}
                value={opponent.archetype}
                onChange={(e) => setChoice(index, { archetype: e.target.value })}
              >
                <option value="random">Random Personality</option>
                {ARCHETYPES.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
              {style && <p className="muted">{style.blurb}</p>}
            </fieldset>
          );
        })}

        {conflict && (
          <p className="form-error" role="alert">
            Each player needs a different home kingdom.
          </p>
        )}

        {showSeed && (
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
        )}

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
