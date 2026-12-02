import React, { useEffect, useRef, useState } from 'react';
import type { PlayerView, ReferenceCatalog, TurnStage } from '@/engine/types';
import { MAX_ROUNDS, TURN_STAGES } from '@/engine/types';
import { MenuIcon, PanelRightIcon, UndoIcon } from './Icons';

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
          {activeFaction && (
            <span className="faction-swatch" style={{ backgroundColor: activeFaction.color }} />
          )}
          <span>
            {view.phase === 'gameover'
              ? 'Campaign Complete'
              : cpuThinking
                ? `${activePlayer?.name ?? 'CPU'} (${activeFaction?.name ?? ''})…`
                : `${activePlayer?.name ?? ''} · ${activeFaction?.name ?? ''}`}
          </span>
        </span>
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
          className="btn-bar"
          disabled={!canUndo}
          onClick={onUndo}
          title="Undo last reversible action"
        >
          <UndoIcon size={13} />
          <span>Undo</span>
        </button>

        <div className="menu-anchor" ref={menuRef}>
          <button
            type="button"
            className={`btn-bar ${menuOpen ? 'btn-bar--active' : ''}`}
            data-testid="game-menu-btn"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((o) => !o)}
          >
            <MenuIcon size={13} />
            <span>Menu</span>
          </button>
          {menuOpen && (
            <div className="dropdown-menu" role="menu" data-testid="game-menu-dropdown">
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
              <button type="button" role="menuitem" onClick={() => runMenuAction(onExportRegression)}>
                Export Regression Test
              </button>
              <button type="button" role="menuitem" onClick={() => runMenuAction(onImportClick)}>
                Import Save JSON
              </button>
              <div className="dropdown-divider" />
              <button type="button" role="menuitem" onClick={() => runMenuAction(onOpenScenarios)}>
                Dev Scenarios…
              </button>
              <button type="button" role="menuitem" onClick={() => runMenuAction(onOpenNewGame)}>
                New Game…
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          className={`btn-bar ${drawerOpen ? 'btn-bar--active' : ''}`}
          data-testid="toggle-drawer-btn"
          onClick={onToggleDrawer}
          aria-pressed={drawerOpen}
          title={drawerOpen ? 'Hide side panel' : 'Show side panel'}
        >
          <PanelRightIcon size={14} />
        </button>
      </div>
    </header>
  );
};
