import React from 'react';
import type {
  CounterId,
  GameAction,
  HexCoord,
  PlayerId,
  PlayerView,
  ReferenceCatalog,
} from '@/engine/types';
import {
  explainMovementRoute,
  type ReachableDestination,
} from '@/engine/map/pathfinding';
import { computeSiegeMath } from '@/engine/rules/siege';
import { getHex } from '@/engine/map/hex-grid';
import { ISLE_OF_FRIGHT_COORD, isPortHex } from '@/engine/map/terrain';
import { PendingDecisionPanel } from './PendingDecisionPanel';
import type { ConfirmRequest } from './Modal';
import { describeHex, gridLabel, humanizeMessage } from '@/ui/place-names';
import { DiplomacyPanel } from './DiplomacyPanel';
import { SiegeStagePanel } from './SiegeStagePanel';
import { CombatStagePanel } from './CombatStagePanel';

interface StageActionPanelProps {
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly humanPlayerId: PlayerId;
  readonly isHumanTurn: boolean;
  readonly selectedCounterIds: readonly CounterId[];
  readonly hoveredHexKey: string | null;
  readonly reachableDestinations: ReadonlyMap<string, ReachableDestination>;
  readonly attackableHexKeys: ReadonlySet<string>;
  readonly eligibleSiegeCastles: readonly string[];
  readonly eligibleRegularReplacements: readonly CounterId[];
  readonly eligibleMercenaryReserves: readonly CounterId[];
  readonly friendlyCastleHexes: readonly HexCoord[];
  readonly friendlyPortHexes: readonly HexCoord[];
  readonly onDispatch: (action: GameAction, trackUndo: boolean) => void;
  readonly selectedHex: HexCoord | null;
  readonly canStillAttack: boolean;
  readonly onConfirmRequest: (request: ConfirmRequest) => void;
}

