import React, { useState } from 'react';
import type {
  CounterId,
  GameAction,
  PendingDecision,
  PlayerId,
  PlayerView,
  ReferenceCatalog,
} from '@/engine/types';
import { describeHex, humanizeMessage } from '@/ui/place-names';

interface AdvanceChoiceCardProps {
  readonly pending: Extract<PendingDecision, { kind: 'combat_advance_choice' }>;
  readonly view: PlayerView;
  readonly humanPlayerId: PlayerId;
  readonly catalog: ReferenceCatalog;
  readonly onDispatch: (action: GameAction, trackUndo: boolean) => void;
}

export const AdvanceChoiceCard: React.FC<AdvanceChoiceCardProps> = ({
  pending,
  view,
  humanPlayerId,
  catalog,
  onDispatch,
}) => {
  const [selectedAdvancers, setSelectedAdvancers] = useState<CounterId[]>([
    ...pending.eligibleCounterIds,
  ]);
  const [enterReliefCastle, setEnterReliefCastle] = useState<boolean>(Boolean(pending.reliefCastleId));
  const reliefCastle = pending.reliefCastleId ? view.castles[pending.reliefCastleId] : undefined;

  const toggleAdv = (cid: CounterId) => {
    setSelectedAdvancers((prev) =>
      prev.includes(cid) ? prev.filter((id) => id !== cid) : [...prev, cid],
    );
  };

  return (
    <section className="panel panel--accent" data-testid="advance-choice-panel">
      <h2>
        {pending.ruleRef === '17.8.4.6'
          ? `Advance Into Plundered Castle ${describeHex(catalog, pending.targetHex.col, pending.targetHex.row)}?`
          : `Advance Into ${describeHex(catalog, pending.targetHex.col, pending.targetHex.row)}?`}
      </h2>
      <div className="action-stack">
        {pending.eligibleCounterIds.map((cid) => {
          const c = view.counters[cid]!;
          return (
            <label key={cid} className="check-row">
              <input
                type="checkbox"
                checked={selectedAdvancers.includes(cid)}
                onChange={() => toggleAdv(cid)}
              />
              <span>{c.name}</span>
            </label>
          );
        })}
        {reliefCastle && (
          <label className="check-row" data-testid="relief-castle-option">
            <input
              type="checkbox"
              checked={enterReliefCastle}
              onChange={(e) => setEnterReliefCastle(e.target.checked)}
            />
            <span>
              Continue into relieved castle {reliefCastle.name} (Rule 17.12.1)
            </span>
          </label>
        )}
        <div className="btn-row">
          <button
            type="button"
            className="btn-primary"
            data-testid="confirm-advance-btn"
            onClick={() =>
              onDispatch(
                {
                  type: 'resolveAdvanceChoice',
                  playerId: humanPlayerId,
                  counterIds: selectedAdvancers,
                  ...(reliefCastle && enterReliefCastle
                    ? { enterReliefCastle: true, reliefInsideCastle: true }
                    : {}),
                },
                false,
              )
            }
          >
            Advance ({selectedAdvancers.length})
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() =>
              onDispatch(
                { type: 'resolveAdvanceChoice', playerId: humanPlayerId, counterIds: [] },
                false,
              )
            }
          >
            Hold Position
          </button>
        </div>
      </div>
    </section>
  );
};

export const PrisonerCaptureChoiceCard: React.FC<{
  readonly pending: Extract<PendingDecision, { kind: 'prisoner_capture_choice' }>;
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly humanPlayerId: PlayerId;
  readonly onDispatch: (action: GameAction, trackUndo: boolean) => void;
}> = ({ pending, view, catalog, humanPlayerId, onDispatch }) => {
  const monarch = view.counters[pending.monarchId];
  const factionName = catalog.factions.get(pending.factionId)?.name ?? pending.factionId;
  return (
    <section className="panel panel--accent" data-testid="prisoner-capture-choice-panel">
      <h2>No Unbesieged Prison Castle (Rule 28.3.2)</h2>
      <p className="muted">
        You captured {monarch?.name ?? pending.monarchId} of {factionName}, but control no
        unbesieged castle. Free the captive or execute immediately (0 extra VP, -1 diplomacy penalty)?
      </p>
      <div className="btn-row">
        <button
          type="button"
          className="btn-primary"
          data-testid="free-prisoner-btn"
          onClick={() =>
            onDispatch(
              { type: 'resolvePrisonerCaptureChoice', playerId: humanPlayerId, execute: false },
              false,
            )
          }
        >
          Free Captive
        </button>
        <button
          type="button"
          className="btn-secondary"
          data-testid="execute-prisoner-choice-btn"
          onClick={() =>
            onDispatch(
              { type: 'resolvePrisonerCaptureChoice', playerId: humanPlayerId, execute: true },
              false,
            )
          }
        >
          Execute Captive
        </button>
      </div>
    </section>
  );
};

