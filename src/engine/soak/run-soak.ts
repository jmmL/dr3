import type { FactionId, GameAction, GameState, ReferenceCatalog } from '@/engine/types';
import { createInitialGameState } from '@/engine/rules/setup';
import { applyAction } from '@/engine/reduce';
import { getActivePlayerId } from '@/engine/rules/turns';
import { validateActionTransition, validateStateInvariants } from '@/engine/invariants';
import { getPlayerView } from '@/engine/view';
import { deserializeSave, serializeSave } from '@/persistence/save-load';
import { pickCpuActionFromState } from '@/ai/cpu-driver';
import { getHex, getNeighborCoords } from '@/engine/map/hex-grid';
import { findReachableHexes } from '@/engine/map/pathfinding';
import {
  isLandPassableHex,
  isMajorRiverCrossing,
  isWaterBoundaryBlockedForLand,
} from '@/engine/map/terrain';
import { hexKey } from '@/engine/types';

export interface SoakGameTelemetry {
  readonly seed: string;
  readonly playerCount: number;
  readonly homeFactions: readonly FactionId[];
  readonly completed: boolean;
  readonly stalled: boolean;
  readonly illegalActions: number;
  readonly invariantViolations: number;
  readonly transitionViolations: number;
  readonly negativeFuzzChecks: number;
  readonly negativeFuzzFailures: number;
  readonly saveLoadChecks: number;
  readonly saveLoadFailures: number;
  readonly viewIsolationChecks: number;
  readonly viewIsolationFailures: number;
  readonly firstError?: string;
  readonly finalRound: number;
  readonly totalActions: number;
  readonly moves: number;
  readonly fleetMoves: number;
  readonly majorRiverCrossings: number;
  readonly activations: number;
  readonly deactivations: number;
  readonly battles: number;
  readonly retreats: number;
  readonly siegesDeclared: number;
  readonly siegesResolved: number;
  readonly plunders: number;
  readonly monarchDeaths: number;
  readonly monarchCaptures: number;
  readonly playerVps: readonly number[];
}

export interface SoakSuiteConfig {
  readonly games2p?: number;
  readonly games6p?: number;
  readonly gamesByPlayerCount?: Partial<Record<2 | 3 | 4 | 5 | 6, number>>;
  readonly seedPrefix?: string;
  readonly enableNegativeFuzz?: boolean;
  readonly enableSaveLoadChecks?: boolean;
  readonly enableViewIsolationChecks?: boolean;
}

export interface SoakSuiteReport {
  readonly games2p: number;
  readonly games3p: number;
  readonly games4p: number;
  readonly games5p: number;
  readonly games6p: number;
  readonly totalGames: number;
  readonly completedGames: number;
  readonly totalActions: number;
  readonly moves: number;
  readonly fleetMoves: number;
  readonly majorRiverCrossings: number;
  readonly illegalActions: number;
  readonly stalls: number;
  readonly invariantViolations: number;
  readonly transitionViolations: number;
  readonly negativeFuzzChecks: number;
  readonly negativeFuzzFailures: number;
  readonly saveLoadChecks: number;
  readonly saveLoadFailures: number;
  readonly viewIsolationChecks: number;
  readonly viewIsolationFailures: number;
  readonly factionsPlayed: readonly FactionId[];
  readonly activations: number;
  readonly deactivations: number;
  readonly battles: number;
  readonly retreats: number;
  readonly siegesDeclared: number;
  readonly siegesResolved: number;
  readonly plunders: number;
  readonly monarchDeaths: number;
  readonly monarchCaptures: number;
  readonly vpDistribution: {
    readonly min: number;
    readonly max: number;
    readonly mean: number;
    readonly median: number;
    readonly totalVpAwarded: number;
    readonly nonZeroGames: number;
  };
  readonly failures: ReadonlyArray<{
    readonly seed: string;
    readonly playerCount: number;
    readonly error: string;
  }>;
}

