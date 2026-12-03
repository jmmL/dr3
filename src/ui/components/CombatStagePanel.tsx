import React from 'react';
import type {
  CounterId,
  GameAction,
  PlayerId,
  PlayerView,
  ReferenceCatalog,
} from '@/engine/types';
import { parseHexKey } from '@/engine/types';
import {
  type CombatMathBreakdown,
  computeCombatMath,
  findUnassignedMandatoryAttackers,
  getOutsideEnemyCombatUnits,
} from '@/engine/rules/combat';
import { formatHexLabel } from '@/ui/map-calibration';

interface CombatStagePanelProps {
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly humanPlayerId: PlayerId;
  readonly selectedCounterIds: readonly CounterId[];
  readonly hoveredHexKey: string | null;
  readonly attackableHexKeys: ReadonlySet<string>;
  readonly onDispatch: (action: GameAction, trackUndo: boolean) => void;
}

function fmtMod(n: number): string {
  return `${n >= 0 ? '+' : ''}${n}`;
}

const CombatMathBox: React.FC<{
  readonly title: string;
  readonly math: CombatMathBreakdown;
}> = ({ title, math }) => (
  <div className="glassbox" data-testid="combat-glassbox">
    <div className="glassbox-title">{title}</div>
    <div className="glassbox-row">
      <span>Attacker Strength</span>
      <span className="num">{math.attackerUnitCount}</span>
    </div>
    <div className="glassbox-row">
      <span>
        Defender Strength{math.mountainPassDoubled ? ' (2× Mountain Pass)' : ''}
      </span>
      <span className="num">
        {math.mountainPassDoubled
          ? `${math.defenderUnitCount}×2 = ${math.effectiveDefenderStrength}`
          : math.effectiveDefenderStrength}
      </span>
    </div>
    {(math.ratioAttackerMod > 0 || math.ratioDefenderMod > 0) && (
      <div className="glassbox-row">
        <span>Strength Ratio Bonus</span>
        <span className="num">
          Att {fmtMod(math.ratioAttackerMod)} / Def {fmtMod(math.ratioDefenderMod)}
        </span>
      </div>
    )}
    {math.mountainDefenderBonus > 0 && (
      <div className="glassbox-row">
        <span>Mountain Terrain</span>
        <span className="num">Def +1</span>
      </div>
    )}
    {(math.attackerCastawayPenalty < 0 || math.defenderCastawayPenalty < 0) && (
      <div className="glassbox-row">
        <span>Castaway Monarch Penalty</span>
        <span className="num">
          Att {fmtMod(math.attackerCastawayPenalty)} / Def {fmtMod(math.defenderCastawayPenalty)}
        </span>
      </div>
    )}
    {(math.attackerPersonalityNotes.length > 0 || math.defenderPersonalityNotes.length > 0) && (
      <div className="glassbox-note">
        {[...math.attackerPersonalityNotes, ...math.defenderPersonalityNotes].join(' · ')}
      </div>
    )}
    <div className="glassbox-row glassbox-row--total">
      <span>Net Die Modifiers</span>
      <span className="num">
        Att {fmtMod(math.totalAttackerMod)} vs Def {fmtMod(math.totalDefenderMod)}
      </span>
    </div>
  </div>
);

export const CombatStagePanel: React.FC<CombatStagePanelProps> = ({
  view,
  catalog,
  humanPlayerId,
  selectedCounterIds,
  hoveredHexKey,
  attackableHexKeys,
  onDispatch,
}) => {
  const declared = view.turnState.declaredAttacks;
  const unresolved = declared.filter((a) => !a.resolved);
  const unassignedMandatory = !view.turnState.declarationsClosed
    ? findUnassignedMandatoryAttackers(view, catalog, humanPlayerId)
    : [];
  const hoverTargetCoord =
    !view.turnState.declarationsClosed && hoveredHexKey && attackableHexKeys.has(hoveredHexKey)
      ? parseHexKey(hoveredHexKey)
      : null;
  const hoverDefenders = hoverTargetCoord
    ? getOutsideEnemyCombatUnits(
        { counters: view.counters } as Parameters<typeof getOutsideEnemyCombatUnits>[0],
        humanPlayerId,
        hoverTargetCoord,
      )
    : [];
  const hoverCombatMath =
    hoverTargetCoord && hoverDefenders.length > 0 && selectedCounterIds.length > 0
      ? computeCombatMath(
          view,
          catalog,
          selectedCounterIds,
          hoverTargetCoord,
          hoverDefenders[0]!.ownerPlayerId!,
        )
      : null;
  const latestCombatLog = [...view.log]
    .reverse()
    .find(
      (entry) =>
        entry.round === view.round &&
        entry.stage === 'combat' &&
        (entry.message.startsWith('Battle at ') || entry.message.includes('retreated')),
    );

  return (
    <section className="command-card" data-testid="stage-combat-panel">
      <div className="command-title">Step F — Combat</div>
      {!view.turnState.declarationsClosed ? (
        <>
          <p className="muted">
            Select adjacent units and click a red target hex to declare an attack (optional).
          </p>
          {hoverCombatMath && hoverTargetCoord && (
            <CombatMathBox
              title={`Preview · ${formatHexLabel(hoverTargetCoord.col, hoverTargetCoord.row)}`}
              math={hoverCombatMath}
            />
          )}
          {declared.length > 0 && (
            <div className="action-stack" style={{ marginBottom: '0.5rem' }}>
              {declared.map((atk) => {
                const m = computeCombatMath(
                  view,
                  catalog,
                  atk.attackerCounterIds,
                  atk.targetHex,
                  atk.defenderPlayerId,
                );
                return m ? (
                  <CombatMathBox
                    key={atk.id}
                    title={`Declared · ${formatHexLabel(atk.targetHex.col, atk.targetHex.row)}`}
                    math={m}
                  />
                ) : null;
              })}
            </div>
          )}
          {unassignedMandatory.length > 0 && (
            <div className="glassbox-warn" data-testid="mandatory-attackers-warning">
              Rule 25.12.1: Assign all eligible units in attacking hexes before closing declarations (
              {unassignedMandatory.map((u) => u.name).join(', ')}).
            </div>
          )}
          {declared.length > 0 ? (
            <button
              type="button"
              className="btn-primary"
              data-testid="close-declarations-btn"
              disabled={unassignedMandatory.length > 0}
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
          {unresolved.map((atk) => {
            const m = computeCombatMath(
              view,
              catalog,
              atk.attackerCounterIds,
              atk.targetHex,
              atk.defenderPlayerId,
            );
            return (
              <div key={atk.id} className="action-stack">
                {m && (
                  <CombatMathBox
                    title={`Odds · ${formatHexLabel(atk.targetHex.col, atk.targetHex.row)}`}
                    math={m}
                  />
                )}
                <button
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
                  Resolve Battle at {formatHexLabel(atk.targetHex.col, atk.targetHex.row)}
                </button>
              </div>
            );
          })}
          {latestCombatLog && (
            <div className="glassbox" data-testid="combat-result-box">
              <div className="glassbox-title">Last Battle Result</div>
              <p className="muted">{latestCombatLog.message}</p>
            </div>
          )}
        </div>
      ) : (
        <>
          {latestCombatLog ? (
            <div className="glassbox" data-testid="combat-result-box">
              <div className="glassbox-title">Battle Result</div>
              <p className="muted">{latestCombatLog.message}</p>
            </div>
          ) : (
            <p className="muted">All declared battles resolved.</p>
          )}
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
