import React, { useEffect, useRef, useState } from 'react';
import type { PlayerView, ReferenceCatalog, TurnStage } from '@/engine/types';
import { MAX_ROUNDS, TURN_STAGES } from '@/engine/types';
import { MenuIcon, PanelRightIcon, UndoIcon } from './Icons';
import { FactionBadge } from './FactionBadge';

interface TurnHudProps {
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly canUndo: boolean;
  readonly cpuThinking: boolean;
  readonly drawerOpen: boolean;
  readonly onToggleDrawer: () => void;
  readonly onUndo: () => void;
  readonly onSave: () => void;
  readonly onLoad: () => void;
  readonly onExport: () => void;
  readonly onExportRegression: () => void;
  readonly onImportClick: () => void;
  readonly onOpenScenarios: () => void;
  readonly onOpenNewGame: () => void;
  readonly onOpenHelp: () => void;
  readonly devTools: boolean;
  readonly onToggleDevTools: () => void;
}

const STAGE_SHORT: Record<TurnStage, { letter: string; label: string }> = {
  rollEvents: { letter: 'A', label: 'Events' },
  drawCard: { letter: 'B', label: 'Draw' },
  diplomacy: { letter: 'C', label: 'Diplomacy' },
  siegeResolution: { letter: 'D', label: 'Sieges' },
  movement: { letter: 'E', label: 'Movement' },
  combat: { letter: 'F', label: 'Combat' },
};

