import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadReferenceCatalog } from '@/data/load-refs';
import { createInitialGameState } from '@/engine/rules/setup';
import { applyAction } from '@/engine/reduce';
import { getLegalActions } from '@/engine/legal';
import { getPlayerView } from '@/engine/view';
import { CpuWorkerClient } from '@/ai/cpu-worker-client';
import { getActivePlayerId } from '@/engine/rules/turns';
import {
  computeRemainingZornHexes,
  listLegalZornPlacementHexes,
} from '@/engine/rules/deployment';
import {
  listEligibleMercenaryReserves,
  listEligibleRegularReplacements,
  listFriendlyMercenaryPlacementHexes,
} from '@/engine/rules/events';
import {
  explainMovementRoute,
  findReachableHexes,
  getCountersAtHex,
  type ReachableDestination,
} from '@/engine/map/pathfinding';
import { canCounterMoveThisTurn } from '@/engine/rules/movement';
import { evaluateSiegeRequirements } from '@/engine/rules/siege';
import { buildDevScenario, type DevScenarioId } from '@/engine/scenarios/dev-scenarios';
import {
  buildRegressionTestFixture,
  createUndoHistory,
  deserializeSave,
  loadFromLocalStorage,
  popUndo,
  readAutosave,
  recordUndoTransition,
  saveToLocalStorage,
  serializeSave,
  writeAutosave,
} from '@/persistence/save-load';
import type { Counter, CounterId, GameAction, GameState, HexCoord, PlayerConfig } from '@/engine/types';
import { buildPlayerConfigs, HUMAN_PLAYER_ID, type NewGameOptions } from './new-game';
import { hexKey } from '@/engine/types';
import { hasOpenAttack, listAttackableHexKeys } from './attack-targets';
import { useTurnRecap } from './useTurnRecap';

export { HUMAN_PLAYER_ID };

/** The game shown on a first visit, before anyone has chosen their opponents. */
const DEFAULT_PLAYERS: readonly PlayerConfig[] = [
  { id: HUMAN_PLAYER_ID, name: 'You', isCpu: false, homeFactionId: 'hothior' },
  { id: 'p1', name: 'CPU', isCpu: true, homeFactionId: 'mivior' },
];

