import type { Counter, FactionId, GameAction, GameState, HexCoord, PlayerId, ReferenceCatalog } from '@/engine/types';
import { MAX_ROUNDS, STATE_SCHEMA_VERSION, TURN_STAGES, hexKey } from '@/engine/types';
import { getHex, isAdjacent, isValidHex } from './map/hex-grid';
import {
  canUnitCrossHexsideForCombat,
  canUnitRetreatAcrossHexside,
  isLandBoundaryBlockedForFleet,
  isMajorRiverCrossing,
  isWaterBoundaryBlockedForLand,
} from './map/terrain';
import { findReachableHexes } from './map/pathfinding';
import { MERCENARY_ARMY_COUNT, MERCENARY_FLEET_COUNT } from './rules/setup';
import { isZornMountainOrPass } from './rules/deployment';
import { evaluateSiegeRequirements } from './rules/siege';

export function validateStateInvariants(state: GameState, catalog: ReferenceCatalog): string[] {
  const errors: string[] = [];

  if (state.schemaVersion !== STATE_SCHEMA_VERSION) {
    errors.push(`Unexpected schemaVersion ${state.schemaVersion} (expected ${STATE_SCHEMA_VERSION}).`);
  }
  if (state.round < 1 || state.round > MAX_ROUNDS) {
    errors.push(`Round ${state.round} out of range 1..${MAX_ROUNDS}.`);
  }
  if (!TURN_STAGES.includes(state.stage)) {
    errors.push(`Invalid stage: ${String(state.stage)}.`);
  }
  if (state.playerIds.length < 2 || state.playerIds.length > 6) {
    errors.push(`Player count ${state.playerIds.length} outside 2..6.`);
  }

  // Round order integrity
  const activePlayerIds = state.playerIds.filter((pid) => !state.players[pid]?.eliminated);
  if (state.phase !== 'gameover') {
    const orderSet = new Set(state.roundOrder);
    if (orderSet.size !== state.roundOrder.length) {
      errors.push('roundOrder contains duplicate player IDs.');
    }
    for (const pid of activePlayerIds) {
      if (!orderSet.has(pid)) {
        errors.push(`Active player "${pid}" missing from roundOrder.`);
      }
    }
    if (state.turnOrderIndex < 0 || state.turnOrderIndex >= state.roundOrder.length) {
      errors.push(`turnOrderIndex ${state.turnOrderIndex} out of bounds for roundOrder.`);
    }
  }

  // Counter conservation & location validity
  const expectedNationalCounters = catalog.unitDefinitions.reduce((sum, def) => sum + def.count, 0);
  const expectedTotalCounters =
    expectedNationalCounters + MERCENARY_ARMY_COUNT + MERCENARY_FLEET_COUNT;
  const counterEntries = Object.values(state.counters);
  if (counterEntries.length !== expectedTotalCounters) {
    errors.push(
      `Counter conservation violated: found ${counterEntries.length}, expected ${expectedTotalCounters}.`,
    );
  }

  const deactivatingSet = new Set(state.turnState.deactivatedFactionIds);
  const placedNithmereHexes: Array<{ col: number; row: number }> = [];
  const countersByHex = new Map<string, Counter[]>();

  for (const counter of counterEntries) {
    if (
      !Number.isInteger(counter.movementRemaining) ||
      counter.movementRemaining < 0 ||
      counter.movementRemaining > counter.movementAllowance
    ) {
      errors.push(
        `Counter ${counter.id} movementRemaining ${counter.movementRemaining} out of bounds 0..${counter.movementAllowance}.`,
      );
    }

    if (counter.location.kind === 'hex') {
      const hKey = hexKey(counter.location.col, counter.location.row);
      const bucket = countersByHex.get(hKey);
      if (bucket) bucket.push(counter);
      else countersByHex.set(hKey, [counter]);

      if (!isValidHex(catalog.map, counter.location.col, counter.location.row)) {
        errors.push(
          `Counter ${counter.id} is on invalid hex (${counter.location.col},${counter.location.row}).`,
        );
      }
      if (counter.factionId !== 'mercenary') {
        const faction = state.factions[counter.factionId];
        if (faction && faction.status === 'neutral' && !deactivatingSet.has(counter.factionId)) {
          errors.push(`Neutral faction counter ${counter.id} must not be on the map.`);
        }
      }
      if (counter.definitionId === 'nithmere_unit' && state.phase === 'setup') {
        if (!isZornMountainOrPass(catalog, counter.location)) {
          errors.push(
            `Nithmere unit ${counter.id} on non-Zorn-mountain/pass hex (${counter.location.col},${counter.location.row}).`,
          );
        }
        placedNithmereHexes.push({ col: counter.location.col, row: counter.location.row });
      }
    } else if (counter.location.kind === 'aboardFleet') {
      const fleet = state.counters[counter.location.fleetId];
      if (!fleet || fleet.type !== 'fleet') {
        errors.push(`Counter ${counter.id} aboard invalid fleet ${counter.location.fleetId}.`);
      } else if (fleet.location.kind !== 'hex') {
        errors.push(
          `Counter ${counter.id} aboard non-deployed fleet ${counter.location.fleetId} (${fleet.location.kind}).`,
        );
      } else if (fleet.ownerPlayerId !== counter.ownerPlayerId) {
        errors.push(
          `Counter ${counter.id} (owner ${String(counter.ownerPlayerId)}) aboard fleet ${counter.location.fleetId} owned by ${String(fleet.ownerPlayerId)}.`,
        );
      }
    } else if (counter.location.kind === 'castaway') {
      if (counter.type !== 'monarch') {
        errors.push(`Non-monarch counter ${counter.id} cannot be castaway.`);
      }
      if (counter.location.col !== 2 || counter.location.row !== 24) {
        errors.push(
          `Castaway monarch ${counter.id} at (${counter.location.col},${counter.location.row}) must be on Isle of Fright (2,24).`,
        );
      }
    }
  }

  // Rule 24.2.2 allied stacking legality & enemy combat co-location check
  for (const [hKey, hexCounters] of countersByHex.entries()) {
    const combatOwners = new Set<PlayerId>();
    const playerKingdoms = new Map<PlayerId, Set<FactionId>>();
    for (const c of hexCounters) {
      if (c.ownerPlayerId !== null && (c.type === 'army' || c.type === 'fleet')) {
        combatOwners.add(c.ownerPlayerId);
      }
      if (
        c.ownerPlayerId !== null &&
        !c.isMercenary &&
        c.factionId !== 'mercenary' &&
        c.type !== 'ambassador'
      ) {
        let kSet = playerKingdoms.get(c.ownerPlayerId);
        if (!kSet) {
          kSet = new Set<FactionId>();
          playerKingdoms.set(c.ownerPlayerId, kSet);
        }
        kSet.add(c.factionId);
      }
    }
    if (combatOwners.size > 1) {
      errors.push(`Hex (${hKey}) contains combat units from multiple players.`);
    }
    for (const [pid, kSet] of playerKingdoms.entries()) {
      if (kSet.size > 1) {
        errors.push(
          `Hex (${hKey}) violates Rule 24.2.2 allied stacking for player "${pid}" (${Array.from(kSet).join(', ')}).`,
        );
      }
    }
  }

  // Active siege validity
  for (const [castleId, siege] of Object.entries(state.activeSieges)) {
    if (castleId !== siege.castleId) {
      errors.push(`Active siege key "${castleId}" does not match siege.castleId "${siege.castleId}".`);
      continue;
    }
    const castle = state.castles[castleId];
    if (!castle) {
      errors.push(`Active siege references unknown castle "${castleId}".`);
      continue;
    }
    if (castle.plundered) {
      errors.push(`Plundered castle "${castleId}" cannot remain under siege.`);
    }
    if (castle.controlledByPlayerId === siege.besiegerPlayerId) {
      errors.push(`Player "${siege.besiegerPlayerId}" cannot besiege their own castle "${castleId}".`);
    }
    const besieger = state.players[siege.besiegerPlayerId];
    if (!besieger || besieger.eliminated) {
      errors.push(`Active siege on "${castleId}" has missing or eliminated besieger "${siege.besiegerPlayerId}".`);
    }
    if (siege.declaredRound < 1 || siege.declaredRound > state.round) {
      errors.push(`Active siege on "${castleId}" has invalid declaredRound ${siege.declaredRound}.`);
    }
    const check = evaluateSiegeRequirements(state, catalog, siege.besiegerPlayerId, castleId, {
      ignoreBadOmens: true,
    });
    if (!check.ok) {
      errors.push(`Active siege on "${castleId}" fails requirements: ${check.reason}`);
    }
  }

  // Causal VP accounting
  const loggedVpByPlayer = new Map<PlayerId, number>();
  const seenPlunderedCastles = new Set<string>();
  for (const entry of state.log) {
    if (!entry.vpAwards) continue;
    for (const award of entry.vpAwards) {
      if (!state.players[award.playerId]) {
        errors.push(`VP award in log #${entry.id} references unknown player "${award.playerId}".`);
        continue;
      }
      if (award.cause === 'reentry_reset') {
        if (!Number.isInteger(award.amount) || award.amount > 0) {
          errors.push(`Re-entry VP reset in log #${entry.id} must be <= 0 (got ${award.amount}).`);
          continue;
        }
        loggedVpByPlayer.set(award.playerId, (loggedVpByPlayer.get(award.playerId) ?? 0) + award.amount);
        continue;
      }
      if (!Number.isInteger(award.amount) || award.amount <= 0) {
        errors.push(`VP award in log #${entry.id} has non-positive amount ${award.amount}.`);
        continue;
      }
      if (award.cause === 'castle_plunder') {
        const castle = state.castles[award.targetId];
        if (!castle || !castle.plundered) {
          errors.push(`VP award for castle plunder "${award.targetId}" does not match a plundered castle.`);
        } else {
          const expected = castle.intrinsicDefense * (castle.isRoyal ? 10 : 5);
          if (award.amount !== expected) {
            errors.push(
              `VP award for castle "${award.targetId}" was ${award.amount}, expected ${expected}.`,
            );
          }
        }
        if (seenPlunderedCastles.has(award.targetId)) {
          errors.push(`Duplicate castle plunder VP award for "${award.targetId}".`);
        }
        seenPlunderedCastles.add(award.targetId);
      } else {
        const monarch = state.counters[award.targetId];
        if (!monarch || monarch.type !== 'monarch') {
          errors.push(`Monarch VP award targets invalid counter "${award.targetId}".`);
        }
        if (award.amount !== 70 && award.amount !== 40 && award.amount !== 30) {
          errors.push(`Monarch VP award has unexpected amount ${award.amount}.`);
        }
      }
      loggedVpByPlayer.set(award.playerId, (loggedVpByPlayer.get(award.playerId) ?? 0) + award.amount);
    }
  }

  for (const pid of state.playerIds) {
    const player = state.players[pid];
    if (!player) {
      errors.push(`Missing player state for "${pid}".`);
      continue;
    }
    if (!Number.isInteger(player.victoryPoints) || player.victoryPoints < 0 || player.victoryPoints % 5 !== 0) {
      errors.push(`Player "${pid}" has invalid victoryPoints ${player.victoryPoints}.`);
    }
    const expectedVp = loggedVpByPlayer.get(pid) ?? 0;
    if (player.victoryPoints !== expectedVp) {
      errors.push(
        `Causal VP mismatch for "${pid}": state has ${player.victoryPoints} VP, log accounts for ${expectedVp} VP.`,
      );
    }
  }

  if (state.phase === 'setup') {
    for (let i = 0; i < placedNithmereHexes.length; i += 1) {
      for (let j = i + 1; j < placedNithmereHexes.length; j += 1) {
        const a = placedNithmereHexes[i]!;
        const b = placedNithmereHexes[j]!;
        if ((a.col === b.col && a.row === b.row) || isAdjacent(a, b)) {
          errors.push(
            `Nithmere units at (${a.col},${a.row}) and (${b.col},${b.row}) violate setup non-adjacency.`,
          );
        }
      }
    }
  }

  // Diplomacy deck conservation (all 32 Basic Game cards accounted for with zero duplicates)
  const seenDiplomacy = new Set<string>();
  const allDiplomacySources: readonly string[][] = [
    [...state.diplomacyDeck],
    [...state.diplomacyDiscard],
    ...state.playerIds.map((pid) => [...state.players[pid]!.hand]),
  ];
  let totalDiplomacy = 0;
  for (const list of allDiplomacySources) {
    for (const cardId of list) {
      totalDiplomacy += 1;
      if (!catalog.diplomacyById.has(cardId)) {
        errors.push(`Unknown diplomacy card "${cardId}".`);
      }
      if (seenDiplomacy.has(cardId)) {
        errors.push(`Duplicate diplomacy card "${cardId}" across zones.`);
      }
      seenDiplomacy.add(cardId);
    }
  }
  if (totalDiplomacy !== catalog.diplomacyCards.length) {
    errors.push(
      `Diplomacy card conservation violated: found ${totalDiplomacy}, expected ${catalog.diplomacyCards.length}.`,
    );
  }

  // Personality card conservation (all assigned + unused are valid IDs and player kingdoms have none)
  for (const fid of catalog.factionOrder) {
    const f = state.factions[fid as FactionId];
    if (!f) {
      errors.push(`Missing faction state for "${fid}".`);
      continue;
    }
    if (f.status === 'player' && f.personalityCardId !== null) {
      errors.push(`Player kingdom "${fid}" must not have a personality card.`);
    }
    if (f.personalityCardId !== null && !catalog.personalityById.has(f.personalityCardId)) {
      errors.push(`Unknown personality card ${f.personalityCardId} on "${fid}".`);
    }
  }

  for (const pending of state.pendingDecisions) {
    if (!state.players[pending.playerId]) {
      errors.push(`Pending decision "${pending.id}" references unknown player "${pending.playerId}".`);
    }
  }

  return errors;
}

