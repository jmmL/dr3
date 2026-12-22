import React, { useCallback, useRef, useState } from 'react';
import { HexBoard } from '@/ui/components/HexBoard';
import { TurnHud } from '@/ui/components/TurnHud';
import { Sidebar } from '@/ui/components/Sidebar';
import { NewGameModal } from '@/ui/components/NewGameModal';
import { DevScenariosModal } from '@/ui/components/DevScenariosModal';
import { MoveConfirmCard } from '@/ui/components/MoveConfirmCard';
import { RecapCard } from '@/ui/components/RecapCard';
import { HowToWinModal } from '@/ui/components/HowToWinModal';
import { ConfirmModal, type ConfirmRequest } from '@/ui/components/Modal';
import { useDevTools } from '@/ui/useDevTools';
import type { HexCoord } from '@/engine/types';
import { HUMAN_PLAYER_ID, useGameSession } from '@/ui/useGameSession';

export const App: React.FC = () => {
  const session = useGameSession();
  const [showNewGame, setShowNewGame] = useState(session.isFirstVisit);
  const [showHelp, setShowHelp] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [focusRequest, setFocusRequest] = useState<HexCoord | null>(null);
  const devTools = useDevTools();
  const closeConfirm = useCallback(() => setConfirm(null), []);
  const closeHelp = useCallback(() => setShowHelp(false), []);
  const [showScenarios, setShowScenarios] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [hoveredHexKey, setHoveredHexKey] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  /** Asks first when going ahead would overwrite progress in the autosave. */
  const replaceGame = (confirmLabel: string, action: () => void) => {
    if (!session.hasUnsavedProgress) {
      action();
      return;
    }
    setConfirm({
      title: 'Replace your current game?',
      message:
        'This overwrites the autosave. To keep this game, cancel and choose Save to Slot A in the menu first.',
      confirmLabel,
      onConfirm: action,
    });
  };

  const handleImportFile: React.ChangeEventHandler<HTMLInputElement> = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      session.importJson(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.readAsText(file);
    event.target.value = '';
  };

  return (
    <div className="app-shell">
      <a href="#game-controls" className="skip-link">
        Skip to game controls
      </a>
      <TurnHud
        view={session.view}
        catalog={session.catalog}
        canUndo={session.canUndo}
        cpuThinking={session.cpuThinking}
        drawerOpen={drawerOpen}
        onToggleDrawer={() => setDrawerOpen((o) => !o)}
        onUndo={session.undo}
        onSave={session.save}
        onLoad={() => replaceGame('Load Slot A', session.load)}
        onExport={session.exportJson}
        onExportRegression={session.exportRegressionTest}
        onImportClick={() => replaceGame('Choose a file', () => fileInputRef.current?.click())}
        onOpenScenarios={() => setShowScenarios(true)}
        onOpenNewGame={() => setShowNewGame(true)}
        onOpenHelp={() => setShowHelp(true)}
        devTools={devTools.enabled}
        onToggleDevTools={devTools.toggle}
      />

      <main className="workspace" aria-label="Game workspace">
        <HexBoard
          view={session.view}
          catalog={session.catalog}
          selectedHex={session.selectedHex}
          focusHex={session.focusHex}
          drawerOpen={drawerOpen}
          reachableDestinations={session.reachableDestinations}
          highlightedHexCosts={session.highlightedHexCosts}
          attackableHexKeys={session.attackableHexKeys}
          previewDestination={session.pendingMove?.destination}
          recapHexes={session.recap.items.flatMap((item) => item.hexes)}
          focusRequest={focusRequest}
          devTools={devTools.enabled}
          onSelectHex={session.handleSelectHex}
          onHoverHexKey={setHoveredHexKey}
        />
        {session.recap.items.length > 0 && (
          <RecapCard
            items={session.recap.items}
            onShow={(coord) => setFocusRequest({ ...coord })}
            onDismiss={session.recap.dismiss}
          />
        )}
        {session.pendingMove && (
          <MoveConfirmCard
            catalog={session.catalog}
            route={session.pendingMove.route}
            unitCount={session.pendingMove.unitCount}
            onConfirm={session.confirmMove}
            onCancel={session.cancelMove}
          />
        )}
        {drawerOpen && (
          <Sidebar
            view={session.view}
            catalog={session.catalog}
            humanPlayerId={HUMAN_PLAYER_ID}
            selectedHex={session.selectedHex}
            selectedCounterIds={session.selectedCounterIds}
            hoveredHexKey={hoveredHexKey}
            reachableDestinations={session.reachableDestinations}
            attackableHexKeys={session.attackableHexKeys}
            statusMessage={session.statusMessage}
            isHumanTurn={session.isHumanTurn}
            eligibleSiegeCastles={session.eligibleSiegeCastles}
            eligibleRegularReplacements={session.eligibleRegularReplacements}
            eligibleMercenaryReserves={session.eligibleMercenaryReserves}
            friendlyCastleHexes={session.friendlyCastleHexes}
            friendlyPortHexes={session.friendlyPortHexes}
            onToggleCounterSelection={session.toggleCounterSelection}
            onSelectAllInHex={(ids) => session.setSelectedCounterIds([...ids])}
            onDispatch={session.dispatchAction}
            canStillAttack={session.canStillAttack}
            onConfirmRequest={setConfirm}
          />
        )}
      </main>

      <input
        ref={fileInputRef}
        type="file"
        accept="application/json"
        style={{ display: 'none' }}
        onChange={handleImportFile}
      />

      {showNewGame && (
        <NewGameModal
          catalog={session.catalog}
          showSeed={devTools.enabled}
          onStart={(opts) => {
            replaceGame('Start new game', () => {
              session.startNewGame(opts);
              setShowNewGame(false);
            });
          }}
          onClose={() => setShowNewGame(false)}
        />
      )}

      {showScenarios && (
        <DevScenariosModal
          onSelectScenario={(id) => {
            replaceGame('Load scenario', () => {
              session.loadScenario(id);
              setShowScenarios(false);
            });
          }}
          onClose={() => setShowScenarios(false)}
        />
      )}
      {showHelp && (
        <HowToWinModal view={session.view} catalog={session.catalog} onClose={closeHelp} />
      )}

      {confirm && <ConfirmModal request={confirm} onClose={closeConfirm} />}
    </div>
  );
};
