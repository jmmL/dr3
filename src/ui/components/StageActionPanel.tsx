import React from 'react';
import type {
  CounterId,
  GameAction,
  HexCoord,
  PlayerId,
  PlayerView,
  ReferenceCatalog,
} from '@/engine/types';
import { formatHexLabel } from '@/ui/map-calibration';
import { PendingDecisionPanel } from './PendingDecisionPanel';
import { DiplomacyPanel } from './DiplomacyPanel';

interface StageActionPanelProps {
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly humanPlayerId: PlayerId;
  readonly isHumanTurn: boolean;
  readonly selectedCounterIds: readonly CounterId[];
  readonly eligibleSiegeCastles: readonly string[];
  readonly eligibleRegularReplacements: readonly CounterId[];
  readonly eligibleMercenaryReserves: readonly CounterId[];
  readonly friendlyCastleHexes: readonly HexCoord[];
  readonly friendlyPortHexes: readonly HexCoord[];
  readonly onDispatch: (action: GameAction, trackUndo: boolean) => void;
}

export const StageActionPanel: React.FC<StageActionPanelProps> = ({
  view,
  catalog,
  humanPlayerId,
  isHumanTurn,
  selectedCounterIds,
  eligibleSiegeCastles,
  eligibleRegularReplacements,
  eligibleMercenaryReserves,
  friendlyCastleHexes,
  friendlyPortHexes,
  onDispatch,
}) => {
  const hand = view.players[humanPlayerId]!.hand ?? [];

  if (view.phase === 'gameover') return null;

  if (view.pendingDecision) {
    return (
      <PendingDecisionPanel
        pending={view.pendingDecision}
        view={view}
        humanPlayerId={humanPlayerId}
        eligibleRegularReplacements={eligibleRegularReplacements}
        eligibleMercenaryReserves={eligibleMercenaryReserves}
        friendlyCastleHexes={friendlyCastleHexes}
        friendlyPortHexes={friendlyPortHexes}
        onDispatch={onDispatch}
      />
    );
  }

  if (!isHumanTurn) {
    return (
      <section className="panel">
        <h2>Opponent&apos;s Turn</h2>
        <p className="muted">
          {view.players[view.activePlayerId ?? '']?.name ?? 'CPU'} is taking its turn…
        </p>
      </section>
    );
  }

  if (view.stage === 'rollEvents') {
    return (
      <section className="panel panel--accent" data-testid="stage-events-panel">
        <h2>Step A — Random Events</h2>
        {!view.turnState.eventRolled ? (
          <>
            <p className="muted">Roll 2d6 on the Minaria Random Events Table (Rule 8).</p>
            <button
              type="button"
              className="btn-primary"
              data-testid="roll-event-btn"
              onClick={() => onDispatch({ type: 'rollRandomEvent', playerId: humanPlayerId }, false)}
            >
              Roll Random Events (2d6)
            </button>
          </>
        ) : (
          <>
            {view.turnState.lastEvent && (
              <div className="event-card" data-testid="last-event-result">
                <strong>
                  [{view.turnState.lastEvent.dice[0]}+{view.turnState.lastEvent.dice[1]}=
                  {view.turnState.lastEvent.total}] {view.turnState.lastEvent.name}
                </strong>
                <p className="muted">{view.turnState.lastEvent.detail}</p>
              </div>
            )}
            <button
              type="button"
              className="btn-primary"
              data-testid="advance-stage-btn"
              onClick={() => onDispatch({ type: 'advanceStage', playerId: humanPlayerId }, true)}
            >
              Continue to Step B →
            </button>
          </>
        )}
      </section>
    );
  }

  if (view.stage === 'drawCard') {
    return (
      <section className="panel panel--accent" data-testid="stage-draw-panel">
        <h2>Step B — Draw Diplomacy Card</h2>
        {!view.turnState.cardDrawn ? (
          <>
            <p className="muted">
              Draw the top card from the 32-card Basic Diplomacy deck ({view.diplomacyDeckCount}{' '}
              remaining).
            </p>
            <button
              type="button"
              className="btn-primary"
              data-testid="draw-card-btn"
              onClick={() =>
                onDispatch({ type: 'drawDiplomacyCard', playerId: humanPlayerId }, false)
              }
            >
              Draw Diplomacy Card
            </button>
          </>
        ) : (
          <>
            <p className="muted">Card drawn into your hand ({hand.length} total).</p>
            <button
              type="button"
              className="btn-primary"
              data-testid="advance-stage-btn"
              onClick={() => onDispatch({ type: 'advanceStage', playerId: humanPlayerId }, true)}
            >
              Continue to Diplomacy →
            </button>
          </>
        )}
      </section>
    );
  }

  if (view.stage === 'diplomacy') {
    return (
      <DiplomacyPanel
        view={view}
        catalog={catalog}
        humanPlayerId={humanPlayerId}
        onDispatch={onDispatch}
      />
    );
  }

  if (view.stage === 'siegeResolution') {
    const mySieges = Object.values(view.activeSieges).filter(
      (s) =>
        s.besiegerPlayerId === humanPlayerId &&
        !view.turnState.resolvedSiegeCastleIds.includes(s.castleId),
    );
    return (
      <section className="panel panel--accent" data-testid="stage-siege-panel">
        <h2>Step D — Resolve Sieges</h2>
        {mySieges.length === 0 ? (
          <p className="muted">No active sieges to resolve this turn.</p>
        ) : (
          <div className="action-stack" style={{ marginBottom: '0.5rem' }}>
            {mySieges.map((s) => (
              <button
                key={s.castleId}
                type="button"
                className="btn-primary"
                onClick={() =>
                  onDispatch(
                    { type: 'resolveSiege', playerId: humanPlayerId, castleId: s.castleId },
                    false,
                  )
                }
              >
                Roll Siege of {view.castles[s.castleId]?.name ?? s.castleId}
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          className="btn-primary"
          data-testid="advance-stage-btn"
          onClick={() => onDispatch({ type: 'advanceStage', playerId: humanPlayerId }, true)}
        >
          Continue to Movement →
        </button>
      </section>
    );
  }

  if (view.stage === 'movement') {
    const selected = selectedCounterIds
      .map((id) => view.counters[id])
      .filter((c): c is NonNullable<typeof c> => Boolean(c));
    const monarch = selected.find((c) => c.type === 'monarch');
    const usesLeaderBonus =
      monarch !== undefined &&
      selected.length > 1 &&
      selected.every((c) => !c.hasMoved) &&
      selected.every((c) => c.type === 'monarch' || c.isMercenary || c.factionId === monarch.factionId);
    const budget =
      selected.length === 0
        ? null
        : usesLeaderBonus
          ? monarch.movementRemaining
          : Math.min(...selected.map((c) => c.movementRemaining));
    const homeName = catalog.factions.get(view.players[humanPlayerId]!.homeFactionId)?.name;

    return (
      <section className="panel panel--accent" data-testid="stage-movement-panel">
        <h2>Step E — Movement</h2>
        <p className="muted">
          Click one of your stacks on the map, adjust selected units below, then click any green
          highlighted hex to move.
        </p>
        {budget !== null && (
          <div className="event-card" data-testid="movement-budget-info">
            <strong>
              Selected ({selected.length}): {budget} MP
              {usesLeaderBonus ? ` (Leader bonus from ${monarch.name})` : ''}
            </strong>
            <p className="muted">
              Forest/Hill/Swamp/River = 2 MP, Mountain = 3 MP &amp; stop. {homeName} regulars get
              home-country forest/mountain bonuses inside {homeName} (Rule 6.3).
            </p>
          </div>
        )}
        {eligibleSiegeCastles.length > 0 && (
          <div className="action-stack" style={{ marginBottom: '0.5rem' }}>
            {eligibleSiegeCastles.map((cid) => (
              <button
                key={cid}
                type="button"
                className="btn-secondary"
                onClick={() =>
                  onDispatch({ type: 'declareSiege', playerId: humanPlayerId, castleId: cid }, false)
                }
              >
                Declare Siege on {view.castles[cid]?.name ?? cid}
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          className="btn-primary"
          data-testid="advance-stage-btn"
          onClick={() => onDispatch({ type: 'advanceStage', playerId: humanPlayerId }, true)}
        >
          Proceed to Combat →
        </button>
      </section>
    );
  }

  const declared = view.turnState.declaredAttacks;
  const unresolved = declared.filter((a) => !a.resolved);

  return (
    <section className="panel panel--accent" data-testid="stage-combat-panel">
      <h2>Step F — Combat</h2>
      {!view.turnState.declarationsClosed ? (
        <>
          <p className="muted">
            Select your units adjacent to an enemy stack, then click the red target hex to declare
            an attack (optional).
          </p>
          {declared.length > 0 && (
            <ul className="counter-list" style={{ marginBottom: '0.5rem' }}>
              {declared.map((atk) => (
                <li key={atk.id} className="counter-item">
                  <span>
                    Attack on {formatHexLabel(atk.targetHex.col, atk.targetHex.row)} (
                    {atk.attackerCounterIds.length} units)
                  </span>
                </li>
              ))}
            </ul>
          )}
          {declared.length > 0 ? (
            <button
              type="button"
              className="btn-primary"
              data-testid="close-declarations-btn"
              onClick={() =>
                onDispatch({ type: 'closeAttackDeclarations', playerId: humanPlayerId }, true)
              }
            >
              Close Declarations &amp; Fight ({declared.length})
            </button>
          ) : (
            <button
              type="button"
              className="btn-primary"
              data-testid="end-turn-btn"
              onClick={() => onDispatch({ type: 'endPlayerTurn', playerId: humanPlayerId }, false)}
            >
              End Player Turn
            </button>
          )}
        </>
      ) : unresolved.length > 0 ? (
        <div className="action-stack">
          <p className="muted">Choose battle resolution order:</p>
          {unresolved.map((atk) => (
            <button
              key={atk.id}
              type="button"
              className="btn-primary"
              data-testid={`resolve-battle-${atk.id}`}
              onClick={() =>
                onDispatch(
                  { type: 'resolveBattle', playerId: humanPlayerId, attackId: atk.id },
                  false,
                )
              }
            >
              ⚔ Resolve Battle at {formatHexLabel(atk.targetHex.col, atk.targetHex.row)}
            </button>
          ))}
        </div>
      ) : (
        <>
          <p className="muted">All battles resolved.</p>
          <button
            type="button"
            className="btn-primary"
            data-testid="end-turn-btn"
            onClick={() => onDispatch({ type: 'endPlayerTurn', playerId: humanPlayerId }, false)}
          >
            End Player Turn
          </button>
        </>
      )}
    </section>
  );
};
