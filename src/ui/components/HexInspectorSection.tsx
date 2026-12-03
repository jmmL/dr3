import React from 'react';
import type {
  Counter,
  CounterId,
  GameAction,
  HexCoord,
  PlayerId,
  PlayerView,
  ReferenceCatalog,
} from '@/engine/types';
import { getHex, hasTerrain } from '@/engine/map/hex-grid';
import { ISLE_OF_FRIGHT_COORD, isPortHex } from '@/engine/map/terrain';
import { formatHexLabel } from '@/ui/map-calibration';
import { AnchorIcon, CastleIcon, CrownIcon, ScrollIcon, ShipIcon, SwordsIcon } from './Icons';

interface HexInspectorSectionProps {
  readonly view: PlayerView;
  readonly catalog: ReferenceCatalog;
  readonly humanPlayerId: PlayerId;
  readonly isHumanTurn: boolean;
  readonly selectedHex: HexCoord | null;
  readonly selectedCounterIds: readonly CounterId[];
  readonly onToggleCounterSelection: (counterId: CounterId) => void;
  readonly onSelectAllInHex: (counterIds: readonly CounterId[]) => void;
  readonly onDispatch: (action: GameAction, trackUndo: boolean) => void;
}

function unitTypeIcon(type: Counter['type']) {
  switch (type) {
    case 'monarch':
      return <CrownIcon size={13} className="unit-icon" />;
    case 'fleet':
      return <ShipIcon size={13} className="unit-icon" />;
    case 'army':
      return <SwordsIcon size={13} className="unit-icon" />;
    case 'ambassador':
      return <ScrollIcon size={13} className="unit-icon" />;
  }
}

