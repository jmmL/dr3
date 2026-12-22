import type {
  CastleId,
  CastleState,
  Counter,
  CounterId,
  DomainResult,
  FactionId,
  FactionState,
  GameSetupConfig,
  GameState,
  PendingDecision,
  PlayerId,
  PlayerState,
  ReferenceCatalog,
} from '@/engine/types';
import { STATE_SCHEMA_VERSION, createFreshTurnStepState, fail, ok } from '@/engine/types';
import { createRng, shuffle } from '@/engine/rng';
import { getHex, hasTerrain, isCastleHex } from '@/engine/map/hex-grid';

export const MERCENARY_ARMY_COUNT = 13; // Printed rulebook p. 4
export const MERCENARY_FLEET_COUNT = 2; // Printed rulebook p. 4
export const MERCENARY_ARMY_MP = 5;
export const MERCENARY_FLEET_MP = 8;

export function createInitialGameState(
  config: GameSetupConfig,
  catalog: ReferenceCatalog,
): DomainResult<GameState> {
  if (!config.seed || config.seed.trim().length === 0) {
    return fail('A non-empty seed is required.', '3.2');
  }
  if (config.players.length < 2 || config.players.length > 6) {
    return fail('Divine Right Basic Game supports between 2 and 6 players.', '1.6');
  }

  const seenPlayerIds = new Set<PlayerId>();
  const explicitlyChosen = new Set<FactionId>();
  for (const p of config.players) {
    if (!p.id || seenPlayerIds.has(p.id)) {
      return fail(`Duplicate or empty player id: "${p.id}".`, '3.2');
    }
    seenPlayerIds.add(p.id);

    if (p.homeFactionId !== undefined) {
      if (!catalog.factions.has(p.homeFactionId)) {
        return fail(`Unknown Basic Game faction: "${p.homeFactionId}".`, '3.1');
      }
      if (explicitlyChosen.has(p.homeFactionId)) {
        return fail(`Duplicate home kingdom selected: "${p.homeFactionId}".`, '3.2.6');
      }
      explicitlyChosen.add(p.homeFactionId);
    }
  }

  let rng = createRng(config.seed);

  const remainingFactionPool = catalog.factionOrder.filter((fid) => !explicitlyChosen.has(fid));
  const shuffledPool = shuffle(rng, remainingFactionPool);
  rng = shuffledPool.rng;
  let poolCursor = 0;

  const players: Record<PlayerId, PlayerState> = {};
  const playerIds: PlayerId[] = [];
  const factionToPlayer = new Map<FactionId, PlayerId>();

  for (const p of config.players) {
    const homeFactionId = p.homeFactionId ?? shuffledPool.value[poolCursor++]!;
    playerIds.push(p.id);
    factionToPlayer.set(homeFactionId, p.id);
    players[p.id] = {
      id: p.id,
      name: p.name.trim() || p.id,
      isCpu: p.isCpu,
      homeFactionId,
      hand: [],
      victoryPoints: 0,
      eliminated: false,
      eliminatedRound: null,
      usedAssassination: false,
      duelledPlayerIds: [],
      ...(p.archetype ? { archetype: p.archetype } : {}),
    };
  }

  const shuffledDiplomacy = shuffle(
    rng,
    catalog.diplomacyCards.map((c) => c.id),
  );
  rng = shuffledDiplomacy.rng;

  const shuffledPersonalities = shuffle(
    rng,
    catalog.personalityCards.map((c) => c.id),
  );
  rng = shuffledPersonalities.rng;
  let personalityCursor = 0;

  const factions = {} as Record<FactionId, FactionState>;
  for (const fid of catalog.factionOrder) {
    const controller = factionToPlayer.get(fid) ?? null;
    if (controller !== null) {
      factions[fid] = {
        id: fid,
        status: 'player',
        controllerPlayerId: controller,
        personalityCardId: null,
        personalityRevealed: false,
        diplomaticPenalties: {},
        banishedUntilRound: {},
        permanentlyBanishedPlayerIds: [],
        ambassadorRecoveryRound: null,
        confusionUntilRound: null,
        forcedPeaceUntilRound: null,
        blackmailedByPlayerId: null,
        curedByPlayerId: null,
        deactivationGracePlayerIds: [],
      };
    } else {
      const personalityId = shuffledPersonalities.value[personalityCursor++]!;
      factions[fid] = {
        id: fid,
        status: 'neutral',
        controllerPlayerId: null,
        personalityCardId: personalityId,
        personalityRevealed: false,
        diplomaticPenalties: {},
        banishedUntilRound: {},
        permanentlyBanishedPlayerIds: [],
        ambassadorRecoveryRound: null,
        confusionUntilRound: null,
        forcedPeaceUntilRound: null,
        blackmailedByPlayerId: null,
        curedByPlayerId: null,
        deactivationGracePlayerIds: [],
      };
    }
  }
  const unusedPersonalityCardIds = shuffledPersonalities.value.slice(personalityCursor);

  const castles: Record<CastleId, CastleState> = {};
  for (const hex of catalog.map.hexList) {
    if (!hex.cityId || !hex.kingdom) continue;
    if (!isCastleHex(hex)) continue;
    const ownerPlayerId = factionToPlayer.get(hex.kingdom) ?? null;
    castles[hex.cityId] = {
      id: hex.cityId,
      name: hex.name ?? hex.cityId,
      col: hex.col,
      row: hex.row,
      originalFactionId: hex.kingdom,
      intrinsicDefense: hex.intrinsicDefense!,
      isRoyal: hasTerrain(hex, 'royal'),
      isPort: hasTerrain(hex, 'port'),
      plundered: false,
      controlledByPlayerId: ownerPlayerId,
      occupiedRoyalContestedRound: null,
    };
  }

  const counters: Record<CounterId, Counter> = {};
  const pendingDecisions: PendingDecision[] = [];

  for (const fid of catalog.factionOrder) {
    const ownerPlayerId = factionToPlayer.get(fid) ?? null;
    const defs = catalog.unitDefinitionsByFaction.get(fid) ?? [];
    const zornNithmereIds: CounterId[] = [];

    for (const def of defs) {
      for (let i = 1; i <= def.count; i += 1) {
        const counterId = `${def.id}#${i}`;
        let location: Counter['location'] = { kind: 'reserve' };

        if (ownerPlayerId !== null && !def.isScatteredNithmere && def.startHex !== null) {
          const startHexData = getHex(catalog.map, def.startHex.col, def.startHex.row);
          const insideCastle = startHexData ? isCastleHex(startHexData) : false;
          location = {
            kind: 'hex',
            col: def.startHex.col,
            row: def.startHex.row,
            insideCastle,
          };
        }

        if (ownerPlayerId !== null && def.isScatteredNithmere) {
          zornNithmereIds.push(counterId);
        }

        counters[counterId] = {
          id: counterId,
          definitionId: def.id,
          factionId: fid,
          name: def.count > 1 ? `${def.name} #${i}` : def.name,
          type: def.type,
          movementAllowance: def.movementAllowance,
          abilities: def.abilities,
          isMercenary: false,
          startingHex: def.startHex,
          startingCityId: def.cityId,
          ownerPlayerId,
          location,
          movementRemaining: def.movementAllowance,
          hasMoved: false,
          hasAttacked: false,
          hasRetreated: false,
          usedLeaderBonus: false,
          leaderAssistMonarchId: null,
          transportedThisTurn: false,
          madeSiegeAttackThisTurn: false,
          sortiedThisTurn: false,
          cannotActUntilRound: null,
        };
      }
    }

    if (ownerPlayerId !== null && zornNithmereIds.length > 0) {
      pendingDecisions.push({
        id: `setup:zorn_deployment:${ownerPlayerId}`,
        kind: 'zorn_deployment',
        playerId: ownerPlayerId,
        counterIds: zornNithmereIds,
        placedHexes: [],
        ruleRef: '30.2.1',
      });
    }
  }

  for (let i = 1; i <= MERCENARY_ARMY_COUNT; i += 1) {
    const id = `merc_army#${i}`;
    counters[id] = {
      id,
      definitionId: 'merc_army',
      factionId: 'mercenary',
      name: `Mercenary Army #${i}`,
      type: 'army',
      movementAllowance: MERCENARY_ARMY_MP,
      abilities: [],
      isMercenary: true,
      startingHex: null,
      startingCityId: null,
      ownerPlayerId: null,
      location: { kind: 'reserve' },
      movementRemaining: MERCENARY_ARMY_MP,
      hasMoved: false,
      hasAttacked: false,
      hasRetreated: false,
      usedLeaderBonus: false,
      leaderAssistMonarchId: null,
      transportedThisTurn: false,
      madeSiegeAttackThisTurn: false,
      sortiedThisTurn: false,
      cannotActUntilRound: null,
    };
  }
  for (let i = 1; i <= MERCENARY_FLEET_COUNT; i += 1) {
    const id = `merc_fleet#${i}`;
    counters[id] = {
      id,
      definitionId: 'merc_fleet',
      factionId: 'mercenary',
      name: `Mercenary Fleet #${i}`,
      type: 'fleet',
      movementAllowance: MERCENARY_FLEET_MP,
      abilities: [],
      isMercenary: true,
      startingHex: null,
      startingCityId: null,
      ownerPlayerId: null,
      location: { kind: 'reserve' },
      movementRemaining: MERCENARY_FLEET_MP,
      hasMoved: false,
      hasAttacked: false,
      hasRetreated: false,
      usedLeaderBonus: false,
      leaderAssistMonarchId: null,
      transportedThisTurn: false,
      madeSiegeAttackThisTurn: false,
      sortiedThisTurn: false,
      cannotActUntilRound: null,
    };
  }

  const roundOrderDraw = shuffle(rng, playerIds);
  rng = roundOrderDraw.rng;

  const phase: GameState['phase'] = pendingDecisions.length > 0 ? 'setup' : 'playing';
  const orderNames = roundOrderDraw.value
    .map((pid) => `${players[pid]!.name} (${catalog.factions.get(players[pid]!.homeFactionId)!.name})`)
    .join(' → ');

  return ok({
    schemaVersion: STATE_SCHEMA_VERSION,
    revision: 0,
    rng,
    options: {
      allowPlayerReentry: config.options?.allowPlayerReentry ?? false,
    },
    phase,
    round: 1,
    roundOrder: roundOrderDraw.value,
    turnOrderIndex: 0,
    stage: 'rollEvents',
    turnState: createFreshTurnStepState(),
    players,
    playerIds,
    factions,
    counters,
    castles,
    activeSieges: {},
    diplomacyDeck: shuffledDiplomacy.value,
    diplomacyDiscard: [],
    unusedPersonalityCardIds,
    pendingDecisions,
    log: [
      {
        id: 1,
        round: 1,
        playerId: null,
        stage: 'setup',
        message: `Game initialized (seed "${config.seed}"). Round 1 order: ${orderNames}.`,
        ruleRef: '7.1',
      },
    ],
    nextLogId: 2,
    gameOver: null,
  });
}
