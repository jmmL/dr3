import React, { useEffect, useRef, useState } from 'react';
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
import { describeHex, describeUnitPlace } from '@/ui/place-names';
import {
  AdvanceChoiceCard,
  CasualtyChoiceCard,
  PlayerReentryVoteCard,
  PrisonerCaptureChoiceCard,
} from './LifecycleDecisionCards';
import { filterByTap } from './filter-by-tap';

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
  /** The hex last tapped on the map, used to answer "where?" and "which?" questions. */
  readonly selectedHex: HexCoord | null;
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
  selectedHex,
}) => {
  const [selectedCasualties, setSelectedCasualties] = useState<CounterId[]>([]);
  const [selectedRetreatDest, setSelectedRetreatDest] = useState<number>(0);
  const [selectedMercId, setSelectedMercId] = useState<string>('');
  const [selectedMercHexIdx, setSelectedMercHexIdx] = useState<number>(0);

  useEffect(() => {
    if (pending.kind === 'combat_casualty_choice') {
      setSelectedCasualties(pending.eligibleCounterIds.slice(0, pending.requiredLosses));
    } else if (pending.kind === 'combat_retreat_choice') {
      setSelectedRetreatDest(0);
    } else if (pending.kind === 'event_replacement_choice') {
      setSelectedMercId(eligibleMercenaryReserves[0] ?? '');
      setSelectedMercHexIdx(0);
    }
    // Not the reserve list: it is a new array each render and would undo the player's choice.
  }, [pending]);

  const tappedRef = useRef(selectedHex);
  useEffect(() => {
    if (tappedRef.current === selectedHex) return;
    tappedRef.current = selectedHex;
    if (!selectedHex) return;
    const same = (h: HexCoord) => h.col === selectedHex.col && h.row === selectedHex.row;
    if (pending.kind === 'combat_retreat_choice') {
      const idx = pending.legalDestinations.findIndex(same);
      if (idx >= 0) setSelectedRetreatDest(idx);
    } else if (pending.kind === 'event_replacement_choice') {
      // Armies go to castles and fleets to ports, so the tapped hex may call for the other kind.
      const isFleet = (id: string) => view.counters[id]?.type === 'fleet';
      const current = selectedMercId || eligibleMercenaryReserves[0] || '';
      for (const id of [current, ...eligibleMercenaryReserves]) {
        const idx = (isFleet(id) ? friendlyPortHexes : friendlyCastleHexes).findIndex(same);
        if (idx < 0) continue;
        setSelectedMercId(id);
        setSelectedMercHexIdx(idx);
        break;
      }
    }
  }, [
    selectedHex,
    pending,
    view.counters,
    selectedMercId,
    eligibleMercenaryReserves,
    friendlyPortHexes,
    friendlyCastleHexes,
  ]);

  const unitLabel = (cid: CounterId) => {
    const unit = view.counters[cid]!;
    const place = describeUnitPlace(catalog, view.counters, unit);
    return place ? `${unit.name} · ${place}` : unit.name;
  };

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
        <p className="muted">
          Select one unit to eliminate. Tap a highlighted hex on the map to list only its units.
        </p>
        <div className="action-stack">
          {filterByTap(pending.eligibleCounterIds, view, selectedHex).map((cid) => {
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
                Lose {unitLabel(cid)}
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
            <strong className="mini-label">Deploy Mercenary (or tap a highlighted hex):</strong>
            <select value={selectedMercId} onChange={(e) => setSelectedMercId(e.target.value)}>
              {eligibleMercenaryReserves.map((cid) => {
                const c = view.counters[cid]!;
                const stolenFrom =
                  c.location.kind === 'hex' && c.ownerPlayerId && c.ownerPlayerId !== humanPlayerId
                    ? ` · Steal from ${view.players[c.ownerPlayerId]?.name ?? c.ownerPlayerId}`
                    : '';
                return (
                  <option key={cid} value={cid}>
                    {c.name} ({c.type}){stolenFrom}
                  </option>
                );
              })}
            </select>
            <select
              value={selectedMercHexIdx}
              onChange={(e) => setSelectedMercHexIdx(Number(e.target.value))}
            >
              {hexOptions.map((h, idx) => (
                <option key={`${h.col},${h.row}`} value={idx}>
                  {describeHex(catalog, h.col, h.row)}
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
      ? computeCombatMath(
          view,
          catalog,
          attack.attackerCounterIds,
          attack.targetHex,
          pending.playerId,
          attack.additionalTargetHexes,
        )
      : null;
    const fmt = (n: number) => `${n >= 0 ? '+' : ''}${n}`;
    return (
      <section className="panel panel--accent" data-testid="retreat-choice-panel">
        <h2>Retreat Before Combat? (Rule 25.2)</h2>
        <p className="muted">
          Your forces at {describeHex(catalog, pending.targetHex.col, pending.targetHex.row)} are under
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
                  ? `Retreat inside castle (${describeHex(catalog, d.col, d.row)})`
                  : disp
                    ? `Retreat to ${describeHex(catalog, d.col, d.row)} (displaces ally to ${describeHex(catalog, disp.displacedTo.col, disp.displacedTo.row)})`
                    : `Retreat to ${describeHex(catalog, d.col, d.row)}`;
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
    return (
      <CasualtyChoiceCard
        pending={pending}
        view={view}
        catalog={catalog}
        humanPlayerId={humanPlayerId}
        selected={selectedCasualties}
        onToggle={(cid) =>
          setSelectedCasualties((prev) =>
            prev.includes(cid) ? prev.filter((id) => id !== cid) : [...prev, cid],
          )
        }
        unitLabel={unitLabel}
        onDispatch={onDispatch}
      />
    );
  }

  if (pending.kind === 'prisoner_capture_choice') {
    return (
      <PrisonerCaptureChoiceCard
        pending={pending}
        view={view}
        catalog={catalog}
        humanPlayerId={humanPlayerId}
        onDispatch={onDispatch}
      />
    );
  }

  if (pending.kind === 'player_reentry_vote') {
    return (
      <PlayerReentryVoteCard
        pending={pending}
        view={view}
        humanPlayerId={humanPlayerId}
        onDispatch={onDispatch}
      />
    );
  }

  if (pending.kind === 'combat_advance_choice') {
    return (
      <AdvanceChoiceCard
        catalog={catalog}
        key={pending.id}
        pending={pending}
        view={view}
        humanPlayerId={humanPlayerId}
        onDispatch={onDispatch}
      />
    );
  }

  return null;
};
