import React from 'react';
import type { GameAction, PlayerId, PlayerView, ReferenceCatalog } from '@/engine/types';
import { computeSiegeMath } from '@/engine/rules/siege';

interface SiegeStagePanelProps {
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly humanPlayerId: PlayerId;
  readonly onDispatch: (action: GameAction, trackUndo: boolean) => void;
}

export const SiegeStagePanel: React.FC<SiegeStagePanelProps> = ({
  view,
  catalog,
  humanPlayerId,
  onDispatch,
}) => {
  const mySieges = Object.values(view.activeSieges).filter(
    (s) =>
      s.besiegerPlayerId === humanPlayerId &&
      !view.turnState.resolvedSiegeCastleIds.includes(s.castleId),
  );
  const sortieCastles = Object.values(view.activeSieges).filter((s) => {
    if (s.besiegerPlayerId === humanPlayerId) return false;
    if ((view.turnState.sortiedCastleIds ?? []).includes(s.castleId)) return false;
    const castle = view.castles[s.castleId];
    if (!castle || castle.plundered || castle.controlledByPlayerId !== humanPlayerId) return false;
    return Object.values(view.counters).some(
      (c) =>
        c.ownerPlayerId === humanPlayerId &&
        c.location.kind === 'hex' &&
        c.location.col === castle.col &&
        c.location.row === castle.row &&
        c.location.insideCastle &&
        (c.type === 'army' || c.type === 'fleet'),
    );
  });
  const latestSiegeLog = [...view.log]
    .reverse()
    .find((entry) => entry.round === view.round && entry.stage === 'siegeResolution');

  return (
    <section className="command-card" data-testid="stage-siege-panel">
      <div className="command-title">Step D — Resolve Sieges</div>
      {mySieges.length === 0 ? (
        <p className="muted">No active sieges to resolve this turn.</p>
      ) : (
        <div className="action-stack" style={{ marginBottom: '0.5rem' }}>
          {mySieges.map((s) => {
            const math = computeSiegeMath(view, catalog, humanPlayerId, s.castleId);
            return (
              <div key={s.castleId} className="action-stack">
                {math && (
                  <div className="glassbox" data-testid="siege-glassbox">
                    <div className="glassbox-title">Siege Math · {math.castleName}</div>
                    <div className="glassbox-row">
                      <span>Besiegers vs Defense</span>
                      <span className="num">
                        {math.besiegingCount} vs {math.intrinsicDefense}+{math.insideDefenderCount}=
                        {math.totalDefense}
                      </span>
                    </div>
                    <div className="glassbox-row glassbox-row--total">
                      <span>Ratio Mod · Need {math.neededRoll}+ (6+)</span>
                      <span className="num">
                        +{math.ratioModifier} · +{math.plunderVp} VP
                      </span>
                    </div>
                    {math.castawayPenalty < 0 && (
                      <div className="glassbox-row">
                        <span>Castaway Monarch Penalty</span>
                        <span className="num">{math.castawayPenalty}</span>
                      </div>
                    )}
                    {!math.valid && math.reason && (
                      <div className="glassbox-warn">{math.reason}</div>
                    )}
                  </div>
                )}
                <button
                  type="button"
                  className="btn-primary"
                  data-testid={`resolve-siege-${s.castleId}`}
                  onClick={() =>
                    onDispatch(
                      { type: 'resolveSiege', playerId: humanPlayerId, castleId: s.castleId },
                      false,
                    )
                  }
                >
                  Roll Siege of {view.castles[s.castleId]?.name ?? s.castleId}
                </button>
              </div>
            );
          })}
        </div>
      )}
      {sortieCastles.length > 0 && (
        <div className="action-stack" style={{ marginBottom: '0.5rem' }}>
          {sortieCastles.map((s) => (
            <button
              key={`sortie-${s.castleId}`}
              type="button"
              className="btn-secondary"
              data-testid={`sortie-${s.castleId}`}
              onClick={() =>
                onDispatch(
                  { type: 'declareSiegeSortie', playerId: humanPlayerId, castleId: s.castleId },
                  false,
                )
              }
            >
              Declare Sortie from {view.castles[s.castleId]?.name ?? s.castleId} (Rule 17.7)
            </button>
          ))}
        </div>
      )}
      {latestSiegeLog && (
        <div className="glassbox" data-testid="siege-result-box">
          <div className="glassbox-title">Siege Result</div>
          <p className="muted">{latestSiegeLog.message}</p>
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
};
