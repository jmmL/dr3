/** Regression tests for gaps found by checking the engine against the printed DR3 rulebook. */
import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { getLegalActions } from '@/engine/legal';
import { assertStateInvariants } from '@/engine/invariants';
import { applyAction } from '@/engine/reduce';
import {
  activateFactionForPlayer,
  isBanishedFromFaction,
  listEligibleForcedPeaceTargets,
} from '@/engine/rules/diplomacy';
import { isFleetShelteredFromStorm, listFriendlyMercenaryPlacementHexes } from '@/engine/rules/events';
import { PERSONALITY_IDS } from '@/engine/rules/personalities';
import { createInitialGameState } from '@/engine/rules/setup';
import { resolveMonarchFateRoll } from '@/engine/rules/siege';
import { crownNewMonarch, reconcilePlunderedCastles } from '@/engine/rules/succession';
import { endGameIfOnePlayerRemains, getActivePlayerId } from '@/engine/rules/turns';
import type { Counter, FactionId, GameAction, GameState } from '@/engine/types';

const catalog = loadReferenceCatalog();

function newGame(seed: string, playerCount: 2 | 3 = 2, allowPlayerReentry = false): GameState {
  const homes: FactionId[] = ['hothior', 'mivior', 'shucassam'];
  const res = createInitialGameState(
    {
      seed,
      players: homes.slice(0, playerCount).map((homeFactionId, i) => ({
        id: `p${i}`,
        name: `Player ${i}`,
        isCpu: true,
        homeFactionId,
      })),
      options: { allowPlayerReentry },
    },
    catalog,
  );
  if (!res.ok) throw new Error(res.reason);
  return { ...res.value, roundOrder: homes.slice(0, playerCount).map((_, i) => `p${i}`), turnOrderIndex: 0 };
}

/** p1 is allied with Muetar and p0 is about to conduct diplomacy. */
function muetarAlliedToP1(seed: string, playerCount: 2 | 3 = 2): GameState {
  const base = activateFactionForPlayer(newGame(seed, playerCount), catalog, 'muetar', 'p1', true);
  return {
    ...base,
    stage: 'diplomacy',
    turnState: { ...base.turnState, eventRolled: true, cardDrawn: true },
    factions: {
      ...base.factions,
      muetar: { ...base.factions.muetar, personalityCardId: PERSONALITY_IDS.GULLIBLE },
    },
  };
}

function act(state: GameState, action: GameAction): GameState {
  const res = applyAction(state, action, catalog);
  if (!res.ok) throw new Error(`${action.type}: ${res.reason}`);
  assertStateInvariants(res.value, catalog);
  return res.value;
}

/** Tries seeds until `run` produces a state satisfying `accept`. */
function search(
  run: (seed: string) => GameState,
  accept: (state: GameState) => boolean,
): GameState {
  for (let i = 0; i < 400; i += 1) {
    const state = run(`gap-${i}`);
    if (accept(state)) return state;
  }
  throw new Error('No seed produced the wanted outcome');
}

/** Both players pass until the start of `round`. */
function passUntilRound(start: GameState, round: number): GameState {
  let state = start;
  for (let i = 0; state.phase === 'playing' && state.round < round; i += 1) {
    if (i > 1000) throw new Error('Game did not advance');
    if (state.stage === 'rollEvents' && !state.turnState.eventRolled) {
      // Skip random events so nothing else changes while time passes.
      state = { ...state, turnState: { ...state.turnState, eventRolled: true } };
    }
    const legal = getLegalActions(state, getActivePlayerId(state)!, catalog);
    const next = (['drawDiplomacyCard', 'skipDiplomacy', 'advanceStage', 'endPlayerTurn'] as const)
      .map((type) => legal.find((a) => a.type === type))
      .find(Boolean);
    state = act(state, next ?? legal[legal.length - 1]!);
  }
  return state;
}

const monarchOf = (state: GameState, factionId: FactionId): Counter =>
  Object.values(state.counters).find((c) => c.type === 'monarch' && c.factionId === factionId)!;

const intactCastlesOf = (state: GameState, factionId: FactionId) =>
  Object.values(state.castles).filter((c) => c.originalFactionId === factionId && !c.plundered);

const assassinate = (playerCount: 2 | 3 = 2) => (seed: string) =>
  act(muetarAlliedToP1(seed, playerCount), {
    type: 'attemptDiplomacy',
    playerId: 'p0',
    fn: 'assassinate',
    targetFactionId: 'muetar',
  });