export const TurnHud: React.FC<TurnHudProps> = ({
  view,
  catalog,
  canUndo,
  cpuThinking,
  drawerOpen,
  onToggleDrawer,
  onUndo,
  onSave,
  onLoad,
  onExport,
  onExportRegression,
  onImportClick,
  onOpenScenarios,
  onOpenNewGame,
  onOpenHelp,
  devTools,
  onToggleDevTools,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const activePlayer = view.activePlayerId ? view.players[view.activePlayerId] : null;
  const activeFaction = activePlayer ? catalog.factions.get(activePlayer.homeFactionId) : null;
  const currentStageIdx = TURN_STAGES.indexOf(view.stage);

  const runMenuAction = (fn: () => void) => {
    setMenuOpen(false);
    fn();
  };

  return (
    <header className="top-bar">
      <div className="top-bar-left">
        <span className="brand-wordmark">DIVINE RIGHT</span>
        <span className="bar-sep" aria-hidden="true" />
        <span className="round-readout" data-testid="round-indicator">
          Round {view.round} / {MAX_ROUNDS}
        </span>
        <span className="bar-sep" aria-hidden="true" />
        <span className="actor-readout" data-testid="active-player-indicator">
          {activeFaction && <FactionBadge factionId={activeFaction.id} catalog={catalog} compact />}
          <span>
            {view.phase === 'gameover'
              ? 'Campaign Complete'
              : `${activePlayer?.name ?? ''} · ${activeFaction?.name ?? ''}`}
          </span>
        </span>
        {cpuThinking && view.phase !== 'gameover' && (
          <span
            className="cpu-thinking-pill"
            role="status"
            aria-live="polite"
            data-testid="cpu-thinking-indicator"
          >
            <span className="cpu-spinner" aria-hidden="true" />
            <span>CPU thinking</span>
          </span>
        )}
      </div>

      <nav className="stage-stepper" aria-label="Turn stages">
        {TURN_STAGES.map((stage, idx) => {
          const isCurrent = view.phase === 'playing' && view.stage === stage;
          const isDone = view.phase === 'playing' && idx < currentStageIdx;
          const info = STAGE_SHORT[stage];
          return (
            <span
              key={stage}
              className={[
                'step-item',
                isCurrent ? 'step-item--active' : '',
                isDone ? 'step-item--done' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              data-stage={stage}
              data-active={isCurrent ? 'true' : undefined}
              aria-current={isCurrent ? 'step' : undefined}
              title={`${info.letter}. ${info.label}`}
            >
              <span className="step-letter">{info.letter}</span>
              {isCurrent && <span className="step-name">{info.label}</span>}
            </span>
          );
        })}
      </nav>

      <div className="top-bar-right">
        <button
          type="button"
          className="btn-bar score-btn num"
          data-testid="score-btn"
          onClick={onOpenHelp}
          title="Score and how to win"
          aria-label={`Your score: ${view.players[view.viewerPlayerId]?.victoryPoints ?? 0} victory points. How to win`}
        >
          {view.players[view.viewerPlayerId]?.victoryPoints ?? 0} VP
          <span className="btn-label">
            {' '}
            · rival{' '}
            {Math.max(
              0,
              ...view.playerIds
                .filter((pid) => pid !== view.viewerPlayerId)
                .map((pid) => view.players[pid]!.victoryPoints),
            )}
          </span>
        </button>
        <button
          type="button"
          className="btn-bar"
          disabled={!canUndo}
          onClick={onUndo}
          title="Undo last reversible action"
          aria-label="Undo"
        >
          <UndoIcon size={13} />
          <span className="btn-label">Undo</span>
        </button>

        <div className="menu-anchor" ref={menuRef}>
          <button
            type="button"
            className={`btn-bar ${menuOpen ? 'btn-bar--active' : ''}`}
            data-testid="game-menu-btn"
            aria-label="Menu"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls="game-menu-dropdown"
            onClick={() => setMenuOpen((o) => !o)}
          >
            <MenuIcon size={13} />
            <span className="btn-label">Menu</span>
          </button>
          {menuOpen && (
            <div
              id="game-menu-dropdown"
              className="dropdown-menu"
              role="menu"
              data-testid="game-menu-dropdown"
              onKeyDown={(e) => {
                const items = Array.from(
                  e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
                );
                const curIdx = items.indexOf(document.activeElement as HTMLButtonElement);
                if (e.key === 'ArrowDown' && items.length > 0) {
                  e.preventDefault();
                  items[(curIdx + 1) % items.length]!.focus();
                } else if (e.key === 'ArrowUp' && items.length > 0) {
                  e.preventDefault();
                  items[(curIdx - 1 + items.length) % items.length]!.focus();
                }
              }}
            >
              <button type="button" role="menuitem" onClick={() => runMenuAction(onSave)}>
                Save to Slot A
              </button>
              <button type="button" role="menuitem" onClick={() => runMenuAction(onLoad)}>
                Load Slot A
              </button>
              <div className="dropdown-divider" />
              <button type="button" role="menuitem" onClick={() => runMenuAction(onExport)}>
                Export Save JSON
              </button>
              <button type="button" role="menuitem" onClick={() => runMenuAction(onImportClick)}>
                Import Save JSON
              </button>
              <div className="dropdown-divider" />
              <button type="button" role="menuitem" onClick={() => runMenuAction(onOpenNewGame)}>
                New Game…
              </button>
              <button type="button" role="menuitem" onClick={() => runMenuAction(onOpenHelp)}>
                How to Win
              </button>
              <div className="dropdown-divider" />
              <button type="button" role="menuitem" onClick={() => runMenuAction(onToggleDevTools)}>
                {devTools ? 'Hide' : 'Show'} Developer Tools
              </button>
              {devTools && (
                <>
                  <button type="button" role="menuitem" onClick={() => runMenuAction(onOpenScenarios)}>
                    Dev Scenarios…
                  </button>
                  <button type="button" role="menuitem" onClick={() => runMenuAction(onExportRegression)}>
                    Export Regression Test
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          className={`btn-bar ${drawerOpen ? 'btn-bar--active' : ''}`}
          data-testid="toggle-drawer-btn"
          onClick={onToggleDrawer}
          aria-pressed={drawerOpen}
          aria-label={drawerOpen ? 'Hide side panel' : 'Show side panel'}
          title={drawerOpen ? 'Hide side panel' : 'Show side panel'}
        >
          <PanelRightIcon size={14} />
        </button>
      </div>
    </header>
  );
};
