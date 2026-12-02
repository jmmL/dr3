import type { GameState, HexCoord, ReferenceCatalog } from '@/engine/types';
import { createInitialGameState } from '@/engine/rules/setup';
import { activateFactionForPlayer } from '@/engine/rules/diplomacy';
import { PERSONALITY_IDS } from '@/engine/rules/personalities';
import { assertStateInvariants } from '@/engine/invariants';

export type DevScenarioId =
  | 'mountain_pass_ambush'
  | 'castle_siege'
  | 'amphibious_landing'
  | 'treacherous_diplomacy'
  | 'zorn_setup';

export interface DevScenarioMeta {
  readonly id: DevScenarioId;
  readonly title: string;
  readonly subtitle: string;
  readonly ruleRefs: string;
  readonly focusHex: HexCoord;
}

export interface BuiltDevScenario {
  readonly meta: DevScenarioMeta;
  readonly state: GameState;
  readonly selectHex: HexCoord | null;
}

export const DEV_SCENARIOS: readonly DevScenarioMeta[] = [
  {
    id: 'mountain_pass_ambush',
    title: 'Mountain Pass Ambush',
    subtitle: '4 Hothior armies + Monarch vs 2 Mivior defenders holding Mace Pass (2× pass defense).',
    ruleRefs: 'Rules 19.12.2, 25.4, 25.11.2',
    focusHex: { col: 7, row: 14 },
  },
  {
    id: 'castle_siege',
    title: 'Castle Siege (Boran)',
    subtitle: 'Active port-castle siege with 6 besiegers + fleet vs def 3 (+1 die modifier, 5+ needed).',
    ruleRefs: 'Rules 17.1, 17.8, 17.9, 17.11',
    focusHex: { col: 5, row: 16 },
  },
  {
    id: 'amphibious_landing',
    title: 'Amphibious Landing',
    subtitle: 'Hothior fleet off Mivior shore carrying army + monarch ready to debark, plus fleet in Port Lork.',
    ruleRefs: 'Rules 21, 22.1–22.5',
    focusHex: { col: 7, row: 19 },
  },
  {
    id: 'treacherous_diplomacy',
    title: 'Treacherous Diplomacy',
    subtitle: 'Deactivate Mivior-allied Muetar (Treacherous #12) with Blackmail +3 to trigger instant defection.',
    ruleRefs: 'Rules 12.3.2, 14.4',
    focusHex: { col: 19, row: 11 },
  },
  {
    id: 'zorn_setup',
    title: 'Zorn Setup',
    subtitle: 'Interactive 8-army non-adjacent Nithmere deployment across Zorn mountains and passes.',
    ruleRefs: 'Rule 30.2.1',
    focusHex: { col: 23, row: 2 },
  },
];

function initHothiorVsMivior(seed: string, catalog: ReferenceCatalog): GameState {
  const res = createInitialGameState(
    {
      seed,
      players: [
        { id: 'p0', name: 'You', isCpu: false, homeFactionId: 'hothior' },
        { id: 'p1', name: 'CPU', isCpu: true, homeFactionId: 'mivior' },
      ],
    },
    catalog,
  );
  if (!res.ok) throw new Error(res.reason);
  return res.value;
}