export const HexInspectorSection: React.FC<HexInspectorSectionProps> = ({
  view,
  catalog,
  humanPlayerId,
  isHumanTurn,
  selectedHex,
  selectedCounterIds,
  onToggleCounterSelection,
  onSelectAllInHex,
  onDispatch,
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

  const mySelectableInHex = countersInSelectedHex.filter(
    (c) => c.ownerPlayerId === humanPlayerId && c.type !== 'ambassador',
  );
  const canToggleCastle =
    isHumanTurn &&
    view.stage === 'movement' &&
    castle &&
    !castle.plundered &&
    castle.controlledByPlayerId === humanPlayerId &&
    selectedCounterIds.length > 0 &&
    selectedCounterIds.every((id) => mySelectableInHex.some((c) => c.id === id));

  const myFleetsInHex = countersInSelectedHex.filter(
    (c) => c.ownerPlayerId === humanPlayerId && c.type === 'fleet',
  );
  const myFleetIds = new Set(myFleetsInHex.map((f) => f.id));
  const cargoAboardFleetsInHex = Object.values(view.counters).filter(
    (c) => c.location.kind === 'aboardFleet' && myFleetIds.has(c.location.fleetId),
  );
  const castawaysInSelectedHex: Counter[] = selectedHex
    ? Object.values(view.counters).filter(
        (c) =>
          c.location.kind === 'castaway' &&
          c.location.col === selectedHex.col &&
          c.location.row === selectedHex.row,
      )
    : [];
  const isIsleOfFright = Boolean(
    selectedHex &&
      selectedHex.col === ISLE_OF_FRIGHT_COORD.col &&
      selectedHex.row === ISLE_OF_FRIGHT_COORD.row,
  );
  const canDebarkHere = Boolean(
    isHumanTurn &&
      view.stage === 'movement' &&
      selectedHex &&
      hexData &&
      !isIsleOfFright &&
      (isPortHex(hexData) || (hasTerrain(hexData, 'seashore') && !hasTerrain(hexData, 'mountain'))),
  );
  const findEmbarkFleetFor = (unit: Counter): Counter | undefined => {
    if (!isHumanTurn || view.stage !== 'movement' || unit.hasMoved) return undefined;
    if (unit.type !== 'army' && unit.type !== 'monarch') return undefined;
    return myFleetsInHex.find((fleet) => {
      if (unit.type === 'monarch') return true;
      return !Object.values(view.counters).some(
        (other) =>
          other.location.kind === 'aboardFleet' &&
          other.location.fleetId === fleet.id &&
          other.type === 'army',
      );
    });
  };

  return (
    <section className="section-block" data-testid="hex-inspector">
      <div className="section-header-row">
        <h2 className="section-heading">Hex Dossier</h2>
        {selectedHex && (
          <span className="coord-label num">{formatHexLabel(selectedHex.col, selectedHex.row)}</span>
        )}
      </div>

      {!selectedHex || !hexData ? (
        <p className="muted">Click any hex on Minaria to inspect terrain, castles, and stacks.</p>
      ) : (
        <div className="dossier">
          <div className="dossier-name">{hexData.name ?? 'Open Terrain'}</div>
          <div className="meta-tags">
            {hexData.kingdom && (
              <span className="meta-tag">
                <span
                  className="faction-swatch faction-swatch--xs"
                  style={{
                    backgroundColor: catalog.factions.get(hexData.kingdom)?.color ?? '#94a3b8',
                  }}
                />
                {catalog.factions.get(hexData.kingdom)?.name ?? hexData.kingdom}
              </span>
            )}
            {hexData.terrains.map((t) => (
              <span key={t} className="meta-tag">
                {t.replace('_', ' ')}
              </span>
            ))}
          </div>

          {castle && (
            <div className="castle-strip">
              <span className="castle-strip-main">
                <CastleIcon size={13} />
                <strong>{castle.isRoyal ? 'Royal Castle' : 'Castle'}</strong>
                <span className="num">DEF {castle.intrinsicDefense}</span>
              </span>
              <span className="castle-strip-flags">
                {castle.isPort && (
                  <span className="meta-tag">
                    <AnchorIcon size={11} /> Port
                  </span>
                )}
                {castle.plundered && <span className="meta-tag meta-tag--danger">Plundered</span>}
              </span>
            </div>
          )}

          {countersInSelectedHex.length === 0 ? (
            <p className="muted">No counters deployed in this hex.</p>
          ) : (
            <>
              {mySelectableInHex.length > 1 &&
                (view.stage === 'movement' || view.stage === 'combat') && (
                  <div className="inline-actions">
                    <button
                      type="button"
                      className="btn-inline"
                      onClick={() => onSelectAllInHex(mySelectableInHex.map((c) => c.id))}
                    >
                      Select all ({mySelectableInHex.length})
                    </button>
                    <button
                      type="button"
                      className="btn-inline"
                      onClick={() => onSelectAllInHex([])}
                    >
                      Clear
                    </button>
                  </div>
                )}
              <ul className="data-list">
                {countersInSelectedHex.map((c) => {
                  const isMine = c.ownerPlayerId === humanPlayerId && c.type !== 'ambassador';
                  const isSelected = selectedCounterIds.includes(c.id);
                  const insideLabel =
                    c.location.kind === 'hex' && c.location.insideCastle ? ' · Inside' : '';
                  const fleetArmyCount =
                    c.type === 'fleet'
                      ? cargoAboardFleetsInHex.filter(
                          (cargo) =>
                            cargo.location.kind === 'aboardFleet' &&
                            cargo.location.fleetId === c.id &&
                            cargo.type === 'army',
                        ).length
                      : 0;
                  const fleetCapLabel = c.type === 'fleet' ? ` · Cargo ${fleetArmyCount}/1 army` : '';
                  return (
                    <li
                      key={c.id}
                      className={`data-row ${isSelected ? 'data-row--selected' : ''}`}
                    >
                      <label className="check-row">
                        {isMine && (view.stage === 'movement' || view.stage === 'combat') && (
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => onToggleCounterSelection(c.id)}
                          />
                        )}
                        {unitTypeIcon(c.type)}
                        <span className="unit-name">
                          {c.name}
                          <span className="muted">
                            {insideLabel}
                            {fleetCapLabel}
                          </span>
                        </span>
                      </label>
                      <span className="num muted">
                        {c.movementRemaining}/{c.movementAllowance} MP
                      </span>
                      {(() => {
                        const targetFleet = isMine ? findEmbarkFleetFor(c) : undefined;
                        if (!targetFleet) return null;
                        return (
                          <button
                            type="button"
                            className="btn-inline"
                            data-testid={`embark-${c.id}`}
                            onClick={() =>
                              onDispatch(
                                {
                                  type: 'embarkCounter',
                                  playerId: humanPlayerId,
                                  counterId: c.id,
                                  fleetId: targetFleet.id,
                                },
                                true,
                              )
                            }
                          >
                            Embark
                          </button>
                        );
                      })()}
                    </li>
                  );
                })}
              </ul>
              {castawaysInSelectedHex.length > 0 && (
                <div className="action-stack" style={{ marginTop: '0.5rem' }} data-testid="castaway-inspector-list">
                  <strong className="mini-label">Castaways on Isle of Fright (-1 Combat/Siege)</strong>
                  <ul className="data-list">
                    {castawaysInSelectedHex.map((m) => (
                      <li key={m.id} className="data-row">
                        <span className="check-row">
                          {unitTypeIcon(m.type)}
                          <span className="unit-name">{m.name} (Adrift — sail friendly fleet here to rescue)</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {cargoAboardFleetsInHex.length > 0 && (
                <div className="action-stack" style={{ marginTop: '0.5rem' }} data-testid="fleet-cargo-list">
                  <strong className="mini-label">Embarked Aboard Fleet(s)</strong>
                  <ul className="data-list">
                    {cargoAboardFleetsInHex.map((cargo) => {
                      const fleetId =
                        cargo.location.kind === 'aboardFleet' ? cargo.location.fleetId : '';
                      const fleetName = view.counters[fleetId]?.name ?? fleetId;
                      return (
                        <li key={cargo.id} className="data-row">
                          <span className="check-row">
                            {unitTypeIcon(cargo.type)}
                            <span className="unit-name">
                              {cargo.name} <span className="muted">({fleetName})</span>
                            </span>
                          </span>
                          {canDebarkHere && selectedHex && cargo.ownerPlayerId === humanPlayerId && (
                            <button
                              type="button"
                              className="btn-inline"
                              data-testid={`debark-${cargo.id}`}
                              onClick={() =>
                                onDispatch(
                                  {
                                    type: 'debarkCounter',
                                    playerId: humanPlayerId,
                                    counterId: cargo.id,
                                    to: selectedHex,
                                  },
                                  true,
                                )
                              }
                            >
                              Debark
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              {canToggleCastle && (
                <div className="btn-row" style={{ marginTop: '0.5rem' }}>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() =>
                      onDispatch(
                        {
                          type: 'toggleCastlePosition',
                          playerId: humanPlayerId,
                          counterIds: selectedCounterIds,
                          insideCastle: true,
                        },
                        true,
                      )
                    }
                  >
                    Enter Castle
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() =>
                      onDispatch(
                        {
                          type: 'toggleCastlePosition',
                          playerId: humanPlayerId,
                          counterIds: selectedCounterIds,
                          insideCastle: false,
                        },
                        true,
                      )
                    }
                  >
                    Move Outside
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
};
