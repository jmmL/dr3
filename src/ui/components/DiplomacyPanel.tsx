import React, { useMemo, useState } from 'react';
import type {
  CardId,
  DiplomacyFunctionKind,
  FactionId,
  GameAction,
  PlayerId,
  PlayerView,
  ReferenceCatalog,
} from '@/engine/types';

interface DiplomacyPanelProps {
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly humanPlayerId: PlayerId;
  readonly onDispatch: (action: GameAction, trackUndo: boolean) => void;
}

export const DiplomacyPanel: React.FC<DiplomacyPanelProps> = ({
  view,
  catalog,
  humanPlayerId,
  onDispatch,
}) => {
  const humanPlayer = view.players[humanPlayerId]!;
  const hand = humanPlayer.hand ?? [];
  const [dipFn, setDipFn] = useState<DiplomacyFunctionKind>('activate');
  const [dipTargetInput, setDipTargetInput] = useState<string>('');
  const [dipCard, setDipCard] = useState<string>('');

  const neutralFactions = useMemo(
    () =>
      catalog.factionOrder
        .map((id) => view.factions[id]!)
        .filter((f) => f.status === 'neutral'),
    [catalog.factionOrder, view.factions],
  );
  const enemyAllies = useMemo(
    () =>
      catalog.factionOrder
        .map((id) => view.factions[id]!)
        .filter((f) => f.status === 'allied' && f.controllerPlayerId !== humanPlayerId),
    [catalog.factionOrder, view.factions, humanPlayerId],
  );
  const enemyPlayers = useMemo(
    () => view.playerIds.filter((pid) => pid !== humanPlayerId && !view.players[pid]!.eliminated),
    [view.playerIds, view.players, humanPlayerId],
  );

  const dipTarget = useMemo(() => {
    if (dipFn === 'activate') {
      return neutralFactions.some((f) => f.id === dipTargetInput)
        ? dipTargetInput
        : (neutralFactions[0]?.id ?? '');
    }
    if (dipFn === 'deactivate' || dipFn === 'assassinate') {
      return enemyAllies.some((f) => f.id === dipTargetInput)
        ? dipTargetInput
        : (enemyAllies[0]?.id ?? '');
    }
    return enemyPlayers.includes(dipTargetInput) ? dipTargetInput : (enemyPlayers[0] ?? '');
  }, [dipFn, dipTargetInput, neutralFactions, enemyAllies, enemyPlayers]);

  if (view.turnState.diplomacyDone) {
    return (
      <section className="command-card" data-testid="stage-diplomacy-panel">
        <div className="command-title">Step C — Diplomacy Complete</div>
        <p className="muted">Your ambassador has returned from this turn&apos;s mission.</p>
        <button
          type="button"
          className="btn-primary"
          data-testid="advance-stage-btn"
          onClick={() => onDispatch({ type: 'advanceStage', playerId: humanPlayerId }, true)}
        >
          Continue to Sieges →
        </button>
      </section>
    );
  }

  const isCardFn = dipFn === 'activate' || dipFn === 'deactivate';
  const effectiveCard = hand.includes(dipCard) ? dipCard : '';

  return (
    <section className="command-card" data-testid="stage-diplomacy-panel">
      <div className="command-title">Step C — Conduct Diplomacy</div>
      <div className="action-stack">
        <select
          aria-label="Diplomatic function"
          value={dipFn}
          onChange={(e) => setDipFn(e.target.value as DiplomacyFunctionKind)}
        >
          <option value="activate">Activate Neutral Monarch (6+)</option>
          {enemyAllies.length > 0 && <option value="deactivate">Deactivate Enemy Ally (7+)</option>}
          {enemyAllies.length > 0 && !humanPlayer.usedAssassination && (
            <option value="assassinate">Assassinate Enemy Ally (1/game)</option>
          )}
          {enemyPlayers.length > 0 && <option value="duel">Duel Enemy Ambassador</option>}
        </select>

        <select
          aria-label="Diplomacy target"
          data-testid="diplomacy-target-select"
          value={dipTarget}
          onChange={(e) => setDipTargetInput(e.target.value)}
        >
          {dipFn === 'activate' &&
            neutralFactions.map((f) => {
              const def = catalog.factions.get(f.id)!;
              const pName =
                f.personalityRevealed && f.personalityCardId !== null
                  ? catalog.personalityById.get(f.personalityCardId)?.name
                  : 'Hidden';
              const pen = f.diplomaticPenalties[humanPlayerId] ?? 0;
              return (
                <option key={f.id} value={f.id}>
                  {def.name} ({pName}
                  {pen > 0 ? `, -${pen} pen` : ''})
                </option>
              );
            })}
          {(dipFn === 'deactivate' || dipFn === 'assassinate') &&
            enemyAllies.map((f) => {
              const def = catalog.factions.get(f.id)!;
              return (
                <option key={f.id} value={f.id}>
                  {def.name}
                </option>
              );
            })}
          {dipFn === 'duel' &&
            enemyPlayers.map((pid) => (
              <option key={pid} value={pid}>
                {view.players[pid]!.name}
              </option>
            ))}
        </select>

        {isCardFn && (
          <select
            aria-label="Diplomacy card"
            data-testid="diplomacy-card-select"
            value={effectiveCard}
            onChange={(e) => setDipCard(e.target.value)}
          >
            <option value="">No Diplomacy Card (+0)</option>
            {hand.map((cid) => {
              const card = catalog.diplomacyById.get(cid);
              return (
                <option key={cid} value={cid}>
                  {card?.name ?? cid}
                </option>
              );
            })}
          </select>
        )}

        <div className="btn-row">
          <button
            type="button"
            className="btn-primary"
            data-testid="attempt-diplomacy-btn"
            disabled={!dipTarget}
            onClick={() =>
              onDispatch(
                {
                  type: 'attemptDiplomacy',
                  playerId: humanPlayerId,
                  fn: dipFn,
                  ...(dipFn === 'duel'
                    ? { targetPlayerId: dipTarget }
                    : { targetFactionId: dipTarget as FactionId }),
                  ...(isCardFn && effectiveCard ? { cardId: effectiveCard as CardId } : {}),
                },
                false,
              )
            }
          >
            Send Ambassador
          </button>
          <button
            type="button"
            className="btn-secondary"
            data-testid="skip-diplomacy-btn"
            onClick={() => onDispatch({ type: 'skipDiplomacy', playerId: humanPlayerId }, true)}
          >
            Skip
          </button>
        </div>
      </div>
    </section>
  );
};