describe('Printed rulebook gaps', () => {
  it('sends an assassinated monarch’s kingdom into confusion, then crowns a successor (p. 7, 16)', () => {
    const killed = search(assassinate(), (s) => s.factions.muetar.status === 'confused');
    expect(killed.players.p0!.victoryPoints).toBe(0);
    expect(monarchOf(killed, 'muetar').location.kind).toBe('eliminated');

    const readyRound = killed.factions.muetar.confusionUntilRound!;
    expect(readyRound).toBeGreaterThanOrEqual(killed.round + 2);
    expect(readyRound).toBeLessThanOrEqual(killed.round + 7);
    expect(passUntilRound(killed, readyRound - 1).factions.muetar.status).toBe('confused');

    const crowned = passUntilRound(killed, readyRound);
    expect(crowned.factions.muetar.status).toBe('neutral');
    expect(crowned.factions.muetar.personalityRevealed).toBe(false);
    expect(crowned.factions.muetar.personalityCardId).toBe(killed.unusedPersonalityCardIds[0]);

    const active = activateFactionForPlayer(crowned, catalog, 'muetar', 'p0', true);
    expect(monarchOf(active, 'muetar').location.kind).toBe('hex');
    expect(monarchOf(active, 'muetar').ownerPlayerId).toBe('p0');
  });

  it('bans a failed assassin only until that monarch dies another way (p. 7)', () => {
    const failed = search(
      assassinate(),
      (s) => s.factions.muetar.permanentlyBanishedPlayerIds.length === 1,
    );
    expect(isBanishedFromFaction({ ...failed, round: 20 }, 'p0', 'muetar')).toBe(true);

    const crowned = crownNewMonarch(failed, catalog, 'muetar');
    expect(isBanishedFromFaction(crowned, 'p0', 'muetar')).toBe(false);
  });

  it('restores the printed movement allowance after an Incompetent monarch dies', () => {
    const base = newGame('incompetent');
    const printed = monarchOf(base, 'muetar').movementAllowance;
    const incompetent: GameState = {
      ...base,
      factions: {
        ...base.factions,
        muetar: { ...base.factions.muetar, personalityCardId: PERSONALITY_IDS.INCOMPETENT },
      },
    };
    const active = activateFactionForPlayer(incompetent, catalog, 'muetar', 'p1', true);
    expect(monarchOf(active, 'muetar').movementAllowance).toBeLessThan(printed);
    expect(monarchOf(crownNewMonarch(active, catalog, 'muetar'), 'muetar').movementAllowance).toBe(printed);
  });

  it('keeps a kingdom confused for the rest of the turn plus the full roll (p. 16)', () => {
    const roundsLost = new Set<number>();
    for (let i = 0; i < 300; i += 1) {
      const state = { ...muetarAlliedToP1(`conf-${i}`), round: 7 };
      const res = resolveMonarchFateRoll(state, catalog, monarchOf(state, 'muetar').id, 'p0');
      if (res.vpAward?.cause !== 'monarch_kill') continue;
      roundsLost.add(res.state.factions.muetar.confusionUntilRound! - 7);
    }
    // A roll of 1-6 on turn 7 means a new monarch on turns 9-14; the rulebook's roll of 4 gives turn 12.
    expect([...roundsLost].sort()).toEqual([2, 3, 4, 5, 6, 7]);
  });

  it('banishes an ambassador for the full number of turns (p. 8)', () => {
    const cardId = catalog.diplomacyCards.find((c) => c.kind === 'threats' && c.bonus === 1)!.id;
    const failed = search(
      (seed) => {
        const base = muetarAlliedToP1(seed);
        const p0 = base.players.p0!;
        return act(
          {
            ...base,
            diplomacyDeck: base.diplomacyDeck.filter((id) => id !== cardId),
            diplomacyDiscard: [],
            players: { ...base.players, p0: { ...p0, hand: [...p0.hand, cardId] } },
          },
          { type: 'attemptDiplomacy', playerId: 'p0', fn: 'activate', targetFactionId: 'neuth', cardId },
        );
      },
      (s) => Boolean(s.factions.neuth.banishedUntilRound.p0) && s.players.p0!.hand.length === 0,
    );
    const irascible = failed.factions.neuth.personalityCardId === PERSONALITY_IDS.IRASCIBLE ? 2 : 0;
    const lastBannedRound = failed.round + 2 + irascible;
    expect(isBanishedFromFaction({ ...failed, round: lastBannedRound }, 'p0', 'neuth')).toBe(true);
    expect(isBanishedFromFaction({ ...failed, round: lastBannedRound + 1 }, 'p0', 'neuth')).toBe(false);
  });

  it('returns a deactivated kingdom’s castles to neutral, so besieging one makes a new enemy (p. 7-8)', () => {
    const left = search(
      (seed) =>
        act(muetarAlliedToP1(seed), {
          type: 'attemptDiplomacy',
          playerId: 'p0',
          fn: 'deactivate',
          targetFactionId: 'muetar',
        }),
      (s) => s.factions.muetar.status === 'neutral',
    );
    const castle = intactCastlesOf(left, 'muetar').find((c) => !c.isPort && c.intrinsicDefense === 2)!;
    // The departing ally still holds its castles until the end of the turn.
    expect(left.castles[castle.id]!.controlledByPlayerId).toBe('p1');

    const merc = Object.values(left.counters).find((c) => c.isMercenary && c.type === 'army')!;
    const garrisoned: GameState = {
      ...left,
      counters: {
        ...left.counters,
        [merc.id]: {
          ...merc,
          ownerPlayerId: 'p1',
          location: { kind: 'hex', col: castle.col, row: castle.row, insideCastle: true },
        },
      },
    };
    const after = passUntilRound(garrisoned, left.round + 1);
    expect(intactCastlesOf(after, 'muetar').map((c) => c.controlledByPlayerId)).toEqual(
      intactCastlesOf(after, 'muetar').map(() => null),
    );
    expect(after.counters[merc.id]!.location).toMatchObject({ kind: 'hex', insideCastle: false });
  });

  it('hands an empty plundered castle back to its original owner (p. 12)', () => {
    const base = newGame('plundered');
    const castle = Object.values(base.castles).find((c) => c.originalFactionId === 'mivior' && !c.isRoyal)!;
    const elsewhere = Object.fromEntries(
      Object.entries(base.counters).filter(
        ([, c]) =>
          !(c.location.kind === 'hex' && c.location.col === castle.col && c.location.row === castle.row),
      ),
    );
    const plundered: GameState = {
      ...base,
      counters: elsewhere,
      castles: {
        ...base.castles,
        [castle.id]: { ...castle, plundered: true, controlledByPlayerId: 'p0' },
      },
    };
    const mayPlace = (state: GameState, playerId: string) =>
      listFriendlyMercenaryPlacementHexes(state, playerId, false).some(
        (h) => h.col === castle.col && h.row === castle.row,
      );

    const empty = reconcilePlunderedCastles(plundered);
    expect(empty.castles[castle.id]!.controlledByPlayerId).toBe('p1');
    expect([mayPlace(empty, 'p0'), mayPlace(empty, 'p1')]).toEqual([false, true]);

    const army = Object.values(base.counters).find((c) => c.ownerPlayerId === 'p0' && c.type === 'army')!;
    const occupied = reconcilePlunderedCastles({
      ...empty,
      counters: {
        ...elsewhere,
        [army.id]: {
          ...army,
          location: { kind: 'hex', col: castle.col, row: castle.row, insideCastle: false },
        },
      },
    });
    expect(occupied.castles[castle.id]!.controlledByPlayerId).toBe('p0');
  });

  it('shelters fleets in a plundered castle-port (p. 12)', () => {
    const base = newGame('storm');
    const fleet = Object.values(base.counters).find((c) => c.ownerPlayerId === 'p0' && c.type === 'fleet')!;
    const { location } = fleet;
    if (location.kind !== 'hex') throw new Error('Fleet should start on the map');
    const port = Object.values(base.castles).find((c) => c.col === location.col && c.row === location.row)!;
    const plundered = { ...base.castles, [port.id]: { ...port, plundered: true } };
    expect(isFleetShelteredFromStorm({ ...base, castles: plundered }, fleet)).toBe(true);
  });

  it('needs troops in the plundered royal castle to force peace, and keeps the personality (p. 10)', () => {
    const setUp = (seed: string, occupied: boolean): GameState => {
      const base = muetarAlliedToP1(seed);
      const royal = Object.values(base.castles).find((c) => c.originalFactionId === 'muetar' && c.isRoyal)!;
      const counters: Record<string, Counter> = { ...base.counters };
      for (const c of Object.values(counters)) {
        if (c.location.kind === 'hex' && c.location.col === royal.col && c.location.row === royal.row) {
          counters[c.id] = { ...c, ownerPlayerId: null, location: { kind: 'reserve' } };
        }
      }
      if (occupied) {
        const army = Object.values(counters).find((c) => c.ownerPlayerId === 'p0' && c.type === 'army')!;
        counters[army.id] = {
          ...army,
          location: { kind: 'hex', col: royal.col, row: royal.row, insideCastle: false },
        };
      }
      return {
        ...base,
        counters,
        castles: {
          ...base.castles,
          [royal.id]: { ...royal, plundered: true, controlledByPlayerId: 'p0' },
        },
      };
    };
    expect(listEligibleForcedPeaceTargets(setUp('fp', false), 'p0')).toEqual([]);
    expect(listEligibleForcedPeaceTargets(setUp('fp', true), 'p0')).toHaveLength(1);

    const peace = search(
      (seed) =>
        act(setUp(seed, true), { type: 'attemptForcedPeace', playerId: 'p0', targetFactionId: 'muetar' }),
      (s) => Boolean(s.factions.muetar.forcedPeaceUntilRound),
    );
    const over = passUntilRound(peace, peace.factions.muetar.forcedPeaceUntilRound!);
    expect(over.factions.muetar.forcedPeaceUntilRound).toBeNull();
    expect(over.factions.muetar.personalityCardId).toBe(PERSONALITY_IDS.GULLIBLE);
  });

  it('crowns a new monarch at once when a confused kingdom is invaded (p. 16)', () => {
    const base = newGame('invade');
    const army = Object.values(base.counters).find((c) => c.ownerPlayerId === 'p0' && c.type === 'army')!;
    const monarch = monarchOf(base, 'muetar');
    const border = [...catalog.map.hexes.values()].find(
      (h) => h.kingdom === 'muetar' && h.terrains.length === 1 && h.terrains[0] === 'clear',
    );
    if (!border) throw new Error('No open Muetar hex');
    const neighbours = [...catalog.map.hexes.values()].filter((h) => h.kingdom !== 'muetar');
    let entered: GameState | null = null;
    for (const from of neighbours) {
      const start: GameState = {
        ...base,
        stage: 'movement',
        factions: {
          ...base.factions,
          muetar: { ...base.factions.muetar, status: 'confused', confusionUntilRound: 6 },
        },
        counters: {
          ...base.counters,
          [monarch.id]: { ...monarch, location: { kind: 'eliminated' } },
          [army.id]: { ...army, location: { kind: 'hex', col: from.col, row: from.row, insideCastle: false } },
        },
      };
      const res = applyAction(
        start,
        { type: 'moveCounters', playerId: 'p0', counterIds: [army.id], to: { col: border.col, row: border.row } },
        catalog,
      );
      if (res.ok) {
        entered = res.value;
        break;
      }
    }
    expect(entered?.factions.muetar).toMatchObject({
      status: 'neutral',
      confusionUntilRound: null,
      personalityCardId: base.unusedPersonalityCardIds[0],
      diplomaticPenalties: { p0: 1 },
    });
    expect(monarchOf(entered!, 'muetar').location.kind).toBe('reserve');
  });

  describe('elimination victory (p. 4, 17)', () => {
    const eliminate = (state: GameState, playerId: string): GameState => ({
      ...state,
      players: {
        ...state.players,
        [playerId]: {
          ...state.players[playerId]!,
          eliminated: true,
          eliminatedRound: state.round,
          victoryPoints: 200,
        },
      },
    });

    it('ends the game at once and the survivor wins, even with fewer points', () => {
      const over = endGameIfOnePlayerRemains(eliminate(newGame('win'), 'p1'));
      expect(over.phase).toBe('gameover');
      expect(over.gameOver).toMatchObject({ reason: 'opponents_eliminated', finalRound: 1, winnerIds: ['p0'] });
      expect(over.gameOver!.rankings.map((r) => [r.playerId, r.rank])).toEqual([
        ['p0', 1],
        ['p1', 2],
      ]);
    });

    it('plays on while two players remain', () => {
      const three = eliminate(newGame('three', 3), 'p2');
      expect(endGameIfOnePlayerRemains(three).phase).toBe('playing');
      expect(endGameIfOnePlayerRemains(eliminate(three, 'p1')).phase).toBe('gameover');
    });

    it('waits for the re-entry vote when that option is on', () => {
      const out = eliminate(newGame('vote', 2, true), 'p1');
      expect(endGameIfOnePlayerRemains(out).phase).toBe('playing');
      expect(endGameIfOnePlayerRemains({ ...out, round: out.round + 1 }).phase).toBe('gameover');
    });
  });
});
