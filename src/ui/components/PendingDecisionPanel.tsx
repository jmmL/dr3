import React, { useEffect, useState } from 'react';
import type {
  CounterId,
  GameAction,
  HexCoord,
  PendingDecision,
  PlayerId,
  PlayerView,
  ReferenceCatalog,
} from '@/engine/types';
import { hexKey } from '@/engine/types';
import { computeCombatMath } from '@/engine/rules/combat';
import { formatHexLabel } from '@/ui/map-calibration';

interface PendingDecisionPanelProps {
  readonly pending: PendingDecision;
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly humanPlayerId: PlayerId;
  readonly eligibleRegularReplacements: readonly CounterId[];
  readonly eligibleMercenaryReserves: readonly CounterId[];
  readonly friendlyCastleHexes: readonly HexCoord[];
  readonly friendlyPortHexes: readonly HexCoord[];
  readonly onDispatch: (action: GameAction, trackUndo: boolean) => void;
}

export const PendingDecisionPanel: React.FC<PendingDecisionPanelProps> = ({
  pending,
  view,
  catalog,
  humanPlayerId,
  eligibleRegularReplacements,
  eligibleMercenaryReserves,
  friendlyCastleHexes,
  friendlyPortHexes,
  onDispatch,
}) => {
  const [selectedCasualties, setSelectedCasualties] = useState<CounterId[]>([]);
  const [selectedAdvancers, setSelectedAdvancers] = useState<CounterId[]>([]);
  const [selectedRetreatDest, setSelectedRetreatDest] = useState<number>(0);
  const [selectedMercId, setSelectedMercId] = useState<string>('');
  const [selectedMercHexIdx, setSelectedMercHexIdx] = useState<number>(0);

  useEffect(() => {
    if (pending.kind === 'combat_casualty_choice') {
      setSelectedCasualties(pending.eligibleCounterIds.slice(0, pending.requiredLosses));
    } else if (pending.kind === 'combat_advance_choice') {
      setSelectedAdvancers([...pending.eligibleCounterIds]);
    } else if (pending.kind === 'combat_retreat_choice') {
      setSelectedRetreatDest(0);
    } else if (pending.kind === 'event_replacement_choice') {
      setSelectedMercId(eligibleMercenaryReserves[0] ?? '');
      setSelectedMercHexIdx(0);
    }
  }, [pending, eligibleMercenaryReserves]);

  if (pending.playerId !== humanPlayerId) {
    return (
      <section className="panel panel--accent">
        <h2>Waiting on {view.players[pending.playerId]?.name ?? 'Opponent'}</h2>
        <p className="muted">Resolving {pending.kind.replace(/_/g, ' ')}…</p>
      </section>
    );
  }

  if (pending.kind === 'zorn_deployment') {
    return (
      <section className="panel panel--accent" data-testid="zorn-deployment-panel">
        <h2>Zorn Setup (Rule 30.2.1)</h2>
        <p className="muted">
          Placed {pending.placedHexes.length} / {pending.counterIds.length} Nithmere armies. Click a
          highlighted Zorn mountain/pass hex (no two adjacent).
        </p>
        <button
          type="button"
          className="btn-primary"
          data-testid="auto-deploy-zorn-btn"
          onClick={() => onDispatch({ type: 'autoPlaceZornUnits', playerId: humanPlayerId }, true)}
        >
          Auto-Deploy Remaining
        </button>
      </section>
    );
  }

  if (pending.kind === 'event_loss_choice') {
    return (
      <section className="panel panel--accent" data-testid="event-loss-panel">
        <h2>{pending.eventName} — Choose Unit to Lose</h2>
        <p className="muted">Select one eligible unit to eliminate:</p>
        <div className="action-stack">
          {pending.eligibleCounterIds.map((cid) => {
            const c = view.counters[cid]!;
            return (
              <button
                key={cid}
                type="button"
                className="btn-secondary"
                data-testid={`event-loss-${cid}`}
                onClick={() =>
                  onDispatch(
                    { type: 'resolveEventLoss', playerId: humanPlayerId, counterId: cid },
                    false,
                  )
                }
              >
                Lose {c.name} ({c.type})
              </button>
            );
          })}
        </div>
      </section>
    );
  }

  if (pending.kind === 'event_replacement_choice') {
    const mercCounter = selectedMercId ? view.counters[selectedMercId] : undefined;
    const hexOptions = mercCounter?.type === 'fleet' ? friendlyPortHexes : friendlyCastleHexes;
    const chosenHex = hexOptions[selectedMercHexIdx] ?? hexOptions[0];

    return (
      <section className="panel panel--accent" data-testid="event-replacement-panel">
        <h2>
          {pending.eventName} ({pending.remainingCount} left)
        </h2>
        {pending.allowRegular && eligibleRegularReplacements.length > 0 && (
          <div className="action-stack">
            <strong className="mini-label">Return Eliminated Regular:</strong>
            {eligibleRegularReplacements.slice(0, 6).map((cid) => {
              const c = view.counters[cid]!;
              return (
                <button
                  key={cid}
                  type="button"
                  className="btn-primary"
                  onClick={() =>
                    onDispatch(
                      {
                        type: 'resolveEventReplacement',
                        playerId: humanPlayerId,
                        choice: { kind: 'regular', counterId: cid },
                      },
                      false,
                    )
                  }
                >
                  Return {c.name}
                </button>
              );
            })}
          </div>
        )}

        {pending.allowMercenary && eligibleMercenaryReserves.length > 0 && chosenHex && (
          <div className="action-stack" style={{ marginTop: '0.5rem' }}>
            <strong className="mini-label">Deploy Mercenary:</strong>
            <select value={selectedMercId} onChange={(e) => setSelectedMercId(e.target.value)}>
              {eligibleMercenaryReserves.map((cid) => (
                <option key={cid} value={cid}>
                  {view.counters[cid]!.name} ({view.counters[cid]!.type})
                </option>
              ))}
            </select>
            <select
              value={selectedMercHexIdx}
              onChange={(e) => setSelectedMercHexIdx(Number(e.target.value))}
            >
              {hexOptions.map((h, idx) => (
                <option key={`${h.col},${h.row}`} value={idx}>
                  {formatHexLabel(h.col, h.row)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn-primary"
              data-testid="deploy-merc-btn"
              onClick={() =>
                onDispatch(
                  {
                    type: 'resolveEventReplacement',
                    playerId: humanPlayerId,
                    choice: {
                      kind: 'mercenary',
                      counterId: selectedMercId || eligibleMercenaryReserves[0]!,
                      col: chosenHex.col,
                      row: chosenHex.row,
                    },
                  },
                  false,
                )
              }
            >
              Deploy Mercenary
            </button>
          </div>
        )}

        <button
          type="button"
          className="btn-ghost"
          style={{ marginTop: '0.5rem' }}
          onClick={() =>
            onDispatch(
              { type: 'resolveEventReplacement', playerId: humanPlayerId, choice: { kind: 'skip' } },
              false,
            )
          }
        >
          Done / Skip Remaining
        </button>
      </section>
    );
  }

  if (pending.kind === 'combat_retreat_choice') {
    const dest = pending.legalDestinations[selectedRetreatDest] ?? pending.legalDestinations[0];
    const attack = view.turnState.declaredAttacks.find((a) => a.id === pending.attackId);
    const combatMath = attack
      ? computeCombatMath(view, catalog, attack.attackerCounterIds, pending.targetHex, pending.playerId)
      : null;
    const fmt = (n: number) => `${n >= 0 ? '+' : ''}${n}`;
    return (
      <section className="panel panel--accent" data-testid="retreat-choice-panel">
        <h2>Retreat Before Combat? (Rule 25.2)</h2>
        <p className="muted">
          Your forces at {formatHexLabel(pending.targetHex.col, pending.targetHex.row)} are under
          attack! Attempt retreat (Human 4+, Non-Human 3+) or stand and fight?
        </p>
        {combatMath && (
          <div className="glassbox" data-testid="retreat-combat-glassbox">
            <div className="glassbox-title">If You Stand &amp; Fight</div>
            <div className="glassbox-row">
              <span>Attacker ({combatMath.attackerUnitCount})</span>
              <span className="num">{fmt(combatMath.totalAttackerMod)}</span>
            </div>
            <div className="glassbox-row">
              <span>
                Defender ({combatMath.defenderUnitCount}
                {combatMath.mountainPassDoubled ? ' ×2 pass' : ''})
              </span>
              <span className="num">{fmt(combatMath.totalDefenderMod)}</span>
            </div>
          </div>
        )}
        {dest && (
          <div className="action-stack">
            <select
              value={selectedRetreatDest}
              onChange={(e) => setSelectedRetreatDest(Number(e.target.value))}
            >
              {pending.legalDestinations.map((d, idx) => {
                const isOwnCastle =
                  d.col === pending.targetHex.col && d.row === pending.targetHex.row;
                const disp = pending.displacementByDestKey?.[hexKey(d.col, d.row)];
                const label = isOwnCastle
                  ? `Retreat inside castle (${formatHexLabel(d.col, d.row)})`
                  : disp
                    ? `Retreat to ${formatHexLabel(d.col, d.row)} (displaces ally to ${formatHexLabel(disp.displacedTo.col, disp.displacedTo.row)})`
                    : `Retreat to ${formatHexLabel(d.col, d.row)}`;
                return (
                  <option key={`${d.col},${d.row}`} value={idx}>
                    {label}
                  </option>
                );
              })}
            </select>
            <button
              type="button"
              className="btn-secondary"
              data-testid="attempt-retreat-btn"
              onClick={() =>
                onDispatch(
                  {
                    type: 'resolveRetreatChoice',
                    playerId: humanPlayerId,
                    attemptRetreat: true,
                    destination: dest,
                  },
                  false,
                )
              }
            >
              Attempt Retreat
            </button>
          </div>
        )}
        <button
          type="button"
          className="btn-primary"
          style={{ marginTop: '0.4rem', width: '100%' }}
          data-testid="stand-fight-btn"
          onClick={() =>
            onDispatch(
              { type: 'resolveRetreatChoice', playerId: humanPlayerId, attemptRetreat: false },
              false,
            )
          }
        >
          Stand &amp; Fight
        </button>
      </section>
    );
  }

  if (pending.kind === 'combat_casualty_choice') {
    const toggle = (cid: CounterId) => {
      setSelectedCasualties((prev) =>
        prev.includes(cid) ? prev.filter((id) => id !== cid) : [...prev, cid],
      );
    };
    return (
      <section className="panel panel--accent" data-testid="casualty-choice-panel">
        <h2>Select {pending.requiredLosses} Casualty(s)</h2>
        <div className="action-stack">
          {pending.eligibleCounterIds.map((cid) => {
            const c = view.counters[cid]!;
            return (
              <label key={cid} className="check-row">
                <input
                  type="checkbox"
                  checked={selectedCasualties.includes(cid)}
                  onChange={() => toggle(cid)}
                />
                <span>{c.name}</span>
              </label>
            );
          })}
          <button
            type="button"
            className="btn-primary"
            disabled={selectedCasualties.length !== pending.requiredLosses}
            onClick={() =>
              onDispatch(
                {
                  type: 'resolveCasualtyChoice',
                  playerId: humanPlayerId,
                  counterIds: selectedCasualties,
                },
                false,
              )
            }
          >
            Confirm Casualties ({selectedCasualties.length}/{pending.requiredLosses})
          </button>
        </div>
      </section>
    );
  }

  const toggleAdv = (cid: CounterId) => {
    setSelectedAdvancers((prev) =>
      prev.includes(cid) ? prev.filter((id) => id !== cid) : [...prev, cid],
    );
  };
  return (
    <section className="panel panel--accent" data-testid="advance-choice-panel">
      <h2>Advance Into {formatHexLabel(pending.targetHex.col, pending.targetHex.row)}?</h2>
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
