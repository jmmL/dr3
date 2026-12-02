import React from 'react';
import type {
  Counter,
  CounterId,
  GameAction,
  HexCoord,
  PlayerId,
  PlayerView,
  ReferenceCatalog,
} from '@/engine/types';
import { getHex } from '@/engine/map/hex-grid';
import { formatHexLabel } from '@/ui/map-calibration';
import { StageActionPanel } from './StageActionPanel';

interface SidebarProps {
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly humanPlayerId: PlayerId;
  readonly selectedHex: HexCoord | null;
  readonly selectedCounterIds: readonly CounterId[];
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
  const hexData = selectedHex ? getHex(catalog.map, selectedHex.col, selectedHex.row) : undefined;
  const castle = hexData?.cityId ? view.castles[hexData.cityId] : undefined;
  const humanPlayer = view.players[humanPlayerId]!;
  const myHand = humanPlayer.hand ?? [];

  const countersInSelectedHex: Counter[] = selectedHex
    ? Object.values(view.counters).filter(
        (c) =>
          c.location.kind === 'hex' &&
          c.location.col === selectedHex.col &&
          c.location.row === selectedHex.row,
      )
    : [];

  const mySelectableInHex = countersInSelectedHex.filter(
    (c) => c.ownerPlayerId === humanPlayerId && c.type !== 'ambassador',
  );
  const canToggleCastle =
    isHumanTurn &&
    view.stage === 'movement' &&
    castle &&
    !castle.plundered &&
    castle.controlledByPlayerId === humanPlayerId &&
    selectedCounterIds.length > 0 &&
    selectedCounterIds.every((id) => mySelectableInHex.some((c) => c.id === id));

  const neutralOrAlliedFactions = catalog.factionOrder
    .map((id) => view.factions[id]!)
    .filter((f) => f.status !== 'player');

