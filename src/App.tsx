import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadReferenceCatalog } from '@/data/load-refs';
import { createInitialGameState } from '@/engine/rules/setup';
import { applyAction } from '@/engine/reduce';
import { getPlayerView } from '@/engine/view';
import { getActivePlayerId } from '@/engine/rules/turns';
import { listLegalZornPlacementHexes, computeRemainingZornHexes } from '@/engine/rules/deployment';
import { pickCpuActionFromState } from '@/ai/cpu-driver';
import {
  createUndoHistory,
  deserializeSave,
  loadFromLocalStorage,
  popUndo,
  recordUndoTransition,
  saveToLocalStorage,
  serializeSave,
} from '@/persistence/save-load';
import type { FactionId, GameAction, GameState, HexCoord } from '@/engine/types';
import { hexKey } from '@/engine/types';
import { HexBoard } from '@/ui/components/HexBoard';
import { TurnHud } from '@/ui/components/TurnHud';
import { Sidebar } from '@/ui/components/Sidebar';
import { NewGameModal } from '@/ui/components/NewGameModal';

const HUMAN_PLAYER_ID = 'p0';
const CPU_PLAYER_ID = 'p1';

function buildDefaultState(
  humanFaction: FactionId | undefined = 'hothior',
  cpuFaction: FactionId | undefined = 'mivior',
  seed = 'dr3-default-seed',
): GameState {
  const catalog = loadReferenceCatalog();
  const result = createInitialGameState(
    {
      seed,
      players: [
        { id: HUMAN_PLAYER_ID, name: 'You', isCpu: false, homeFactionId: humanFaction },
        { id: CPU_PLAYER_ID, name: 'CPU', isCpu: true, homeFactionId: cpuFaction },
      ],
    },
    catalog,
  );
  if (!result.ok) {
    throw new Error(result.reason);
  }
  return result.value;
}

declare global {
  interface Window {
    __DR3_DEBUG__?: {
      getState: () => GameState;
      getPlayerView: () => ReturnType<typeof getPlayerView>;
    };
  }
}