function runNegativeFuzzProbes(
  state: GameState,
  actor: string,
  catalog: ReferenceCatalog,
): { checks: number; error?: string } {
  let checks = 0;
  const otherPlayer = state.playerIds.find((pid) => pid !== actor);
  const probes: GameAction[] = [];

  if (otherPlayer) {
    if (state.pendingDecisions.length > 0) {
      const pd = state.pendingDecisions[0]!;
      const wrongPid = state.playerIds.find((pid) => pid !== pd.playerId);
      if (wrongPid) {
        if (pd.kind === 'combat_retreat_choice') {
          probes.push({ type: 'resolveRetreatChoice', playerId: wrongPid, attemptRetreat: false });
        } else if (pd.kind === 'combat_casualty_choice') {
          probes.push({
            type: 'resolveCasualtyChoice',
            playerId: wrongPid,
            counterIds: pd.eligibleCounterIds.slice(0, pd.requiredLosses),
          });
        } else if (pd.kind === 'combat_advance_choice') {
          probes.push({ type: 'resolveAdvanceChoice', playerId: wrongPid, counterIds: [] });
        } else if (pd.kind === 'event_loss_choice') {
          probes.push({
            type: 'resolveEventLoss',
            playerId: wrongPid,
            counterId: pd.eligibleCounterIds[0]!,
          });
        }
      }
    } else {
      probes.push({ type: 'advanceStage', playerId: otherPlayer });
      probes.push({ type: 'endPlayerTurn', playerId: otherPlayer });
    }
  }

  if (state.stage === 'movement' && state.pendingDecisions.length === 0) {
    // Try moving an enemy counter
    const enemyCounter = Object.values(state.counters).find(
      (c) => c.ownerPlayerId !== null && c.ownerPlayerId !== actor && c.location.kind === 'hex',
    );
    if (enemyCounter && enemyCounter.location.kind === 'hex') {
      const nb = getNeighborCoords(catalog.map, enemyCounter.location.col, enemyCounter.location.row)[0];
      if (nb) {
        probes.push({
          type: 'moveCounters',
          playerId: actor,
          counterIds: [enemyCounter.id],
          to: nb,
        });
      }
    }

    // Try crossing into open water or across an unreachable blocked water boundary
    for (const c of Object.values(state.counters)) {
      if (c.ownerPlayerId !== actor || c.type !== 'army' || c.location.kind !== 'hex') continue;
      const fromHex = getHex(catalog.map, c.location.col, c.location.row);
      if (!fromHex) continue;
      const neighbors = getNeighborCoords(catalog.map, c.location.col, c.location.row);
      const pureWaterNb = neighbors.find((nb) => {
        const nbHex = getHex(catalog.map, nb.col, nb.row);
        return nbHex !== undefined && !isLandPassableHex(nbHex);
      });
      if (pureWaterNb) {
        probes.push({
          type: 'moveCounters',
          playerId: actor,
          counterIds: [c.id],
          to: pureWaterNb,
        });
        break;
      }
      const blockedLandNb = neighbors.find((nb) => {
        const nbHex = getHex(catalog.map, nb.col, nb.row);
        return nbHex !== undefined && isWaterBoundaryBlockedForLand(catalog.map, fromHex, nbHex);
      });
      if (blockedLandNb) {
        const reachable = findReachableHexes(state, catalog, actor, [c]);
        if (!reachable.has(hexKey(blockedLandNb.col, blockedLandNb.row))) {
          probes.push({
            type: 'moveCounters',
            playerId: actor,
            counterIds: [c.id],
            to: blockedLandNb,
          });
          break;
        }
      }
    }
  }

  if (state.stage === 'combat' && !state.turnState.declarationsClosed && state.pendingDecisions.length === 0) {
    // Try non-adjacent or cross-water attack
    const ownArmy = Object.values(state.counters).find(
      (c) => c.ownerPlayerId === actor && c.type === 'army' && c.location.kind === 'hex',
    );
    const enemyTarget = Object.values(state.counters).find(
      (c) =>
        c.ownerPlayerId !== null &&
        c.ownerPlayerId !== actor &&
        c.type === 'army' &&
        c.location.kind === 'hex' &&
        !c.location.insideCastle &&
        (!ownArmy ||
          ownArmy.location.kind !== 'hex' ||
          Math.abs(ownArmy.location.col - c.location.col) + Math.abs(ownArmy.location.row - c.location.row) > 3),
    );
    if (ownArmy && enemyTarget && enemyTarget.location.kind === 'hex') {
      probes.push({
        type: 'declareAttack',
        playerId: actor,
        attackerCounterIds: [ownArmy.id],
        targetHex: { col: enemyTarget.location.col, row: enemyTarget.location.row },
      });
    }
  }

  const prevRev = state.revision;
  const prevRngCalls = state.rng.calls;
  const prevLogLen = state.log.length;

  for (const probe of probes) {
    checks += 1;
    const res = applyAction(state, probe, catalog);
    if (res.ok) {
      return {
        checks,
        error: `Negative fuzz probe "${probe.type}" unexpectedly succeeded at round ${state.round} stage ${state.stage}.`,
      };
    }
    if (
      state.revision !== prevRev ||
      state.rng.calls !== prevRngCalls ||
      state.log.length !== prevLogLen
    ) {
      return {
        checks,
        error: `Failed probe "${probe.type}" mutated input state (revision/rng/log changed).`,
      };
    }
  }

  return { checks };
}