  return (
    <aside className="sidebar" aria-label="Game Inspector and Log">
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
        eligibleSiegeCastles={eligibleSiegeCastles}
        eligibleRegularReplacements={eligibleRegularReplacements}
        eligibleMercenaryReserves={eligibleMercenaryReserves}
        friendlyCastleHexes={friendlyCastleHexes}
        friendlyPortHexes={friendlyPortHexes}
        onDispatch={onDispatch}
      />

      {view.phase === 'gameover' && view.gameOver && (
        <section className="panel panel--accent" data-testid="gameover-panel">
          <h2>Final Standings (Round {view.gameOver.finalRound})</h2>
          <ol className="rankings-list">
            {view.gameOver.rankings.map((entry) => {
              const p = view.players[entry.playerId]!;
              const f = catalog.factions.get(entry.factionId)!;
              return (
                <li key={entry.playerId}>
                  <strong>#{entry.rank}</strong> {f.coatOfArms} {p.name} ({f.name}) —{' '}
                  {entry.victoryPoints} VP
                </li>
              );
            })}
          </ol>
        </section>
      )}

      <section className="panel" data-testid="hex-inspector">
        <h2>Hex Inspector</h2>
        {!selectedHex || !hexData ? (
          <p className="muted">Click any hex on the map to inspect terrain, castles, and counters.</p>
        ) : (
          <div className="inspector-body">
            <div className="inspector-title">
              <strong>{hexData.name ?? 'Open Minaria'}</strong>
              <span className="muted">{formatHexLabel(hexData.col, hexData.row)}</span>
            </div>
            <div className="inspector-tags">
              {hexData.kingdom && (
                <span className="tag">
                  Realm: {catalog.factions.get(hexData.kingdom)?.name ?? hexData.kingdom}
                </span>
              )}
              {hexData.terrains.map((t) => (
                <span key={t} className="tag">
                  {t.replace('_', ' ')}
                </span>
              ))}
            </div>
            {castle && (
              <div className="castle-box">
                <strong>
                  {castle.isRoyal ? '👑 Royal Castle' : '🏰 Castle'} — Defense{' '}
                  {castle.intrinsicDefense}
                </strong>
                {castle.isPort && <span className="tag">⚓ Port</span>}
                {castle.plundered && <span className="tag tag--danger">Plundered</span>}
              </div>
            )}
            {countersInSelectedHex.length === 0 ? (
              <p className="muted">No deployed counters in this hex.</p>
            ) : (
              <>
                {mySelectableInHex.length > 1 && (view.stage === 'movement' || view.stage === 'combat') && (
                  <div className="btn-row" style={{ marginBottom: '0.4rem' }}>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => onSelectAllInHex(mySelectableInHex.map((c) => c.id))}
                    >
                      Select All ({mySelectableInHex.length})
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => onSelectAllInHex([])}
                    >
                      Clear
                    </button>
                  </div>
                )}
                <ul className="counter-list">
                  {countersInSelectedHex.map((c) => {
                    const isMine = c.ownerPlayerId === humanPlayerId && c.type !== 'ambassador';
                    const isSelected = selectedCounterIds.includes(c.id);
                    const insideLabel =
                      c.location.kind === 'hex' && c.location.insideCastle ? ' [In Castle]' : '';
                    return (
                      <li key={c.id} className="counter-item">
                        <label className="check-row" style={{ flex: 1 }}>
                          {isMine && (view.stage === 'movement' || view.stage === 'combat') && (
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => onToggleCounterSelection(c.id)}
                            />
                          )}
                          <span>
                            <strong>{c.name}</strong> ({c.type}){insideLabel}
                          </span>
                        </label>
                        <span className="muted">
                          MP {c.movementRemaining}/{c.movementAllowance}
                        </span>
                      </li>
                    );
                  })}
                </ul>
                {canToggleCastle && (
                  <div className="btn-row" style={{ marginTop: '0.45rem' }}>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() =>
                        onDispatch(
                          {
                            type: 'toggleCastlePosition',
                            playerId: humanPlayerId,
                            counterIds: selectedCounterIds,
                            insideCastle: true,
                          },
                          true,
                        )
                      }
                    >
                      Enter Castle
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() =>
                        onDispatch(
                          {
                            type: 'toggleCastlePosition',
                            playerId: humanPlayerId,
                            counterIds: selectedCounterIds,
                            insideCastle: false,
                          },
                          true,
                        )
                      }
                    >
                      Move Outside
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </section>

      <section className="panel" data-testid="hand-panel">
        <h2>Your Diplomacy Hand ({myHand.length})</h2>
        {myHand.length === 0 ? (
          <p className="muted">No diplomacy cards in hand yet.</p>
        ) : (
          <div className="inspector-tags">
            {myHand.map((cid) => {
              const card = catalog.diplomacyById.get(cid);
              return (
                <span key={cid} className="tag tag--card">
                  🃏 {card?.name ?? cid}
                </span>
              );
            })}
          </div>
        )}
      </section>

      <section className="panel">
        <h2>Players &amp; Turn Order</h2>
        <ul className="player-list">
          {view.roundOrder.map((pid, idx) => {
            const p = view.players[pid]!;
            const f = catalog.factions.get(p.homeFactionId)!;
            const isActive = view.activePlayerId === pid;
            return (
              <li
                key={pid}
                className={`player-row ${isActive ? 'player-row--active' : ''}`}
                data-testid={`player-row-${pid}`}
              >
                <span className="order-badge">{idx + 1}</span>
                <span className="faction-swatch" style={{ backgroundColor: f.color }} />
                <span className="player-name">
                  {f.coatOfArms} {p.name} ({f.name})
                </span>
                <span className="player-meta">
                  {p.victoryPoints} VP · {p.handCount} cards
                </span>
              </li>
            );
          })}
        </ul>
        <div className="deck-summary">
          <span>Diplomacy Deck: {view.diplomacyDeckCount}</span>
          <span>Discard: {view.diplomacyDiscard.length}</span>
        </div>
      </section>

      <section className="panel">
        <h2>Non-Player Kingdoms ({neutralOrAlliedFactions.length})</h2>
        <ul className="neutral-list">
          {neutralOrAlliedFactions.map((f) => {
            const def = catalog.factions.get(f.id)!;
            const personality =
              f.personalityRevealed && f.personalityCardId !== null
                ? catalog.personalityById.get(f.personalityCardId)?.name
                : 'Hidden';
            const allyTag =
              f.status === 'allied' && f.controllerPlayerId
                ? `Allied (${view.players[f.controllerPlayerId]?.name})`
                : f.status;
            return (
              <li key={f.id} className="neutral-row">
                <span>
                  <span className="faction-swatch" style={{ backgroundColor: def.color }} />{' '}
                  {def.name}
                </span>
                <span className="muted">
                  {allyTag} · {personality}
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="panel">
        <h2>Chronicle</h2>
        <ol className="log-list" data-testid="game-log">
          {[...view.log].reverse().slice(0, 30).map((entry) => (
            <li key={entry.id}>
              <span className="log-round">R{entry.round}</span> {entry.message}
            </li>
          ))}
        </ol>
      </section>
    </aside>
  );
};