export const App: React.FC = () => {
  const catalog = useMemo(() => loadReferenceCatalog(), []);
  const [state, setState] = useState<GameState>(() => buildDefaultState());
  const [undoHistory, setUndoHistory] = useState(() => createUndoHistory());
  const [selectedHex, setSelectedHex] = useState<HexCoord | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [showNewGame, setShowNewGame] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const view = useMemo(() => getPlayerView(state, HUMAN_PLAYER_ID), [state]);
  const activePlayerId = getActivePlayerId(state);
  const activePlayer = activePlayerId ? state.players[activePlayerId] : null;
  const isHumanTurn = activePlayerId === HUMAN_PLAYER_ID;
  const isCpuTurn = Boolean(activePlayer?.isCpu && state.phase !== 'gameover');

  useEffect(() => {
    window.__DR3_DEBUG__ = {
      getState: () => state,
      getPlayerView: () => view,
    };
    return () => {
      delete window.__DR3_DEBUG__;
    };
  }, [state, view]);

  const dispatchAction = useCallback(
    (action: GameAction, trackUndo: boolean) => {
      setState((prev) => {
        const result = applyAction(prev, action, catalog);
        if (!result.ok) {
          setStatusMessage(result.reason);
          return prev;
        }
        setStatusMessage(null);
        if (trackUndo) {
          setUndoHistory((hist) => recordUndoTransition(hist, prev, result.value));
        } else {
          setUndoHistory(createUndoHistory());
        }
        return result.value;
      });
    },
    [catalog],
  );

  // Automatic CPU step execution whenever it is the CPU's turn
  useEffect(() => {
    if (!isCpuTurn || !activePlayerId) return;
    const timer = window.setTimeout(() => {
      const action = pickCpuActionFromState(state, activePlayerId, catalog);
      if (action) {
        dispatchAction(action, false);
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [isCpuTurn, activePlayerId, state, catalog, dispatchAction]);

  const highlightedHexKeys = useMemo(() => {
    const keys = new Set<string>();
    const pending = view.pendingDecision;
    if (pending && pending.kind === 'zorn_deployment' && pending.playerId === HUMAN_PLAYER_ID) {
      const remaining = pending.counterIds.length - pending.placedHexes.length;
      const legal = listLegalZornPlacementHexes(catalog, pending.placedHexes).filter((coord) => {
        if (remaining <= 1) return true;
        return computeRemainingZornHexes(catalog, [...pending.placedHexes, coord], remaining - 1) !== null;
      });
      for (const coord of legal) {
        keys.add(hexKey(coord.col, coord.row));
      }
    }
    return keys;
  }, [view.pendingDecision, catalog]);

  const handleSelectHex = useCallback(
    (coord: HexCoord) => {
      setSelectedHex(coord);
      const pending = state.pendingDecisions[0];
      if (pending && pending.kind === 'zorn_deployment' && pending.playerId === HUMAN_PLAYER_ID) {
        dispatchAction(
          { type: 'placeZornUnit', playerId: HUMAN_PLAYER_ID, col: coord.col, row: coord.row },
          true,
        );
      }
    },
    [state.pendingDecisions, dispatchAction],
  );

  const handleStartNewGame = (opts: {
    humanFaction?: FactionId;
    cpuFaction?: FactionId;
    seed: string;
  }) => {
    const next = buildDefaultState(opts.humanFaction, opts.cpuFaction, opts.seed);
    setState(next);
    setUndoHistory(createUndoHistory());
    setSelectedHex(null);
    setStatusMessage('Started new campaign.');
    setShowNewGame(false);
  };

  const handleUndo = () => {
    const popped = popUndo(undoHistory);
    if (!popped) return;
    setState(popped.state);
    setUndoHistory(popped.history);
    setStatusMessage('Undid last action.');
  };

  const handleSave = () => {
    const res = saveToLocalStorage(state);
    setStatusMessage(res.ok ? 'Saved game to Slot A.' : res.reason);
  };

  const handleLoad = () => {
    const res = loadFromLocalStorage(catalog);
    if (!res.ok) {
      setStatusMessage(res.reason);
      return;
    }
    setState(res.value);
    setUndoHistory(createUndoHistory());
    setStatusMessage('Loaded game from Slot A.');
  };

  const handleExport = () => {
    const json = serializeSave(state);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `dr3-round-${state.round}.json`;
    link.click();
    URL.revokeObjectURL(url);
    setStatusMessage('Exported save file.');
  };

  const handleImportFile: React.ChangeEventHandler<HTMLInputElement> = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      const res = deserializeSave(text, catalog);
      if (!res.ok) {
        setStatusMessage(res.reason);
        return;
      }
      setState(res.value);
      setUndoHistory(createUndoHistory());
      setStatusMessage('Imported save file.');
    };
    reader.readAsText(file);
    event.target.value = '';
  };

  return (
    <div className="app-shell">
      <TurnHud
        view={view}
        catalog={catalog}
        canUndo={undoHistory.past.length > 0 && isHumanTurn}
        isHumanTurn={isHumanTurn}
        cpuThinking={isCpuTurn}
        onAdvanceStage={() =>
          dispatchAction({ type: 'advanceStage', playerId: HUMAN_PLAYER_ID }, true)
        }
        onEndTurn={() =>
          dispatchAction({ type: 'endPlayerTurn', playerId: HUMAN_PLAYER_ID }, false)
        }
        onUndo={handleUndo}
        onSave={handleSave}
        onLoad={handleLoad}
        onExport={handleExport}
        onImportClick={() => fileInputRef.current?.click()}
        onOpenNewGame={() => setShowNewGame(true)}
      />

      <main className="workspace-grid">
        <HexBoard
          view={view}
          catalog={catalog}
          selectedHex={selectedHex}
          highlightedHexKeys={highlightedHexKeys}
          onSelectHex={handleSelectHex}
        />
        <Sidebar
          view={view}
          catalog={catalog}
          selectedHex={selectedHex}
          statusMessage={statusMessage}
          isHumanTurn={isHumanTurn}
          onAutoDeployZorn={() =>
            dispatchAction({ type: 'autoPlaceZornUnits', playerId: HUMAN_PLAYER_ID }, true)
          }
        />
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
          catalog={catalog}
          onStart={handleStartNewGame}
          onClose={() => setShowNewGame(false)}
        />
      )}
    </div>
  );
};
