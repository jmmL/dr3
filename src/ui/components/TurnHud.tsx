import React from 'react';
import type { PlayerView, ReferenceCatalog } from '@/engine/types';
import { MAX_ROUNDS, TURN_STAGES, TURN_STAGE_LABELS } from '@/engine/types';

interface TurnHudProps {
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly canUndo: boolean;
  readonly isHumanTurn: boolean;
  readonly cpuThinking: boolean;
  readonly onAdvanceStage: () => void;
  readonly onEndTurn: () => void;
  readonly onUndo: () => void;
  readonly onSave: () => void;
  readonly onLoad: () => void;
  readonly onExport: () => void;
  readonly onImportClick: () => void;
  readonly onOpenNewGame: () => void;
}

export const TurnHud: React.FC<TurnHudProps> = ({
  view,
  catalog,
  canUndo,
  isHumanTurn,
  cpuThinking,
  onAdvanceStage,
  onEndTurn,
  onUndo,
  onSave,
  onLoad,
  onExport,
  onImportClick,
  onOpenNewGame,
}) => {
  const activePlayer = view.activePlayerId ? view.players[view.activePlayerId] : null;
  const activeFaction = activePlayer ? catalog.factions.get(activePlayer.homeFactionId) : null;

  return (
    <header className="top-hud">
      <div className="hud-brand">
        <h1>Divine Right</h1>
        <span className="round-pill" data-testid="round-indicator">
          Round {view.round} / {MAX_ROUNDS}
        </span>
        <span className="turn-pill" data-testid="active-player-indicator">
          {view.phase === 'gameover'
            ? 'Campaign Complete'
            : cpuThinking
              ? `${activePlayer?.name ?? 'CPU'} thinking…`
              : `${activeFaction?.coatOfArms ?? ''} ${activePlayer?.name ?? ''} (${activeFaction?.name ?? ''})`}
        </span>
      </div>

      <nav className="stage-track" aria-label="Turn stages">
        {TURN_STAGES.map((stage) => {
          const isCurrent = view.phase === 'playing' && view.stage === stage;
          return (
            <span
              key={stage}
              className={`stage-chip ${isCurrent ? 'stage-chip--active' : ''}`}
              data-stage={stage}
              data-active={isCurrent ? 'true' : undefined}
            >
              {TURN_STAGE_LABELS[stage]}
            </span>
          );
        })}
      </nav>

      <div className="hud-actions">
        {view.phase === 'playing' && isHumanTurn && !view.pendingDecision && (
          view.stage === 'combat' ? (
            <button
              type="button"
              className="btn-primary"
              data-testid="end-turn-btn"
              onClick={onEndTurn}
            >
              End Player Turn
            </button>
          ) : (
            <button
              type="button"
              className="btn-primary"
              data-testid="advance-stage-btn"
              onClick={onAdvanceStage}
            >
              Next Stage →
            </button>
          )
        )}
        <button type="button" className="btn-secondary" disabled={!canUndo} onClick={onUndo}>
          Undo
        </button>
        <button type="button" className="btn-ghost" onClick={onSave}>
          Save
        </button>
        <button type="button" className="btn-ghost" onClick={onLoad}>
          Load
        </button>
        <button type="button" className="btn-ghost" onClick={onExport}>
          Export
        </button>
        <button type="button" className="btn-ghost" onClick={onImportClick}>
          Import
        </button>
        <button type="button" className="btn-secondary" onClick={onOpenNewGame}>
          New Game
        </button>
      </div>
    </header>
  );
};