export interface RunSoakGameOptions {
  readonly homeFactions?: readonly FactionId[];
  readonly enableNegativeFuzz?: boolean;
  readonly enableSaveLoadChecks?: boolean;
  readonly enableViewIsolationChecks?: boolean;
}

export function runSoakGame(
  seed: string,
  playerCount: number,
  catalog: ReferenceCatalog,
  options?: RunSoakGameOptions,
): SoakGameTelemetry {
  const players = Array.from({ length: playerCount }, (_, i) => ({
    id: `p${i}`,
    name: `CPU ${i + 1}`,
    isCpu: true,
    ...(options?.homeFactions?.[i] !== undefined
      ? { homeFactionId: options.homeFactions[i] }
      : {}),
  }));

  const init = createInitialGameState({ seed, players }, catalog);
  if (!init.ok) {
    return {
      seed,
      playerCount,
      homeFactions: [],
      completed: false,
      stalled: false,
      illegalActions: 1,
      invariantViolations: 0,
      transitionViolations: 0,
      negativeFuzzChecks: 0,
      negativeFuzzFailures: 0,
      saveLoadChecks: 0,
      saveLoadFailures: 0,
      viewIsolationChecks: 0,
      viewIsolationFailures: 0,
      firstError: `Setup failed: ${init.reason}`,
      finalRound: 0,
      totalActions: 0,
      moves: 0,
      fleetMoves: 0,
      majorRiverCrossings: 0,
      activations: 0,
      deactivations: 0,
      battles: 0,
      retreats: 0,
      siegesDeclared: 0,
      siegesResolved: 0,
      plunders: 0,
      monarchDeaths: 0,
      monarchCaptures: 0,
      playerVps: [],
    };
  }

  let state = init.value;
  const homeFactions = state.playerIds.map((pid) => state.players[pid]!.homeFactionId);
  const maxSteps = playerCount <= 2 ? 3500 : 9000;
  let totalActions = 0;
  let moves = 0;
  let fleetMoves = 0;
  let majorRiverCrossings = 0;
  let illegalActions = 0;
  let invariantViolations = 0;
  let transitionViolations = 0;
  let negativeFuzzChecks = 0;
  let negativeFuzzFailures = 0;
  let saveLoadChecks = 0;
  let saveLoadFailures = 0;
  let viewIsolationChecks = 0;
  let viewIsolationFailures = 0;
  let stalled = false;
  let firstError: string | undefined;

  let activations = 0;
  let deactivations = 0;
  let battles = 0;
  let retreats = 0;
  let siegesDeclared = 0;
  let siegesResolved = 0;
  let plunders = 0;
  let monarchDeaths = 0;
  let monarchCaptures = 0;

  const doNegativeFuzz = options?.enableNegativeFuzz ?? true;
  const doSaveLoad = options?.enableSaveLoadChecks ?? true;
  const doViewCheck = options?.enableViewIsolationChecks ?? true;

  while (state.phase !== 'gameover') {
    if (totalActions >= maxSteps) {
      stalled = true;
      firstError = `Stalled after ${maxSteps} steps at round ${state.round} stage ${state.stage}.`;
      break;
    }
    const actor = getActivePlayerId(state);
    if (!actor) {
      stalled = true;
      firstError = `No active player at round ${state.round} stage ${state.stage}.`;
      break;
    }

    if (doNegativeFuzz && totalActions % 40 === 0) {
      const fuzz = runNegativeFuzzProbes(state, actor, catalog);
      negativeFuzzChecks += fuzz.checks;
      if (fuzz.error) {
        negativeFuzzFailures += 1;
        firstError = fuzz.error;
        break;
      }
    }

    if (doViewCheck && totalActions % 50 === 0) {
      viewIsolationChecks += 1;
      const view = getPlayerView(state, actor);
      const leakedHand = state.playerIds.some(
        (pid) => pid !== actor && view.players[pid]?.hand !== null,
      );
      const leakedPersonality = Object.values(view.factions).some(
        (f) => !f.personalityRevealed && f.personalityCardId !== null,
      );
      if (leakedHand || leakedPersonality) {
        viewIsolationFailures += 1;
        firstError = `PlayerView leaked hidden information for actor "${actor}" at round ${state.round}.`;
        break;
      }
    }

    if (doSaveLoad && totalActions % 75 === 0) {
      saveLoadChecks += 1;
      const json = serializeSave(state, new Date(0));
      const restored = deserializeSave(json, catalog);
      if (!restored.ok) {
        saveLoadFailures += 1;
        firstError = `Save/load round-trip failed at round ${state.round}: ${restored.reason}`;
        break;
      }
      if (
        restored.value.revision !== state.revision ||
        restored.value.round !== state.round ||
        restored.value.stage !== state.stage ||
        restored.value.rng.calls !== state.rng.calls
      ) {
        saveLoadFailures += 1;
        firstError = `Save/load round-trip drifted state at round ${state.round} stage ${state.stage}.`;
        break;
      }
    }

    const action = pickCpuActionFromState(state, actor, catalog);
    if (!action) {
      stalled = true;
      firstError = `CPU returned null action for "${actor}" at round ${state.round} stage ${state.stage}.`;
      break;
    }

    const prevState = state;
    const prevLogLen = state.log.length;
    const next = applyAction(state, action, catalog);
    totalActions += 1;

    if (!next.ok) {
      illegalActions += 1;
      firstError = `Illegal action ${action.type} at round ${state.round}: ${next.reason}`;
      break;
    }

    state = next.value;
    const invErrors = validateStateInvariants(state, catalog);
    if (invErrors.length > 0) {
      invariantViolations += 1;
      firstError = `Invariant violation after ${action.type}: ${invErrors[0]}`;
      break;
    }

    const transErrors = validateActionTransition(prevState, action, state, catalog);
    if (transErrors.length > 0) {
      transitionViolations += 1;
      firstError = `Transition violation after ${action.type}: ${transErrors[0]}`;
      break;
    }

    if (action.type === 'moveCounters') {
      moves += 1;
      const firstCounter = prevState.counters[action.counterIds[0]!];
      if (firstCounter?.type === 'fleet') {
        fleetMoves += 1;
      } else if (firstCounter?.location.kind === 'hex') {
        const fromHex = getHex(catalog.map, firstCounter.location.col, firstCounter.location.row);
        const toHex = getHex(catalog.map, action.to.col, action.to.row);
        if (fromHex && toHex && isMajorRiverCrossing(catalog.map, fromHex, toHex)) {
          majorRiverCrossings += 1;
        }
      }
    }
    if (action.type === 'declareSiege') siegesDeclared += 1;
    if (action.type === 'resolveSiege') siegesResolved += 1;

    for (let i = prevLogLen; i < state.log.length; i += 1) {
      const entry = state.log[i]!;
      if (entry.stage === 'diplomacy') {
        if (entry.message.includes(' activated ')) activations += 1;
        if (entry.message.includes(' deactivated ') || entry.message.includes(' assassinated ')) {
          deactivations += 1;
        }
      } else if (entry.stage === 'combat') {
        if (entry.message.startsWith('Battle at ')) battles += 1;
        if (entry.message.includes('retreated before combat')) retreats += 1;
      }
      if (entry.vpAwards) {
        for (const award of entry.vpAwards) {
          if (award.cause === 'castle_plunder') plunders += 1;
          else if (award.cause === 'monarch_kill') monarchDeaths += 1;
          else if (award.cause === 'monarch_capture') monarchCaptures += 1;
        }
      }
    }
  }

  return {
    seed,
    playerCount,
    homeFactions,
    completed:
      state.phase === 'gameover' &&
      !stalled &&
      illegalActions === 0 &&
      invariantViolations === 0 &&
      transitionViolations === 0 &&
      negativeFuzzFailures === 0 &&
      saveLoadFailures === 0 &&
      viewIsolationFailures === 0,
    stalled,
    illegalActions,
    invariantViolations,
    transitionViolations,
    negativeFuzzChecks,
    negativeFuzzFailures,
    saveLoadChecks,
    saveLoadFailures,
    viewIsolationChecks,
    viewIsolationFailures,
    ...(firstError ? { firstError } : {}),
    finalRound: state.round,
    totalActions,
    moves,
    fleetMoves,
    majorRiverCrossings,
    activations,
    deactivations,
    battles,
    retreats,
    siegesDeclared,
    siegesResolved,
    plunders,
    monarchDeaths,
    monarchCaptures,
    playerVps: state.playerIds.map((pid) => state.players[pid]!.victoryPoints),
  };
}

