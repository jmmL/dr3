import React, { useRef, useState } from 'react';
import { HexBoard } from '@/ui/components/HexBoard';
import { TurnHud } from '@/ui/components/TurnHud';
import { Sidebar } from '@/ui/components/Sidebar';
import { NewGameModal } from '@/ui/components/NewGameModal';
import { DevScenariosModal } from '@/ui/components/DevScenariosModal';
import { MoveConfirmCard } from '@/ui/components/MoveConfirmCard';
import { HUMAN_PLAYER_ID, useGameSession } from '@/ui/useGameSession';

export const App: React.FC = () => {
  const session = useGameSession();
  const [showNewGame, setShowNewGame] = useState(false);
  const [showScenarios, setShowScenarios] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [hoveredHexKey, setHoveredHexKey] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
        onLoad={session.load}
        onExport={session.exportJson}
        onExportRegression={session.exportRegressionTest}
        onImportClick={() => fileInputRef.current?.click()}
        onOpenScenarios={() => setShowScenarios(true)}
        onOpenNewGame={() => setShowNewGame(true)}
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
          onSelectHex={session.handleSelectHex}
          onHoverHexKey={setHoveredHexKey}
        />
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
          onStart={(opts) => {
            session.startNewGame(opts);
            setShowNewGame(false);
          }}
          onClose={() => setShowNewGame(false)}
        />
      )}

      {showScenarios && (
        <DevScenariosModal
          onSelectScenario={(id) => {
            session.loadScenario(id);
            setShowScenarios(false);
          }}
          onClose={() => setShowScenarios(false)}
        />
      )}
    </div>
  );
};
