import React, { useRef, useState } from 'react';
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
import type { ConfirmRequest } from './Modal';
import { humanizeMessage } from '@/ui/place-names';
import { HexInspectorSection } from './HexInspectorSection';
import { FactionBadge } from './FactionBadge';
import { ScrollIcon } from './Icons';

type DrawerTab = 'inspect' | 'realms' | 'chronicle';
const DRAWER_TABS: readonly DrawerTab[] = ['inspect', 'realms', 'chronicle'];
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
  readonly canStillAttack: boolean;
  readonly onConfirmRequest: (request: ConfirmRequest) => void;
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
  canStillAttack,
  onConfirmRequest,
}) => {
  const [activeTab, setActiveTab] = useState<DrawerTab>('inspect');
  const [logFilter, setLogFilter] = useState<LogFilter>('all');
  // Only affects phones, where the sheet starts short so the map stays visible.
  const [expanded, setExpanded] = useState(false);
  const tabRefs = useRef<Partial<Record<DrawerTab, HTMLButtonElement | null>>>({});

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, current: DrawerTab) => {
    const idx = DRAWER_TABS.indexOf(current);
    let nextIdx = -1;
    if (event.key === 'ArrowRight') nextIdx = (idx + 1) % DRAWER_TABS.length;
    else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + DRAWER_TABS.length) % DRAWER_TABS.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = DRAWER_TABS.length - 1;
    if (nextIdx !== -1) {
      event.preventDefault();
      const targetTab = DRAWER_TABS[nextIdx]!;
      setActiveTab(targetTab);
      tabRefs.current[targetTab]?.focus();
    }
  };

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
    <aside
      className={`drawer ${expanded ? 'drawer--expanded' : ''}`}
      aria-label="Game Inspector and Log"
      data-testid="side-drawer"
    >
      <button
        type="button"
        className="sheet-handle"
        data-testid="sheet-expand-btn"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        {expanded ? 'Hide details ▾' : 'Units & details ▴'}
      </button>
      <div className="drawer-pinned" id="game-controls" tabIndex={-1}>
        {statusMessage && (
          <div className="status-banner" role="status" aria-live="polite" data-testid="status-banner">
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
          selectedHex={selectedHex}
          canStillAttack={canStillAttack}
          onConfirmRequest={onConfirmRequest}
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
                      <FactionBadge factionId={entry.factionId} catalog={catalog} compact />{' '}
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
          ref={(el) => {
            tabRefs.current.inspect = el;
          }}
          id="tab-inspect"
          type="button"
          role="tab"
          aria-selected={activeTab === 'inspect'}
          aria-controls="tabpanel-inspect"
          tabIndex={activeTab === 'inspect' ? 0 : -1}
          className={`tab-btn ${activeTab === 'inspect' ? 'tab-btn--active' : ''}`}
          data-testid="tab-inspect"
          onClick={() => setActiveTab('inspect')}
          onKeyDown={(e) => handleTabKeyDown(e, 'inspect')}
        >
          Inspect
        </button>
        <button
          ref={(el) => {
            tabRefs.current.realms = el;
          }}
          id="tab-realms"
          type="button"
          role="tab"
          aria-selected={activeTab === 'realms'}
          aria-controls="tabpanel-realms"
          tabIndex={activeTab === 'realms' ? 0 : -1}
          className={`tab-btn ${activeTab === 'realms' ? 'tab-btn--active' : ''}`}
          data-testid="tab-realms"
          onClick={() => setActiveTab('realms')}
          onKeyDown={(e) => handleTabKeyDown(e, 'realms')}
        >
          Realms
        </button>
        <button
          ref={(el) => {
            tabRefs.current.chronicle = el;
          }}
          id="tab-chronicle"
          type="button"
          role="tab"
          aria-selected={activeTab === 'chronicle'}
          aria-controls="tabpanel-chronicle"
          tabIndex={activeTab === 'chronicle' ? 0 : -1}
          className={`tab-btn ${activeTab === 'chronicle' ? 'tab-btn--active' : ''}`}
          data-testid="tab-chronicle"
          onClick={() => setActiveTab('chronicle')}
          onKeyDown={(e) => handleTabKeyDown(e, 'chronicle')}
        >
          Chronicle ({view.log.length})
        </button>
      </div>

      <div
        className="drawer-body"
        role="tabpanel"
        id={`tabpanel-${activeTab}`}
        aria-labelledby={`tab-${activeTab}`}
      >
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
                {[
                  ...view.roundOrder,
                  ...view.playerIds.filter((pid) => !view.roundOrder.includes(pid)),
                ].map((pid) => {
                  const p = view.players[pid]!;
                  const f = catalog.factions.get(p.homeFactionId)!;
                  const isActive = view.activePlayerId === pid;
                  const orderIdx = view.roundOrder.indexOf(pid);
                  return (
                    <li
                      key={pid}
                      className={`data-row ${isActive ? 'data-row--selected' : ''}`}
                      data-testid={`player-row-${pid}`}
                    >
                      <span className="check-row">
                        <span className="order-num num">{orderIdx >= 0 ? orderIdx + 1 : '—'}</span>
                        <FactionBadge factionId={p.homeFactionId} catalog={catalog} compact />
                        <span>
                          {p.name} <span className="muted">({f.name})</span>
                        </span>
                      </span>
                      <span className="num muted">
                        {p.eliminated ? 'Elim · ' : ''}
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
                        <FactionBadge factionId={f.id} catalog={catalog} compact />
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
              {filteredLog.slice(0, 120).map((entry) => (
                <li key={entry.id} className="log-entry">
                  <span className="log-round num">R{entry.round}</span>
                  <span>{humanizeMessage(catalog, entry.message)}</span>
                </li>
              ))}
            </ol>
          </section>
        )}
      </div>
    </aside>
  );
};