export function runSoakSuite(
  config: SoakSuiteConfig,
  catalog: ReferenceCatalog,
): SoakSuiteReport {
  const prefix = config.seedPrefix ?? 'dr3-soak';
  const counts: Record<2 | 3 | 4 | 5 | 6, number> = {
    2: config.gamesByPlayerCount?.[2] ?? config.games2p ?? 0,
    3: config.gamesByPlayerCount?.[3] ?? 0,
    4: config.gamesByPlayerCount?.[4] ?? 0,
    5: config.gamesByPlayerCount?.[5] ?? 0,
    6: config.gamesByPlayerCount?.[6] ?? config.games6p ?? 0,
  };

  const results: SoakGameTelemetry[] = [];
  const factionPool = catalog.factionOrder;
  let factionCursor = 0;

  for (const playerCount of [2, 3, 4, 5, 6] as const) {
    const numGames = counts[playerCount];
    for (let i = 0; i < numGames; i += 1) {
      // Rotate explicit starting factions for the first half of each bucket to guarantee
      // full 11-kingdom coverage, and leave remaining seeds random.
      let homeFactions: FactionId[] | undefined;
      if (i < Math.ceil(numGames / 2)) {
        homeFactions = [];
        for (let seat = 0; seat < playerCount; seat += 1) {
          homeFactions.push(factionPool[(factionCursor + seat) % factionPool.length]!);
        }
        factionCursor = (factionCursor + 1) % factionPool.length;
      }

      results.push(
        runSoakGame(`${prefix}-${playerCount}p-${i + 1}`, playerCount, catalog, {
          ...(homeFactions ? { homeFactions } : {}),
          enableNegativeFuzz: config.enableNegativeFuzz ?? true,
          enableSaveLoadChecks: config.enableSaveLoadChecks ?? true,
          enableViewIsolationChecks: config.enableViewIsolationChecks ?? true,
        }),
      );
    }
  }

  const allVps: number[] = [];
  const factionsPlayedSet = new Set<FactionId>();
  let completedGames = 0;
  let totalActions = 0;
  let moves = 0;
  let fleetMoves = 0;
  let majorRiverCrossings = 0;
  let illegalActions = 0;
  let stalls = 0;
  let invariantViolations = 0;
  let transitionViolations = 0;
  let negativeFuzzChecks = 0;
  let negativeFuzzFailures = 0;
  let saveLoadChecks = 0;
  let saveLoadFailures = 0;
  let viewIsolationChecks = 0;
  let viewIsolationFailures = 0;
  let activations = 0;
  let deactivations = 0;
  let battles = 0;
  let retreats = 0;
  let siegesDeclared = 0;
  let siegesResolved = 0;
  let plunders = 0;
  let monarchDeaths = 0;
  let monarchCaptures = 0;
  let nonZeroGames = 0;
  const failures: Array<{ seed: string; playerCount: number; error: string }> = [];

  for (const r of results) {
    for (const fid of r.homeFactions) factionsPlayedSet.add(fid);
    if (r.completed) completedGames += 1;
    totalActions += r.totalActions;
    moves += r.moves;
    fleetMoves += r.fleetMoves;
    majorRiverCrossings += r.majorRiverCrossings;
    illegalActions += r.illegalActions;
    if (r.stalled) stalls += 1;
    invariantViolations += r.invariantViolations;
    transitionViolations += r.transitionViolations;
    negativeFuzzChecks += r.negativeFuzzChecks;
    negativeFuzzFailures += r.negativeFuzzFailures;
    saveLoadChecks += r.saveLoadChecks;
    saveLoadFailures += r.saveLoadFailures;
    viewIsolationChecks += r.viewIsolationChecks;
    viewIsolationFailures += r.viewIsolationFailures;
    activations += r.activations;
    deactivations += r.deactivations;
    battles += r.battles;
    retreats += r.retreats;
    siegesDeclared += r.siegesDeclared;
    siegesResolved += r.siegesResolved;
    plunders += r.plunders;
    monarchDeaths += r.monarchDeaths;
    monarchCaptures += r.monarchCaptures;
    if (r.playerVps.some((vp) => vp > 0)) nonZeroGames += 1;
    allVps.push(...r.playerVps);
    if (r.firstError) {
      failures.push({ seed: r.seed, playerCount: r.playerCount, error: r.firstError });
    }
  }

  const sortedVps = [...allVps].sort((a, b) => a - b);
  const totalVpAwarded = sortedVps.reduce((sum, v) => sum + v, 0);
  const min = sortedVps[0] ?? 0;
  const max = sortedVps[sortedVps.length - 1] ?? 0;
  const mean = sortedVps.length > 0 ? Number((totalVpAwarded / sortedVps.length).toFixed(2)) : 0;
  const median =
    sortedVps.length === 0
      ? 0
      : sortedVps.length % 2 === 1
        ? sortedVps[(sortedVps.length - 1) >> 1]!
        : Number(
            ((sortedVps[sortedVps.length / 2 - 1]! + sortedVps[sortedVps.length / 2]!) / 2).toFixed(2),
          );

  return {
    games2p: counts[2],
    games3p: counts[3],
    games4p: counts[4],
    games5p: counts[5],
    games6p: counts[6],
    totalGames: results.length,
    completedGames,
    totalActions,
    moves,
    fleetMoves,
    majorRiverCrossings,
    illegalActions,
    stalls,
    invariantViolations,
    transitionViolations,
    negativeFuzzChecks,
    negativeFuzzFailures,
    saveLoadChecks,
    saveLoadFailures,
    viewIsolationChecks,
    viewIsolationFailures,
    factionsPlayed: Array.from(factionsPlayedSet),
    activations,
    deactivations,
    battles,
    retreats,
    siegesDeclared,
    siegesResolved,
    plunders,
    monarchDeaths,
    monarchCaptures,
    vpDistribution: {
      min,
      max,
      mean,
      median,
      totalVpAwarded,
      nonZeroGames,
    },
    failures,
  };
}

