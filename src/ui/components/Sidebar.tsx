import React, { useState } from 'react';
import type {
  CounterId,
  GameAction,
  HexCoord,
  PlayerId,
  PlayerView,
  ReferenceCatalog,
} from '@/engine/types';
import type { ReachableDestination } from '@/engine/map/pathfinding';
import { StageActionPanel } from './StageActionPanel';
import { HexInspectorSection } from './HexInspectorSection';
import { ScrollIcon } from './Icons';

type DrawerTab = 'inspect' | 'realms' | 'chronicle';
type LogFilter = 'all' | 'events' | 'diplomacy' | 'combat';

interface SidebarProps {
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly humanPlayerId: PlayerId;
  readonly selectedHex: HexCoord | null;
  readonly selectedCounterIds: readonly CounterId[];
  readonly hoveredHexKey: string | null;
  readonly reachableDestinations: ReadonlyMap<string, ReachableDestination>;
  readonly attackableHexKeys: ReadonlySet<string>;
  readonly statusMessage: string | null;
  readonly isHumanTurn: boolean;
  readonly eligibleSiegeCastles: readonly string[];
  readonly eligibleRegularReplacements: readonly CounterId[];
  readonly eligibleMercenaryReserves: readonly CounterId[];
  readonly friendlyCastleHexes: readonly HexCoord[];
  readonly friendlyPortHexes: readonly HexCoord[];
  readonly onToggleCounterSelection: (counterId: CounterId) => void;
  readonly onSelectAllInHex: (counterIds: readonly CounterId[]) => void;
  readonly onDispatch: (action: GameAction, trackUndo: boolean) => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  view,
  catalog,
  humanPlayerId,
  selectedHex,
  selectedCounterIds,
  hoveredHexKey,
  reachableDestinations,
  attackableHexKeys,
  statusMessage,
  isHumanTurn,
  eligibleSiegeCastles,
  eligibleRegularReplacements,
  eligibleMercenaryReserves,
  friendlyCastleHexes,
  friendlyPortHexes,
  onToggleCounterSelection,
  onSelectAllInHex,
  onDispatch,
}) => {
  const [activeTab, setActiveTab] = useState<DrawerTab>('inspect');
  const [logFilter, setLogFilter] = useState<LogFilter>('all');

  const humanPlayer = view.players[humanPlayerId]!;
  const myHand = humanPlayer.hand ?? [];
  const neutralOrAlliedFactions = catalog.factionOrder
    .map((id) => view.factions[id]!)
    .filter((f) => f.status !== 'player');

  const filteredLog = [...view.log].reverse().filter((entry) => {
    if (logFilter === 'all') return true;
    if (logFilter === 'events') return entry.stage === 'rollEvents';
    if (logFilter === 'diplomacy') return entry.stage === 'diplomacy' || entry.stage === 'drawCard';
    return entry.stage === 'combat' || entry.stage === 'siegeResolution';
  });

  return (
    <aside className="drawer" aria-label="Game Inspector and Log" data-testid="side-drawer">
      <div className="drawer-pinned">
        {statusMessage && (
          <div className="status-banner" role="status" data-testid="status-banner">
            {statusMessage}
          </div>
        )}

        <StageActionPanel
          view={view}
          catalog={catalog}
          humanPlayerId={humanPlayerId}
          isHumanTurn={isHumanTurn}
          selectedCounterIds={selectedCounterIds}
          hoveredHexKey={hoveredHexKey}
          reachableDestinations={reachableDestinations}
          attackableHexKeys={attackableHexKeys}
          eligibleSiegeCastles={eligibleSiegeCastles}
          eligibleRegularReplacements={eligibleRegularReplacements}
          eligibleMercenaryReserves={eligibleMercenaryReserves}
          friendlyCastleHexes={friendlyCastleHexes}
          friendlyPortHexes={friendlyPortHexes}
          onDispatch={onDispatch}
        />

        {view.phase === 'gameover' && view.gameOver && (
          <section className="section-block" data-testid="gameover-panel">
            <h2 className="section-heading">Final Standings — Round {view.gameOver.finalRound}</h2>
            <ol className="data-list">
              {view.gameOver.rankings.map((entry) => {
                const p = view.players[entry.playerId]!;
                const f = catalog.factions.get(entry.factionId)!;
                return (
                  <li key={entry.playerId} className="data-row">
                    <span>
                      <strong>#{entry.rank}</strong>{' '}
                      <span className="faction-swatch" style={{ backgroundColor: f.color }} />{' '}
                      {p.name} ({f.name})
                    </span>
                    <span className="num">{entry.victoryPoints} VP</span>
                  </li>
                );
              })}
            </ol>
          </section>
        )}
      </div>

      <div className="drawer-tabs" role="tablist" aria-label="Sidebar sections">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'inspect'}
          className={`tab-btn ${activeTab === 'inspect' ? 'tab-btn--active' : ''}`}
          data-testid="tab-inspect"
          onClick={() => setActiveTab('inspect')}
        >
          Inspect
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'realms'}
          className={`tab-btn ${activeTab === 'realms' ? 'tab-btn--active' : ''}`}
          data-testid="tab-realms"
          onClick={() => setActiveTab('realms')}
        >
          Realms
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'chronicle'}
          className={`tab-btn ${activeTab === 'chronicle' ? 'tab-btn--active' : ''}`}
          data-testid="tab-chronicle"
          onClick={() => setActiveTab('chronicle')}
        >
          Chronicle ({view.log.length})
        </button>
      </div>

      <div className="drawer-body">
        {activeTab === 'inspect' && (
          <>
            <HexInspectorSection
              view={view}
              catalog={catalog}
              humanPlayerId={humanPlayerId}
              isHumanTurn={isHumanTurn}
              selectedHex={selectedHex}
              selectedCounterIds={selectedCounterIds}
              onToggleCounterSelection={onToggleCounterSelection}
              onSelectAllInHex={onSelectAllInHex}
              onDispatch={onDispatch}
            />

            <section className="section-block" data-testid="hand-panel">
              <div className="section-header-row">
                <h2 className="section-heading">Your Diplomacy Hand ({myHand.length})</h2>
                <span className="muted num">Deck {view.diplomacyDeckCount}</span>
              </div>
              {myHand.length === 0 ? (
                <p className="muted">No diplomacy cards in hand.</p>
              ) : (
                <ul className="data-list">
                  {myHand.map((cid) => {
                    const card = catalog.diplomacyById.get(cid);
                    return (
                      <li key={cid} className="data-row">
                        <span className="check-row">
                          <ScrollIcon size={13} className="unit-icon" />
                          <span>{card?.name ?? cid}</span>
                        </span>
                        <span className="num">+{card?.bonus ?? 0}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </>
        )}

        {activeTab === 'realms' && (
          <>
            <section className="section-block">
              <div className="section-header-row">
                <h2 className="section-heading">Turn Order &amp; Standings</h2>
                <span className="muted num">
                  Deck {view.diplomacyDeckCount} · Disc {view.diplomacyDiscard.length}
                </span>
              </div>
              <ul className="data-list">
                {view.roundOrder.map((pid, idx) => {
                  const p = view.players[pid]!;
                  const f = catalog.factions.get(p.homeFactionId)!;
                  const isActive = view.activePlayerId === pid;
                  return (
                    <li
                      key={pid}
                      className={`data-row ${isActive ? 'data-row--selected' : ''}`}
                      data-testid={`player-row-${pid}`}
                    >
                      <span className="check-row">
                        <span className="order-num num">{idx + 1}</span>
                        <span className="faction-swatch" style={{ backgroundColor: f.color }} />
                        <span>
                          {p.name} <span className="muted">({f.name})</span>
                        </span>
                      </span>
                      <span className="num muted">
                        {p.victoryPoints} VP · {p.handCount}c
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>

            <section className="section-block">
              <h2 className="section-heading">
                Non-Player Kingdoms ({neutralOrAlliedFactions.length})
              </h2>
              <ul className="data-list">
                {neutralOrAlliedFactions.map((f) => {
                  const def = catalog.factions.get(f.id)!;
                  const personality =
                    f.personalityRevealed && f.personalityCardId !== null
                      ? catalog.personalityById.get(f.personalityCardId)?.name
                      : 'Hidden';
                  const allyTag =
                    f.status === 'allied' && f.controllerPlayerId
                      ? `Ally: ${view.players[f.controllerPlayerId]?.name}`
                      : f.status;
                  return (
                    <li key={f.id} className="data-row">
                      <span className="check-row">
                        <span className="faction-swatch" style={{ backgroundColor: def.color }} />
                        <span>{def.name}</span>
                      </span>
                      <span className="muted">
                        {allyTag} · {personality}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          </>
        )}

        {activeTab === 'chronicle' && (
          <section className="section-block">
            <div className="filter-bar">
              {(['all', 'events', 'diplomacy', 'combat'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`filter-btn ${logFilter === f ? 'filter-btn--active' : ''}`}
                  onClick={() => setLogFilter(f)}
                >
                  {f}
                </button>
              ))}
            </div>
            <ol className="log-list" data-testid="game-log">
              {filteredLog.slice(0, 60).map((entry) => (
                <li key={entry.id} className="log-entry">
                  <span className="log-round num">R{entry.round}</span>
                  <span>{entry.message}</span>
                </li>
              ))}
            </ol>
          </section>
        )}
      </div>
    </aside>
  );
};