function buildInitialState(
  players: readonly PlayerConfig[] = DEFAULT_PLAYERS,
  seed = 'dr3-default-seed',
  allowPlayerReentry = false,
): GameState {
  const catalog = loadReferenceCatalog();
  const result = createInitialGameState(
    { seed, players, options: { allowPlayerReentry } },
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

export function useGameSession() {
  const catalog = useMemo(() => loadReferenceCatalog(), []);
  const [restored] = useState(() => readAutosave(catalog));
  const [state, setState] = useState<GameState>(() =>
    restored?.ok ? restored.value : buildInitialState(),
  );
  const [undoHistory, setUndoHistory] = useState(() => createUndoHistory());
  const [selectedHex, setSelectedHex] = useState<HexCoord | null>(null);
  const [selectedCounterIds, setSelectedCounterIds] = useState<CounterId[]>([]);
  const [statusMessage, setStatusMessage] = useState<string | null>(() => {
    if (!restored) return null;
    if (!restored.ok) return `Could not resume your last game: ${restored.reason}`;
    return restored.value.revision > 0 ? 'Resumed your last game.' : null;
  });
  // A tapped move awaiting confirmation; stale once the state or selection changes.
  const [moveDraft, setMoveDraft] = useState<{
    readonly to: HexCoord;
    readonly state: GameState;
    readonly counterIds: readonly CounterId[];
  } | null>(null);
  const [cpuThinking, setCpuThinking] = useState(false);
  const skipNextSelectionClearRef = useRef(false);
  const workerClientRef = useRef<CpuWorkerClient | null>(null);
  if (!workerClientRef.current) {
    workerClientRef.current = new CpuWorkerClient(catalog);
  }

  useEffect(() => {
    return () => {
      workerClientRef.current?.dispose();
    };
  }, []);

  useEffect(() => {
    const res = writeAutosave(state);
    if (!res.ok) setStatusMessage(res.reason);
  }, [state]);

  const view = useMemo(() => getPlayerView(state, HUMAN_PLAYER_ID), [state]);
  const recap = useTurnRecap(state, HUMAN_PLAYER_ID, catalog);
  // Revision at the last start, load or save; anything later would be lost by replacing the game.
  const [savedRevision, setSavedRevision] = useState(0);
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

  useEffect(() => {
    if (!isCpuTurn || !activePlayerId) {
      setCpuThinking(false);
      return;
    }
    const client = workerClientRef.current!;
    let cancelled = false;
    setCpuThinking(true);
    const expectedRevision = state.revision;
    const cpuView = getPlayerView(state, activePlayerId);
    const legalActions = getLegalActions(state, activePlayerId, catalog);
    let minDelayTimer: number | null = null;
    const delayPromise = new Promise<void>((resolve) => {
      minDelayTimer = window.setTimeout(resolve, 120);
    });

    void Promise.all([client.requestAction(cpuView, legalActions), delayPromise]).then(([action]) => {
      if (cancelled) return;
      if (!action) {
        setCpuThinking(false);
        return;
      }
      setState((prev) => {
        if (prev.revision !== expectedRevision) return prev;
        const result = applyAction(prev, action, catalog);
        if (!result.ok) {
          setStatusMessage(result.reason);
          return prev;
        }
        setStatusMessage(null);
        setUndoHistory(createUndoHistory());
        return result.value;
      });
    });

    return () => {
      cancelled = true;
      if (minDelayTimer !== null) window.clearTimeout(minDelayTimer);
      client.cancelPending();
    };
  }, [isCpuTurn, activePlayerId, state, catalog]);

  useEffect(() => {
    if (skipNextSelectionClearRef.current) {
      skipNextSelectionClearRef.current = false;
      return;
    }
    setSelectedCounterIds([]);
  }, [state.stage, state.round, activePlayerId]);

  const reachableDestinations = useMemo(() => {
    if (!isHumanTurn || state.stage !== 'movement' || state.pendingDecisions.length > 0) {
      return new Map<string, ReachableDestination>();
    }
    const rawSelected = selectedCounterIds
      .map((id) => state.counters[id])
      .filter((c): c is Counter => Boolean(c));
    if (rawSelected.length === 0) return new Map<string, ReachableDestination>();
    const firstLoc = rawSelected[0]!.location;
    const allSameHex =
      firstLoc.kind === 'hex' &&
      rawSelected.every(
        (c) =>
          c.location.kind === 'hex' &&
          c.location.col === firstLoc.col &&
          c.location.row === firstLoc.row,
      );
    const sameHexMonarch = allSameHex
      ? rawSelected.find((c) => c.type === 'monarch' && c.ownerPlayerId === HUMAN_PLAYER_ID)
      : undefined;
    const counters = rawSelected.filter(
      (c) =>
        canCounterMoveThisTurn(
          state,
          c,
          HUMAN_PLAYER_ID,
          sameHexMonarch ? { withMonarchId: sameHexMonarch.id } : undefined,
        ).ok,
    );
    if (counters.length === 0) return new Map<string, ReachableDestination>();
    const hasFleet = counters.some((c) => c.type === 'fleet');
    const hasLand = counters.some((c) => c.type !== 'fleet');
    if (hasFleet && hasLand) return new Map<string, ReachableDestination>();

    return findReachableHexes(state, catalog, HUMAN_PLAYER_ID, counters);
  }, [isHumanTurn, state, selectedCounterIds, catalog]);

  const highlightedHexCosts = useMemo(() => {
    const map = new Map<string, number | null>();
    const pending = view.pendingDecision;
    if (pending?.kind === 'zorn_deployment' && pending.playerId === HUMAN_PLAYER_ID) {
      const remaining = pending.counterIds.length - pending.placedHexes.length;
      const legal = listLegalZornPlacementHexes(catalog, pending.placedHexes).filter((coord) => {
        if (remaining <= 1) return true;
        return computeRemainingZornHexes(catalog, [...pending.placedHexes, coord], remaining - 1) !== null;
      });
      for (const coord of legal) map.set(hexKey(coord.col, coord.row), null);
      return map;
    }
    if (pending?.kind === 'combat_retreat_choice' && pending.playerId === HUMAN_PLAYER_ID) {
      for (const coord of pending.legalDestinations) map.set(hexKey(coord.col, coord.row), null);
      return map;
    }
    if (pending?.playerId === HUMAN_PLAYER_ID) {
      if (pending.kind === 'event_loss_choice' || pending.kind === 'combat_casualty_choice') {
        for (const id of pending.eligibleCounterIds) {
          const loc = view.counters[id]?.location;
          if (loc?.kind === 'hex') map.set(hexKey(loc.col, loc.row), null);
        }
      }
      if (pending.kind === 'event_replacement_choice' && pending.allowMercenary) {
        const reserves = listEligibleMercenaryReserves(view, HUMAN_PLAYER_ID);
        const fleets = reserves.filter((id) => view.counters[id]?.type === 'fleet').length;
        const coords = [
          ...(reserves.length > fleets
            ? listFriendlyMercenaryPlacementHexes(view, HUMAN_PLAYER_ID, false)
            : []),
          ...(fleets > 0 ? listFriendlyMercenaryPlacementHexes(view, HUMAN_PLAYER_ID, true) : []),
        ];
        for (const coord of coords) map.set(hexKey(coord.col, coord.row), null);
      }
    }
    for (const [k, dest] of reachableDestinations.entries()) {
      map.set(k, dest.cost);
    }
    return map;
  }, [view, reachableDestinations, catalog]);

  const attackableHexKeys = useMemo(() => {
    if (
      !isHumanTurn ||
      state.stage !== 'combat' ||
      state.turnState.declarationsClosed ||
      state.pendingDecisions.length > 0
    ) {
      return new Set<string>();
    }
    const units = selectedCounterIds
      .map((id) => state.counters[id])
      .filter((c): c is Counter => Boolean(c));
    return listAttackableHexKeys(state, catalog, HUMAN_PLAYER_ID, units);
  }, [isHumanTurn, state, selectedCounterIds, catalog]);

  const canStillAttack = useMemo(
    () =>
      isHumanTurn &&
      state.stage === 'combat' &&
      state.turnState.declaredAttacks.length === 0 &&
      hasOpenAttack(state, catalog, HUMAN_PLAYER_ID),
    [isHumanTurn, state, catalog],
  );

  const focusHex = useMemo<HexCoord>(() => {
    if (selectedHex) return selectedHex;
    const humanFaction = state.players[HUMAN_PLAYER_ID]!.homeFactionId;
    const monarch = Object.values(state.counters).find(
      (c) => c.factionId === humanFaction && c.type === 'monarch' && c.location.kind === 'hex',
    );
    if (monarch?.location.kind === 'hex') {
      return { col: monarch.location.col, row: monarch.location.row };
    }
    return catalog.factions.get(humanFaction)!.capitalCoord;
  }, [selectedHex, state.players, state.counters, catalog.factions]);

  const pendingMove = useMemo(() => {
    if (!moveDraft || moveDraft.state !== state || moveDraft.counterIds !== selectedCounterIds) {
      return null;
    }
    const destination = reachableDestinations.get(hexKey(moveDraft.to.col, moveDraft.to.row));
    if (!destination) return null;
    const counters = selectedCounterIds
      .map((id) => state.counters[id])
      .filter((c): c is Counter => Boolean(c));
    const route = explainMovementRoute(state, catalog, HUMAN_PLAYER_ID, counters, destination);
    return route ? { to: moveDraft.to, destination, route, unitCount: counters.length } : null;
  }, [moveDraft, state, selectedCounterIds, reachableDestinations, catalog]);

  const performMove = useCallback(
    (coord: HexCoord) => {
      dispatchAction(
        { type: 'moveCounters', playerId: HUMAN_PLAYER_ID, counterIds: selectedCounterIds, to: coord },
        true,
      );
      setMoveDraft(null);
      setSelectedHex(coord);
      setSelectedCounterIds([]);
    },
    [dispatchAction, selectedCounterIds],
  );

  const handleSelectHex = useCallback(
    (coord: HexCoord, options?: { readonly preview?: boolean }) => {
      const clickedKey = hexKey(coord.col, coord.row);
      const pending = state.pendingDecisions[0];

      if (pending?.kind === 'zorn_deployment' && pending.playerId === HUMAN_PLAYER_ID) {
        setSelectedHex(coord);
        dispatchAction(
          { type: 'placeZornUnit', playerId: HUMAN_PLAYER_ID, col: coord.col, row: coord.row },
          true,
        );
        return;
      }

      if (
        isHumanTurn &&
        state.stage === 'movement' &&
        selectedCounterIds.length > 0 &&
        reachableDestinations.has(clickedKey)
      ) {
        const isSecondTap =
          pendingMove?.to.col === coord.col && pendingMove.to.row === coord.row;
        if (options?.preview && !isSecondTap) {
          setMoveDraft({ to: coord, state, counterIds: selectedCounterIds });
          return;
        }
        performMove(coord);
        return;
      }

      if (
        isHumanTurn &&
        state.stage === 'combat' &&
        !state.turnState.declarationsClosed &&
        selectedCounterIds.length > 0 &&
        attackableHexKeys.has(clickedKey)
      ) {
        dispatchAction(
          {
            type: 'declareAttack',
            playerId: HUMAN_PLAYER_ID,
            attackerCounterIds: selectedCounterIds,
            targetHex: coord,
          },
          true,
        );
        setSelectedCounterIds([]);
        setSelectedHex(coord);
        return;
      }

      setMoveDraft(null);
      setSelectedHex(coord);
      if (isHumanTurn && (state.stage === 'movement' || state.stage === 'combat')) {
        const mine = getCountersAtHex(state, coord.col, coord.row).filter(
          (c) => c.ownerPlayerId === HUMAN_PLAYER_ID && c.type !== 'ambassador',
        );
        const landMine = mine.filter((c) => c.type !== 'fleet');
        const fleetMine = mine.filter((c) => c.type === 'fleet');
        const autoPick = landMine.length > 0 ? landMine : fleetMine;
        setSelectedCounterIds(autoPick.map((c) => c.id));
      }
    },
    [
      state,
      isHumanTurn,
      selectedCounterIds,
      reachableDestinations,
      attackableHexKeys,
      dispatchAction,
      pendingMove,
      performMove,
    ],
  );

  const eligibleSiegeCastles = useMemo(() => {
    if (!isHumanTurn || (state.stage !== 'movement' && state.stage !== 'combat')) return [];
    return Object.values(state.castles)
      .filter(
        (cas) =>
          !cas.plundered &&
          cas.controlledByPlayerId !== HUMAN_PLAYER_ID &&
          !state.activeSieges[cas.id] &&
          evaluateSiegeRequirements(state, catalog, HUMAN_PLAYER_ID, cas.id).ok,
      )
      .map((cas) => cas.id);
  }, [isHumanTurn, state, catalog]);

  const startNewGame = (opts: NewGameOptions) => {
    workerClientRef.current?.cancelPending();
    setCpuThinking(false);
    const next = buildInitialState(
      buildPlayerConfigs(opts),
      opts.seed,
      opts.allowPlayerReentry,
    );
    setState(next);
    setSavedRevision(next.revision);
    recap.reset(0);
    setUndoHistory(createUndoHistory());
    setSelectedHex(null);
    setSelectedCounterIds([]);
    setStatusMessage('Started new campaign.');
  };

  const undo = () => {
    const popped = popUndo(undoHistory);
    if (!popped) return;
    workerClientRef.current?.cancelPending();
    setCpuThinking(false);
    setState(popped.state);
    setUndoHistory(popped.history);
    setSelectedCounterIds([]);
    setStatusMessage('Undid last action.');
  };

  const save = () => {
    const res = saveToLocalStorage(state);
    if (res.ok) setSavedRevision(state.revision);
    setStatusMessage(res.ok ? 'Saved game to Slot A.' : res.reason);
  };

  const load = () => {
    const res = loadFromLocalStorage(catalog);
    if (!res.ok) {
      setStatusMessage(res.reason);
      return;
    }
    workerClientRef.current?.cancelPending();
    setCpuThinking(false);
    setState(res.value);
    setUndoHistory(createUndoHistory());
    setSelectedCounterIds([]);
    setSavedRevision(res.value.revision);
    recap.reset(null);
    setStatusMessage('Loaded game from Slot A.');
  };

  const exportJson = () => {
    const json = serializeSave(state);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `dr3-round-${state.round}.json`;
    link.click();
    URL.revokeObjectURL(url);
    setSavedRevision(state.revision);
    setStatusMessage('Exported save file.');
  };

  const importJson = (text: string) => {
    const res = deserializeSave(text, catalog);
    if (!res.ok) {
      setStatusMessage(res.reason);
      return;
    }
    workerClientRef.current?.cancelPending();
    setCpuThinking(false);
    setState(res.value);
    setUndoHistory(createUndoHistory());
    setSelectedCounterIds([]);
    setSavedRevision(res.value.revision);
    recap.reset(null);
    setStatusMessage('Imported save file.');
  };

  const loadScenario = (id: DevScenarioId) => {
    workerClientRef.current?.cancelPending();
    setCpuThinking(false);
    const built = buildDevScenario(id, catalog);
    if (
      built.selectHex &&
      (built.state.stage === 'movement' || built.state.stage === 'combat')
    ) {
      const mine = getCountersAtHex(built.state, built.selectHex.col, built.selectHex.row).filter(
        (c) => c.ownerPlayerId === HUMAN_PLAYER_ID && c.type !== 'ambassador',
      );
      const landMine = mine.filter((c) => c.type !== 'fleet');
      const fleetMine = mine.filter((c) => c.type === 'fleet');
      const autoPick = landMine.length > 0 ? landMine : fleetMine;
      skipNextSelectionClearRef.current =
        built.state.stage !== state.stage ||
        built.state.round !== state.round ||
        getActivePlayerId(built.state) !== activePlayerId;
      setSelectedCounterIds(autoPick.map((c) => c.id));
    } else {
      setSelectedCounterIds([]);
    }
    setState(built.state);
    setSavedRevision(built.state.revision);
    recap.reset(null);
    setUndoHistory(createUndoHistory());
    setSelectedHex(built.selectHex);
    setStatusMessage(`Loaded scenario: ${built.meta.title}.`);
  };

  const exportRegressionTest = () => {
    const code = buildRegressionTestFixture(state);
    const blob = new Blob([code], { type: 'text/typescript' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `dr3-regression-r${state.round}-${state.stage}.test.ts`;
    link.click();
    URL.revokeObjectURL(url);
    setStatusMessage('Exported Vitest regression fixture.');
  };

  return {
    catalog,
    state,
    view,
    isHumanTurn,
    isCpuTurn,
    cpuThinking,
    canUndo: undoHistory.past.length > 0 && isHumanTurn,
    selectedHex,
    selectedCounterIds,
    focusHex,
    statusMessage,
    reachableDestinations,
    highlightedHexCosts,
    attackableHexKeys,
    canStillAttack,
    recap,
    isFirstVisit: restored === null,
    hasUnsavedProgress: state.phase !== 'gameover' && state.revision > savedRevision,
    eligibleSiegeCastles,
    eligibleRegularReplacements: listEligibleRegularReplacements(state, HUMAN_PLAYER_ID),
    eligibleMercenaryReserves: listEligibleMercenaryReserves(state, HUMAN_PLAYER_ID),
    friendlyCastleHexes: listFriendlyMercenaryPlacementHexes(state, HUMAN_PLAYER_ID, false),
    friendlyPortHexes: listFriendlyMercenaryPlacementHexes(state, HUMAN_PLAYER_ID, true),
    dispatchAction,
    handleSelectHex,
    pendingMove,
    confirmMove: () => pendingMove && performMove(pendingMove.to),
    cancelMove: () => setMoveDraft(null),
    toggleCounterSelection: (cid: CounterId) =>
      setSelectedCounterIds((prev) =>
        prev.includes(cid) ? prev.filter((id) => id !== cid) : [...prev, cid],
      ),
    setSelectedCounterIds,
    startNewGame,
    loadScenario,
    undo,
    save,
    load,
    exportJson,
    exportRegressionTest,
    importJson,
  };
}
