import React from 'react';
import type { Counter, HexCoord, PlayerView, ReferenceCatalog } from '@/engine/types';
import { getHex } from '@/engine/map/hex-grid';
import { formatHexLabel } from '@/ui/map-calibration';

interface SidebarProps {
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly selectedHex: HexCoord | null;
  readonly statusMessage: string | null;
  readonly isHumanTurn: boolean;
  readonly onAutoDeployZorn: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  view,
  catalog,
  selectedHex,
  statusMessage,
  isHumanTurn,
  onAutoDeployZorn,
}) => {
  const hexData = selectedHex ? getHex(catalog.map, selectedHex.col, selectedHex.row) : undefined;
  const castle = hexData?.cityId ? view.castles[hexData.cityId] : undefined;

  const countersInSelectedHex: Counter[] = selectedHex
    ? Object.values(view.counters).filter(
        (c) =>
          c.location.kind === 'hex' &&
          c.location.col === selectedHex.col &&
          c.location.row === selectedHex.row,
      )
    : [];

  const neutralFactions = catalog.factionOrder
    .map((id) => view.factions[id]!)
    .filter((f) => f.status !== 'player');

  return (
    <aside className="sidebar" aria-label="Game Inspector and Log">
      {statusMessage && (
        <div className="status-banner" role="status" data-testid="status-banner">
          {statusMessage}
        </div>
      )}

      {view.pendingDecision?.kind === 'zorn_deployment' && (
        <section className="panel panel--accent" data-testid="zorn-deployment-panel">
          <h2>Zorn Setup (Rule 30.2.1)</h2>
          <p>
            Placed {view.pendingDecision.placedHexes.length} /{' '}
            {view.pendingDecision.counterIds.length} Nithmere armies. Click any highlighted Zorn
            mountain or pass hex (no two adjacent).
          </p>
          {isHumanTurn && (
            <button
              type="button"
              className="btn-primary"
              data-testid="auto-deploy-zorn-btn"
              onClick={onAutoDeployZorn}
            >
              Auto-Deploy Remaining
            </button>
          )}
        </section>
      )}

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
              <ul className="counter-list">
                {countersInSelectedHex.map((c) => (
                  <li key={c.id} className="counter-item">
                    <span>
                      <strong>{c.name}</strong> ({c.type})
                    </span>
                    <span className="muted">
                      MP {c.movementRemaining}/{c.movementAllowance}
                      {c.abilities.length > 0 ? ` · ${c.abilities.join(', ')}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      <section className="panel">
        <h2>Non-Player Kingdoms ({neutralFactions.length})</h2>
        <ul className="neutral-list">
          {neutralFactions.map((f) => {
            const def = catalog.factions.get(f.id)!;
            const personality =
              f.personalityRevealed && f.personalityCardId !== null
                ? catalog.personalityById.get(f.personalityCardId)?.name
                : 'Hidden';
            return (
              <li key={f.id} className="neutral-row">
                <span>
                  <span className="faction-swatch" style={{ backgroundColor: def.color }} />{' '}
                  {def.name}
                </span>
                <span className="muted">
                  {f.status} · {personality}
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
