import React, { useRef, useState } from 'react';
import { HexBoard } from '@/ui/components/HexBoard';
import { TurnHud } from '@/ui/components/TurnHud';
import { Sidebar } from '@/ui/components/Sidebar';
import { NewGameModal } from '@/ui/components/NewGameModal';
import { HUMAN_PLAYER_ID, useGameSession } from '@/ui/useGameSession';

export const App: React.FC = () => {
  const session = useGameSession();
  const [showNewGame, setShowNewGame] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(true);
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
      <TurnHud
        view={session.view}
        catalog={session.catalog}
        canUndo={session.canUndo}
        cpuThinking={session.isCpuTurn}
        drawerOpen={drawerOpen}
        onToggleDrawer={() => setDrawerOpen((o) => !o)}
        onUndo={session.undo}
        onSave={session.save}
        onLoad={session.load}
        onExport={session.exportJson}
        onImportClick={() => fileInputRef.current?.click()}
        onOpenNewGame={() => setShowNewGame(true)}
      />

      <main className={`workspace ${drawerOpen ? 'workspace--with-drawer' : 'workspace--full-map'}`}>
        <HexBoard
          view={session.view}
          catalog={session.catalog}
          selectedHex={session.selectedHex}
          focusHex={session.focusHex}
          reachableDestinations={session.reachableDestinations}
          highlightedHexCosts={session.highlightedHexCosts}
          attackableHexKeys={session.attackableHexKeys}
          onSelectHex={session.handleSelectHex}
        />
        {drawerOpen && (
          <Sidebar
            view={session.view}
            catalog={session.catalog}
            humanPlayerId={HUMAN_PLAYER_ID}
            selectedHex={session.selectedHex}
            selectedCounterIds={session.selectedCounterIds}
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
    </div>
  );
};