export const PlayerReentryVoteCard: React.FC<{
  readonly pending: Extract<PendingDecision, { kind: 'player_reentry_vote' }>;
  readonly view: PlayerView;
  readonly humanPlayerId: PlayerId;
  readonly onDispatch: (action: GameAction, trackUndo: boolean) => void;
}> = ({ pending, view, humanPlayerId, onDispatch }) => {
  const elimName = view.players[pending.eliminatedPlayerId]?.name ?? pending.eliminatedPlayerId;
  return (
    <section className="panel panel--accent" data-testid="player-reentry-vote-panel">
      <h2>Player Re-Entry Vote (Rule 28.2.7)</h2>
      <p className="muted">
        {elimName} was eliminated. Unanimous approval grants them a random available neutral kingdom
        at 0 VP. Any single veto blocks re-entry.
      </p>
      <div className="btn-row">
        <button
          type="button"
          className="btn-primary"
          data-testid="approve-reentry-btn"
          onClick={() =>
            onDispatch(
              { type: 'resolvePlayerReentryVote', playerId: humanPlayerId, approve: true },
              false,
            )
          }
        >
          Approve Re-Entry
        </button>
        <button
          type="button"
          className="btn-secondary"
          data-testid="veto-reentry-btn"
          onClick={() =>
            onDispatch(
              { type: 'resolvePlayerReentryVote', playerId: humanPlayerId, approve: false },
              false,
            )
          }
        >
          Veto Re-Entry
        </button>
      </div>
    </section>
  );
};

export const CasualtyChoiceCard: React.FC<{
  readonly pending: Extract<PendingDecision, { kind: 'combat_casualty_choice' }>;
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly humanPlayerId: PlayerId;
  readonly selected: readonly CounterId[];
  readonly onToggle: (counterId: CounterId) => void;
  readonly unitLabel: (counterId: CounterId) => string;
  readonly onDispatch: (action: GameAction, trackUndo: boolean) => void;
}> = ({ pending, view, catalog, humanPlayerId, selected, onToggle, unitLabel, onDispatch }) => {
  // The roll that caused these losses, so the choice isn't made blind.
  const battle = [...view.log].reverse().find((entry) => entry.message.includes('→ Losses'));
  return (
    <section className="panel panel--accent" data-testid="casualty-choice-panel">
      <h2>Select {pending.requiredLosses} Casualty(s)</h2>
      {battle && (
        <div className="glassbox" data-testid="casualty-battle-result">
          <div className="glassbox-title">The Roll · you are the {pending.side}</div>
          <p className="muted">{humanizeMessage(catalog, battle.message)}</p>
        </div>
      )}
      <div className="action-stack">
        {pending.eligibleCounterIds.map((cid) => (
          <label key={cid} className="check-row">
            <input type="checkbox" checked={selected.includes(cid)} onChange={() => onToggle(cid)} />
            <span>{unitLabel(cid)}</span>
          </label>
        ))}
        <button
          type="button"
          className="btn-primary"
          disabled={selected.length !== pending.requiredLosses}
          onClick={() =>
            onDispatch(
              { type: 'resolveCasualtyChoice', playerId: humanPlayerId, counterIds: selected },
              false,
            )
          }
        >
          Confirm Casualties ({selected.length}/{pending.requiredLosses})
        </button>
      </div>
    </section>
  );
};
