import React from 'react';
import type {
  DeclaredAttack,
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
  getAttackTargetHexes,
  listCombinedTargets,
  findUnassignedMandatoryAttackers,
  getOutsideEnemyCombatUnits,
} from '@/engine/rules/combat';
import { describeHex, humanizeMessage } from '@/ui/place-names';
import type { ConfirmRequest } from './Modal';

interface CombatStagePanelProps {
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly humanPlayerId: PlayerId;
  readonly selectedCounterIds: readonly CounterId[];
  readonly hoveredHexKey: string | null;
  readonly attackableHexKeys: ReadonlySet<string>;
  readonly eligibleSiegeCastles: readonly string[];
  readonly onDispatch: (action: GameAction, trackUndo: boolean) => void;
  readonly canStillAttack: boolean;
  readonly onConfirmRequest: (request: ConfirmRequest) => void;
}

function targetLabel(catalog: ReferenceCatalog, attack: DeclaredAttack): string {
  return getAttackTargetHexes(attack)
    .map((h) => describeHex(catalog, h.col, h.row))
    .join(' and ');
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
        {math.effectiveDefenderStrength === math.defenderUnitCount * 2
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
  eligibleSiegeCastles,
  onDispatch,
  canStillAttack,
  onConfirmRequest,
}) => {
  const endTurn = () => onDispatch({ type: 'endPlayerTurn', playerId: humanPlayerId }, false);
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
  const combinedTargets =
    !view.turnState.declarationsClosed && selectedCounterIds.length > 0
      ? listCombinedTargets(view, catalog, humanPlayerId, selectedCounterIds)
      : [];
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
            Select adjacent units and tap a target hex marked ⚔ to declare an attack (optional).
          </p>
          {hoverCombatMath && hoverTargetCoord && (
            <CombatMathBox
              title={`Preview · ${describeHex(catalog, hoverTargetCoord.col, hoverTargetCoord.row)}`}
              math={hoverCombatMath}
            />
          )}
          {combinedTargets.map(([first, second]) => {
            const label = `${describeHex(catalog, first.col, first.row)} and ${describeHex(catalog, second.col, second.row)}`;
            const defender = getOutsideEnemyCombatUnits(view, humanPlayerId, first)[0]!.ownerPlayerId!;
            const m = computeCombatMath(view, catalog, selectedCounterIds, first, defender, [second]);
            return (
              <div key={label} className="action-stack" style={{ marginBottom: '0.5rem' }}>
                {m && <CombatMathBox title={`Both stacks · ${label}`} math={m} />}
                <button
                  type="button"
                  className="btn-secondary"
                  data-testid="attack-both-btn"
                  onClick={() =>
                    onDispatch(
                      {
                        type: 'declareAttack',
                        playerId: humanPlayerId,
                        attackerCounterIds: selectedCounterIds,
                        targetHex: first,
                        additionalTargetHexes: [second],
                      },
                      true,
                    )
                  }
                >
                  Attack both at once: {label}
                </button>
              </div>
            );
          })}
          {eligibleSiegeCastles.map((cid) => (
            <button
              key={cid}
              type="button"
              className="btn-secondary"
              style={{ marginBottom: '0.5rem' }}
              onClick={() =>
                onDispatch({ type: 'declareSiege', playerId: humanPlayerId, castleId: cid }, false)
              }
            >
              Declare Siege on {view.castles[cid]?.name ?? cid}
            </button>
          ))}
          {declared.length > 0 && (
            <div className="action-stack" style={{ marginBottom: '0.5rem' }}>
              {declared.map((atk) => {
                const m = computeCombatMath(
                  view,
                  catalog,
                  atk.attackerCounterIds,
                  atk.targetHex,
                  atk.defenderPlayerId,
                  atk.additionalTargetHexes,
                );
                return m ? (
                  <CombatMathBox
                    key={atk.id}
                    title={`Declared · ${targetLabel(catalog, atk)}`}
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
              onClick={() => {
                if (!canStillAttack) {
                  endTurn();
                  return;
                }
                onConfirmRequest({
                  title: 'End turn without attacking?',
                  message: 'You can still attack. Ending the turn cannot be undone.',
                  confirmLabel: 'End turn',
                  onConfirm: endTurn,
                });
              }}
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
              atk.additionalTargetHexes,
            );
            return (
              <div key={atk.id} className="action-stack">
                {m && (
                  <CombatMathBox
                    title={`Odds · ${targetLabel(catalog, atk)}`}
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
                  Resolve Battle at {targetLabel(catalog, atk)}
                </button>
              </div>
            );
          })}
          {latestCombatLog && (
            <div className="glassbox" data-testid="combat-result-box">
              <div className="glassbox-title">Last Battle Result</div>
              <p className="muted">{humanizeMessage(catalog, latestCombatLog.message)}</p>
            </div>
          )}
        </div>
      ) : (
        <>
          {latestCombatLog ? (
            <div className="glassbox" data-testid="combat-result-box">
              <div className="glassbox-title">Battle Result</div>
              <p className="muted">{humanizeMessage(catalog, latestCombatLog.message)}</p>
            </div>
          ) : (
            <p className="muted">All declared battles resolved.</p>
          )}
          <button
            type="button"
            className="btn-primary"
            data-testid="end-turn-btn"
            onClick={endTurn}
          >
            End Player Turn
          </button>
        </>
      )}
    </section>
  );
};