export function assertStateInvariants(state: GameState, catalog: ReferenceCatalog): void {
  const errors = validateStateInvariants(state, catalog);
  if (errors.length > 0) {
    throw new Error(`GameState invariant violation(s):\n- ${errors.join('\n- ')}`);
  }
}

/**
 * Per-action transition invariant validator (checks state transitions, path boundaries,
 * major-river rules, and cross-boundary combat/retreat/advance legality).
 */
export function validateActionTransition(
  prevState: GameState,
  action: GameAction,
  nextState: GameState,
  catalog: ReferenceCatalog,
): string[] {
  const errors: string[] = [];

  if (nextState.revision <= prevState.revision) {
    errors.push(`Action "${action.type}" did not advance revision (${prevState.revision} -> ${nextState.revision}).`);
  }

  if (action.type === 'moveCounters') {
    const uniqueIds = Array.from(new Set(action.counterIds));
    const prevCounters = uniqueIds
      .map((id) => prevState.counters[id])
      .filter((c): c is Counter => Boolean(c));

    if (prevCounters.length === uniqueIds.length && prevCounters.length > 0) {
      const reachable = findReachableHexes(prevState, catalog, action.playerId, prevCounters);
      const dest = reachable.get(hexKey(action.to.col, action.to.row));
      if (!dest) {
        errors.push(
          `moveCounters transition to (${action.to.col},${action.to.row}) was not in findReachableHexes.`,
        );
      } else {
        const firstLoc = prevCounters[0]!.location;
        if (firstLoc.kind === 'hex') {
          let cur: HexCoord = { col: firstLoc.col, row: firstLoc.row };
          const freshMove = prevCounters.every((c) => !c.hasMoved);
          for (let i = 0; i < dest.path.length; i += 1) {
            const step = dest.path[i]!;
            const fromHex = getHex(catalog.map, cur.col, cur.row);
            const toHex = getHex(catalog.map, step.col, step.row);
            if (!fromHex || !toHex) {
              errors.push(`moveCounters path contains invalid hex (${step.col},${step.row}).`);
              break;
            }
            for (const c of prevCounters) {
              if (c.type === 'fleet') {
                if (isLandBoundaryBlockedForFleet(catalog.map, fromHex, toHex)) {
                  errors.push(
                    `Fleet ${c.id} crossed all-land hexside (${cur.col},${cur.row})->(${step.col},${step.row}).`,
                  );
                }
              } else {
                if (isWaterBoundaryBlockedForLand(catalog.map, fromHex, toHex)) {
                  errors.push(
                    `Land unit ${c.id} crossed blocked water hexside (${cur.col},${cur.row})->(${step.col},${step.row}).`,
                  );
                }
                if (isMajorRiverCrossing(catalog.map, fromHex, toHex) && !(i === 0 && freshMove)) {
                  errors.push(
                    `Land unit ${c.id} crossed major river mid-move at (${cur.col},${cur.row})->(${step.col},${step.row}).`,
                  );
                }
              }
            }
            cur = step;
          }
        }

        for (const c of prevCounters) {
          const nextC = nextState.counters[c.id];
          if (!nextC) {
            errors.push(`Moved counter ${c.id} missing after moveCounters.`);
            continue;
          }
          if (
            c.type === 'monarch' &&
            (nextC.location.kind === 'eliminated' ||
              nextC.location.kind === 'prison' ||
              // Its capture put the owner out of the game, which clears their pieces from the map.
              (nextC.location.kind === 'reserve' && nextState.players[action.playerId]?.eliminated))
          ) {
            // Lone monarch killed or captured during passage fate roll (Rule 26.5)
            continue;
          }
          if (nextC.location.kind !== 'hex') {
            errors.push(`Moved counter ${c.id} missing hex location after moveCounters.`);
            continue;
          }
          if (nextC.location.col !== action.to.col || nextC.location.row !== action.to.row) {
            errors.push(`Moved counter ${c.id} did not land at (${action.to.col},${action.to.row}).`);
          }
          if (nextC.movementRemaining > c.movementRemaining) {
            errors.push(
              `Moved counter ${c.id} gained MP (${c.movementRemaining} -> ${nextC.movementRemaining}).`,
            );
          }
          if (dest.mustStop && nextC.movementRemaining !== 0) {
            errors.push(`Moved counter ${c.id} did not zero MP on mustStop hex.`);
          }
        }
      }
    }
  } else if (action.type === 'declareAttack') {
    for (const coord of [action.targetHex, ...(action.additionalTargetHexes ?? [])]) {
      const targetHex = getHex(catalog.map, coord.col, coord.row);
      if (!targetHex) {
        errors.push(`declareAttack targeted invalid hex (${coord.col},${coord.row}).`);
        continue;
      }
      for (const cid of action.attackerCounterIds) {
        const c = prevState.counters[cid];
        if (!c || c.location.kind !== 'hex') continue;
        const fromHex = getHex(catalog.map, c.location.col, c.location.row);
        if (
          !fromHex ||
          !isAdjacent(c.location, coord) ||
          !canUnitCrossHexsideForCombat(catalog.map, prevState, c.type, fromHex, targetHex, action.playerId)
        ) {
          errors.push(`Attacker ${cid} declared illegal cross-boundary or non-adjacent attack.`);
        }
      }
    }
  } else if (action.type === 'resolveRetreatChoice' && action.attemptRetreat && action.destination) {
    const prevPending = prevState.pendingDecisions[0];
    if (prevPending?.kind === 'combat_retreat_choice') {
      const fromHex = getHex(catalog.map, prevPending.targetHex.col, prevPending.targetHex.row);
      const toHex = getHex(catalog.map, action.destination.col, action.destination.row);
      if (fromHex && toHex) {
        for (const cid of prevPending.defenderCounterIds) {
          const prevC = prevState.counters[cid];
          const nextC = nextState.counters[cid];
          if (!prevC || !nextC || nextC.location.kind !== 'hex') continue;
          if (
            nextC.location.col === action.destination.col &&
            nextC.location.row === action.destination.row &&
            (nextC.location.col !== prevPending.targetHex.col ||
              nextC.location.row !== prevPending.targetHex.row)
          ) {
            if (
              !canUnitRetreatAcrossHexside(
                catalog.map,
                prevState,
                prevC.type,
                fromHex,
                toHex,
                action.playerId,
              )
            ) {
              errors.push(`Counter ${cid} retreated across illegal boundary.`);
            }
          }
        }
      }
      const dispInfo =
        prevPending.displacementByDestKey?.[hexKey(action.destination.col, action.destination.row)];
      if (dispInfo) {
        for (const did of dispInfo.displacedCounterIds) {
          const prevD = prevState.counters[did];
          const nextD = nextState.counters[did];
          if (!prevD || !nextD || prevD.location.kind !== 'hex' || nextD.location.kind !== 'hex') continue;
          if (nextD.location.col !== prevD.location.col || nextD.location.row !== prevD.location.row) {
            if (
              nextD.location.col === prevPending.targetHex.col &&
              nextD.location.row === prevPending.targetHex.row
            ) {
              errors.push(
                `Displaced counter ${did} traded places with retreating stack (Rule 25.2.8).`,
              );
            }
            const dFromHex = getHex(catalog.map, prevD.location.col, prevD.location.row);
            const dToHex = getHex(catalog.map, nextD.location.col, nextD.location.row);
            if (
              !dFromHex ||
              !dToHex ||
              !canUnitRetreatAcrossHexside(
                catalog.map,
                prevState,
                prevD.type,
                dFromHex,
                dToHex,
                action.playerId,
              )
            ) {
              errors.push(`Displaced counter ${did} moved across illegal boundary.`);
            }
          }
        }
      }
    }
  } else if (action.type === 'resolveAdvanceChoice') {
    const prevPending = prevState.pendingDecisions[0];
    if (prevPending?.kind === 'combat_advance_choice') {
      const targetHex = getHex(catalog.map, prevPending.targetHex.col, prevPending.targetHex.row);
      const reliefCastle =
        action.enterReliefCastle && prevPending.reliefCastleId
          ? prevState.castles[prevPending.reliefCastleId]
          : undefined;
      const reliefHex = reliefCastle
        ? getHex(catalog.map, reliefCastle.col, reliefCastle.row)
        : undefined;
      if (targetHex) {
        for (const cid of action.counterIds) {
          const prevC = prevState.counters[cid];
          const nextC = nextState.counters[cid];
          if (!prevC || prevC.location.kind !== 'hex' || !nextC || nextC.location.kind !== 'hex') continue;
          const fromHex = getHex(catalog.map, prevC.location.col, prevC.location.row);
          if (!fromHex) {
            errors.push(`Counter ${cid} advanced from invalid hex.`);
            continue;
          }
          if (reliefHex && reliefCastle) {
            const isDirect =
              prevPending.targetHex.col === reliefCastle.col &&
              prevPending.targetHex.row === reliefCastle.row;
            const validRelief = isDirect
              ? canUnitRetreatAcrossHexside(
                  catalog.map,
                  prevState,
                  prevC.type,
                  fromHex,
                  reliefHex,
                  action.playerId,
                )
              : canUnitRetreatAcrossHexside(
                  catalog.map,
                  prevState,
                  prevC.type,
                  fromHex,
                  targetHex,
                  action.playerId,
                ) &&
                canUnitRetreatAcrossHexside(
                  catalog.map,
                  prevState,
                  prevC.type,
                  targetHex,
                  reliefHex,
                  action.playerId,
                );
            if (!validRelief) {
              errors.push(`Counter ${cid} relief-advanced across illegal boundary.`);
            }
          } else if (
            !canUnitRetreatAcrossHexside(
              catalog.map,
              prevState,
              prevC.type,
              fromHex,
              targetHex,
              action.playerId,
            )
          ) {
            errors.push(`Counter ${cid} advanced across illegal boundary.`);
          }
        }
      }
    }
  }

  return errors;
}