export function buildDevScenario(
  id: DevScenarioId,
  catalog: ReferenceCatalog,
): BuiltDevScenario {
  const meta = DEV_SCENARIOS.find((s) => s.id === id)!;

  switch (id) {
    case 'mountain_pass_ambush': {
      const base = initHothiorVsMivior('scenario-mountain-pass-ambush', catalog);
      const state: GameState = {
        ...base,
        roundOrder: ['p0', 'p1'],
        turnOrderIndex: 0,
        stage: 'combat',
        turnState: {
          ...base.turnState,
          eventRolled: true,
          cardDrawn: true,
          diplomacyDone: true,
        },
        counters: {
          ...base.counters,
          'hothior_monarch#1': {
            ...base.counters['hothior_monarch#1']!,
            location: { kind: 'hex', col: 7, row: 15, insideCastle: false },
          },
          'port_lork_unit#1': {
            ...base.counters['port_lork_unit#1']!,
            location: { kind: 'hex', col: 7, row: 15, insideCastle: false },
          },
          'port_lork_unit#2': {
            ...base.counters['port_lork_unit#2']!,
            location: { kind: 'hex', col: 7, row: 15, insideCastle: false },
          },
          'tadafat_unit#1': {
            ...base.counters['tadafat_unit#1']!,
            location: { kind: 'hex', col: 7, row: 15, insideCastle: false },
          },
          'tadafat_unit#2': {
            ...base.counters['tadafat_unit#2']!,
            location: { kind: 'hex', col: 7, row: 15, insideCastle: false },
          },
          'colist_unit#1': {
            ...base.counters['colist_unit#1']!,
            location: { kind: 'hex', col: 7, row: 14, insideCastle: false },
          },
          'colist_unit#2': {
            ...base.counters['colist_unit#2']!,
            location: { kind: 'hex', col: 7, row: 14, insideCastle: false },
          },
        },
      };
      assertStateInvariants(state, catalog);
      return { meta, state, selectHex: { col: 7, row: 15 } };
    }

    case 'castle_siege': {
      const base = initHothiorVsMivior('scenario-castle-siege', catalog);
      const state: GameState = {
        ...base,
        round: 2,
        roundOrder: ['p0', 'p1'],
        turnOrderIndex: 0,
        stage: 'siegeResolution',
        turnState: {
          ...base.turnState,
          eventRolled: true,
          cardDrawn: true,
          diplomacyDone: true,
        },
        activeSieges: {
          boran: {
            castleId: 'boran',
            besiegerPlayerId: 'p0',
            declaredRound: 1,
          },
        },
        counters: {
          ...base.counters,
          'boran_fleet#1': {
            ...base.counters['boran_fleet#1']!,
            location: { kind: 'hex', col: 4, row: 21, insideCastle: true },
          },
          'boran_unit#1': {
            ...base.counters['boran_unit#1']!,
            location: { kind: 'hex', col: 5, row: 16, insideCastle: true },
          },
          'port_lork_fleet#1': {
            ...base.counters['port_lork_fleet#1']!,
            location: { kind: 'hex', col: 4, row: 16, insideCastle: false },
          },
          'hothior_monarch#1': {
            ...base.counters['hothior_monarch#1']!,
            location: { kind: 'hex', col: 6, row: 16, insideCastle: false },
          },
          'port_lork_unit#1': {
            ...base.counters['port_lork_unit#1']!,
            location: { kind: 'hex', col: 6, row: 16, insideCastle: false },
          },
          'port_lork_unit#2': {
            ...base.counters['port_lork_unit#2']!,
            location: { kind: 'hex', col: 6, row: 16, insideCastle: false },
          },
          'lapsell_unit#1': {
            ...base.counters['lapsell_unit#1']!,
            location: { kind: 'hex', col: 5, row: 17, insideCastle: false },
          },
          'lapsell_unit#2': {
            ...base.counters['lapsell_unit#2']!,
            location: { kind: 'hex', col: 5, row: 17, insideCastle: false },
          },
          'farnot_unit#1': {
            ...base.counters['farnot_unit#1']!,
            location: { kind: 'hex', col: 5, row: 17, insideCastle: false },
          },
        },
      };
      assertStateInvariants(state, catalog);
      return { meta, state, selectHex: { col: 5, row: 16 } };
    }

    case 'amphibious_landing': {
      const base = initHothiorVsMivior('scenario-amphibious-landing', catalog);
      const state: GameState = {
        ...base,
        roundOrder: ['p0', 'p1'],
        turnOrderIndex: 0,
        stage: 'movement',
        turnState: {
          ...base.turnState,
          eventRolled: true,
          cardDrawn: true,
          diplomacyDone: true,
        },
        counters: {
          ...base.counters,
          'port_lork_fleet#1': {
            ...base.counters['port_lork_fleet#1']!,
            location: { kind: 'hex', col: 7, row: 19, insideCastle: false },
            movementRemaining: 4,
            hasMoved: true,
          },
          'port_lork_unit#1': {
            ...base.counters['port_lork_unit#1']!,
            location: { kind: 'aboardFleet', fleetId: 'port_lork_fleet#1' },
            movementRemaining: 0,
            transportedThisTurn: true,
          },
          'hothior_monarch#1': {
            ...base.counters['hothior_monarch#1']!,
            location: { kind: 'aboardFleet', fleetId: 'port_lork_fleet#1' },
            movementRemaining: 0,
            transportedThisTurn: true,
          },
        },
      };
      assertStateInvariants(state, catalog);
      return { meta, state, selectHex: { col: 7, row: 19 } };
    }

    case 'treacherous_diplomacy': {
      const base = initHothiorVsMivior('scenario-treacherous-diplomacy', catalog);
      const prevMuetarPid = base.factions.muetar.personalityCardId;
      const nextFactions = { ...base.factions };
      const holder = Object.values(nextFactions).find(
        (f) => f.id !== 'muetar' && f.personalityCardId === PERSONALITY_IDS.TREACHEROUS,
      );
      if (holder) {
        nextFactions[holder.id] = { ...holder, personalityCardId: prevMuetarPid };
      }
      nextFactions.muetar = {
        ...nextFactions.muetar,
        personalityCardId: PERSONALITY_IDS.TREACHEROUS,
        personalityRevealed: true,
      };
      const nextUnused = holder
        ? base.unusedPersonalityCardIds
        : base.unusedPersonalityCardIds.map((pid) =>
            pid === PERSONALITY_IDS.TREACHEROUS ? (prevMuetarPid ?? pid) : pid,
          );

      const handCards = ['blackmail_3_1', 'long_orations_2_1', 'bribes_2_1'];
      const withPersonality: GameState = {
        ...base,
        round: 2,
        roundOrder: ['p0', 'p1'],
        turnOrderIndex: 0,
        stage: 'diplomacy',
        turnState: {
          ...base.turnState,
          eventRolled: true,
          cardDrawn: true,
        },
        factions: nextFactions,
        unusedPersonalityCardIds: nextUnused,
        diplomacyDeck: base.diplomacyDeck.filter((c) => !handCards.includes(c)),
        players: {
          ...base.players,
          p0: {
            ...base.players.p0!,
            hand: handCards,
          },
        },
      };
      const activated = activateFactionForPlayer(withPersonality, catalog, 'muetar', 'p1', true);
      assertStateInvariants(activated, catalog);
      return { meta, state: activated, selectHex: { col: 19, row: 11 } };
    }

    case 'zorn_setup': {
      const res = createInitialGameState(
        {
          seed: 'scenario-zorn-setup',
          players: [
            { id: 'p0', name: 'You (Zorn)', isCpu: false, homeFactionId: 'zorn' },
            { id: 'p1', name: 'CPU (Immer)', isCpu: true, homeFactionId: 'immer' },
          ],
        },
        catalog,
      );
      if (!res.ok) throw new Error(res.reason);
      assertStateInvariants(res.value, catalog);
      return { meta, state: res.value, selectHex: null };
    }
  }
}