export function formatSoakReport(report: SoakSuiteReport): string {
  const { vpDistribution: vp } = report;
  return [
    `DR3 Soak Telemetry (${report.totalGames} games: ${report.games2p}x2P, ${report.games3p}x3P, ${report.games4p}x4P, ${report.games5p}x5P, ${report.games6p}x6P | ${report.factionsPlayed.length}/11 kingdoms)`,
    `  Completed: ${report.completedGames}/${report.totalGames} | Actions: ${report.totalActions} (Moves: ${report.moves}, Fleet: ${report.fleetMoves}, MajRiver: ${report.majorRiverCrossings})`,
    `  Safety:    Illegal=${report.illegalActions} | Stalls=${report.stalls} | StateInv=${report.invariantViolations} | TransInv=${report.transitionViolations}`,
    `  Probes:    NegFuzz=${report.negativeFuzzChecks} (fail ${report.negativeFuzzFailures}) | SaveLoad=${report.saveLoadChecks} (fail ${report.saveLoadFailures}) | ViewIso=${report.viewIsolationChecks} (fail ${report.viewIsolationFailures})`,
    `  Diplomacy: ${report.activations} activations, ${report.deactivations} deactivations`,
    `  Combat:    ${report.battles} battles, ${report.retreats} retreats`,
    `  Sieges:    ${report.siegesDeclared} declared, ${report.siegesResolved} resolved, ${report.plunders} plunders`,
    `  Monarchs:  ${report.monarchDeaths} killed, ${report.monarchCaptures} captured`,
    `  VP Dist:   min=${vp.min}, median=${vp.median}, mean=${vp.mean}, max=${vp.max}, total=${vp.totalVpAwarded}, gamesWithVP=${vp.nonZeroGames}/${report.totalGames}`,
  ].join('\n');
}