export const StageActionPanel: React.FC<StageActionPanelProps> = ({
  view,
  catalog,
  humanPlayerId,
  isHumanTurn,
  selectedCounterIds,
  hoveredHexKey,
  reachableDestinations,
  attackableHexKeys,
  eligibleSiegeCastles,
  eligibleRegularReplacements,
  eligibleMercenaryReserves,
  friendlyCastleHexes,
  friendlyPortHexes,
  onDispatch,
  selectedHex,
  canStillAttack,
  onConfirmRequest,
}) => {
  const hand = view.players[humanPlayerId]!.hand ?? [];

  if (view.phase === 'gameover') return null;

  if (view.pendingDecision) {
    return (
      <PendingDecisionPanel
        pending={view.pendingDecision}
        view={view}
        catalog={catalog}
        humanPlayerId={humanPlayerId}
        eligibleRegularReplacements={eligibleRegularReplacements}
        eligibleMercenaryReserves={eligibleMercenaryReserves}
        friendlyCastleHexes={friendlyCastleHexes}
        friendlyPortHexes={friendlyPortHexes}
        onDispatch={onDispatch}
        selectedHex={selectedHex}
      />
    );
  }

  if (!isHumanTurn) {
    return (
      <section className="command-card">
        <div className="command-title">Opponent&apos;s Turn</div>
        <p className="muted">
          {view.players[view.activePlayerId ?? '']?.name ?? 'CPU'} is resolving its turn…
        </p>
      </section>
    );
  }

  if (view.stage === 'rollEvents') {
    return (
      <section className="command-card" data-testid="stage-events-panel">
        <div className="command-title">Step A — Random Events</div>
        {!view.turnState.eventRolled ? (
          <>
            <p className="muted">Roll 2d6 on the Random Events Table (Rule 8).</p>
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
              <div className="info-box" data-testid="last-event-result">
                <strong className="num">
                  [{view.turnState.lastEvent.dice[0]}+{view.turnState.lastEvent.dice[1]}=
                  {view.turnState.lastEvent.total}] {view.turnState.lastEvent.name}
                </strong>
                <p className="muted">
                  {humanizeMessage(catalog, view.turnState.lastEvent.detail)}
                </p>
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
      <section className="command-card" data-testid="stage-draw-panel">
        <div className="command-title">Step B — Draw Diplomacy Card</div>
        {!view.turnState.cardDrawn ? (
          <>
            <p className="muted">
              Draw the top card from the 32-card Basic Diplomacy deck ({view.diplomacyDeckCount}{' '}
              left).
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
            <p className="muted">Card added to your hand ({hand.length} total).</p>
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
    return (
      <SiegeStagePanel
        view={view}
        catalog={catalog}
        humanPlayerId={humanPlayerId}
        onDispatch={onDispatch}
      />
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
    const hoveredDest = hoveredHexKey ? reachableDestinations.get(hoveredHexKey) : undefined;
    const routeMath =
      hoveredDest && selected.length > 0
        ? explainMovementRoute(view, catalog, humanPlayerId, selected, hoveredDest)
        : null;
    const debarkReadyCargo = Object.values(view.counters)
      .filter((c) => {
        if (c.ownerPlayerId !== humanPlayerId || c.location.kind !== 'aboardFleet') return false;
        const fleet = view.counters[c.location.fleetId];
        if (!fleet || fleet.location.kind !== 'hex') return false;
        if (
          fleet.location.col === ISLE_OF_FRIGHT_COORD.col &&
          fleet.location.row === ISLE_OF_FRIGHT_COORD.row
        ) {
          return false;
        }
        const fHex = getHex(catalog.map, fleet.location.col, fleet.location.row);
        return Boolean(fHex && isPortHex(fHex));
      })
      .map((cargo) => {
        const fleet = view.counters[
          cargo.location.kind === 'aboardFleet' ? cargo.location.fleetId : ''
        ]!;
        return {
          cargo,
          to:
            fleet.location.kind === 'hex'
              ? { col: fleet.location.col, row: fleet.location.row }
              : { col: 0, row: 0 },
        };
      });

    return (
      <section className="command-card" data-testid="stage-movement-panel">
        <div className="command-title">Step E — Movement</div>
        {budget !== null ? (
          <div className="info-box" data-testid="movement-budget-info">
            <strong className="num">
              Selected ({selected.length}): {budget} MP
              {usesLeaderBonus ? ` · Leader bonus (${monarch.name})` : ''}
            </strong>
            <p className="muted">
              Forest/Hill/Swamp/River 2 MP · Mountain 3 MP &amp; stop · Home-country bonus inside{' '}
              {homeName} (Rule 6.3).
            </p>
          </div>
        ) : (
          <p className="muted">
            Select a stack on the map, adjust units in Inspect, then click a highlighted hex to move.
          </p>
        )}
        {routeMath && (
          <div className="glassbox" data-testid="movement-glassbox">
            <div className="glassbox-title">
              Route Math · {routeMath.totalCost} MP ({routeMath.remainingAfter} left
              {routeMath.mustStop ? ' · STOP' : ''})
            </div>
            {routeMath.usesLeaderBonus && (
              <div className="glassbox-note">
                Leader Bonus ({routeMath.leaderName}): {routeMath.baseMp} → {routeMath.budget} MP
              </div>
            )}
            <ul className="glassbox-steps">
              {routeMath.steps.map((step, idx) => (
                <li key={`${step.to.col},${step.to.row},${idx}`}>
                  <span className="num">
                    {gridLabel(step.to.col, step.to.row)}
                  </span>
                  :{' '}
                  {step.terms
                    .map((t) => `${t.label} ${t.cost}${t.note ? ` (${t.note})` : ''}`)
                    .join(' + ')}{' '}
                  = <strong className="num">{step.totalCost}</strong>
                </li>
              ))}
            </ul>
            {routeMath.borderViolations.length > 0 && (
              <div className="glassbox-warn">
                Enters neutral/confused territory:{' '}
                {routeMath.borderViolations
                  .map((fid) => catalog.factions.get(fid)?.name ?? fid)
                  .join(', ')}{' '}
                (-1 diplomatic penalty)
              </div>
            )}
          </div>
        )}
        {eligibleSiegeCastles.length > 0 && (
          <div className="action-stack" style={{ marginBottom: '0.5rem' }}>
            {eligibleSiegeCastles.map((cid) => {
              const sMath = computeSiegeMath(view, catalog, humanPlayerId, cid);
              return (
                <button
                  key={cid}
                  type="button"
                  className="btn-secondary"
                  onClick={() =>
                    onDispatch({ type: 'declareSiege', playerId: humanPlayerId, castleId: cid }, false)
                  }
                >
                  Declare Siege on {view.castles[cid]?.name ?? cid}
                  {sMath ? ` (${sMath.besiegingCount}v${sMath.totalDefense}, +${sMath.ratioModifier})` : ''}
                </button>
              );
            })}
          </div>
        )}
        {debarkReadyCargo.length > 0 && (
          <div className="action-stack" style={{ marginBottom: '0.5rem' }}>
            {debarkReadyCargo.map(({ cargo, to }) => (
              <button
                key={`quick-debark-${cargo.id}`}
                type="button"
                className="btn-secondary"
                onClick={() =>
                  onDispatch(
                    { type: 'debarkCounter', playerId: humanPlayerId, counterId: cargo.id, to },
                    true,
                  )
                }
              >
                Debark {cargo.name} at {describeHex(catalog, to.col, to.row)}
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

  return (
    <CombatStagePanel
      view={view}
      catalog={catalog}
      humanPlayerId={humanPlayerId}
      selectedCounterIds={selectedCounterIds}
      hoveredHexKey={hoveredHexKey}
      attackableHexKeys={attackableHexKeys}
      eligibleSiegeCastles={eligibleSiegeCastles}
      onDispatch={onDispatch}
      canStillAttack={canStillAttack}
      onConfirmRequest={onConfirmRequest}
    />
  );
};
