# DR3 Basic Game Rulebook Coverage Matrix (`DR3_Rulebook.pdf` → Vitest)

Section-by-section verification map linking Sections 1–31 of `docs/refs/dr3_rules.json` (and `docs/refs/DR3_Rulebook.pdf`) to executable `applyAction` Vitest scenarios in `src/engine/__tests__/`. Cross-checked against `docs/conformance/` (read-only edge-case reference).

Status legend:
- `covered` — Basic Game rules and primary edge cases exercised through `applyAction` / `createInitialGameState`.

Where `dr3_rules.json` and the printed rulebook differ, the engine follows the rulebook (see `rulebook-gaps.test.ts`). `covered` is not proof of completeness: multi-hex attacks, Bad Omens across all players' kingdoms, and some siege-counting rules are known gaps.

| Section | Title | Status | Key Verified Rules & Edge Cases | Primary Vitest Coverage |
|---|---|---|---|---|
| 1 | Game | `covered` | 2–6 players, 20-turn limit with no extension, immediate win on eliminating every opponent | `setup.test.ts`, `turns.test.ts`, `rulebook-coverage.test.ts` |
| 2 | Components | `covered` | 11 Basic identity cards, 20 personalities, 32 Basic diplomacy cards, 13 merc armies, 2 merc fleets (printed rulebook p. 4), 131 national counters | `setup.test.ts`, `rulebook-coverage.test.ts` |
| 3 | Setup | `covered` | Basic exclusions, random/chosen kingdoms, starting hexes, inside/outside castle starts | `setup.test.ts`, `rulebook-coverage.test.ts` |
| 4 | Unit Types | `covered` | Monarch (leader, non-combat), Ambassador (teleport, 2-turn recovery), Regular Army/Fleet, Mercenaries, Castles | `setup.test.ts`, `rulebook-coverage.test.ts` |
| 5 | Faction Classification | `covered` | Human (`4+` retreat) vs Non-Human (`3+` retreat: Neuth, Ghem, Zorn, Trolls), Mercenaries as Human | `movement-and-combat.test.ts`, `rulebook-coverage.test.ts` |
| 6 | Special Terrain Capabilities | `covered` | `forest_walking`, `mountaineer`, and Rule 6.3 Home Kingdom Bonus (`monarchs` & `regulars`) | `movement-and-combat.test.ts`, `map-audit-and-math.test.ts` |
| 7 | Sequence of Play | `covered` | Random turn order chit draw, mandatory Steps A–F gates, out-of-turn rejection, round transition | `turns.test.ts`, `events-and-diplomacy.test.ts` |
| 8 | Random Events | `covered` | 2d6 table (rolls 2–12): Untimely Death, Storms, Mutiny, Bad Omens, Replacements, Reinforcements, Plague, Desertion, Help From Afar | `events-and-diplomacy.test.ts`, `rulebook-coverage.test.ts` |
| 9 | Mercenary Units | `covered` | Deployment at unbesieged friendly castles/ports (`20.4`), mixed stacking, pool-depletion stealing from enemies (`9.4`) excluding loaded fleets (`9.4.4`) | `rulebook-coverage.test.ts`, `epic4-rules.test.ts` |
| 10 | Friendly Location Definition | `covered` | Own kingdom, allied kingdom, occupied plundered castles/ports | `events-and-diplomacy.test.ts`, `rulebook-coverage.test.ts` |
| 11 | Random Determination | `covered` | Deterministic seeded PRNG (`xoshiro128**` via `rng.ts`) | `rng.test.ts`, `rulebook-coverage.test.ts` |
| 12 | Diplomacy | `covered` | Activate (`6+`), Deactivate (`7+`), Assassinate (1/game), Duel (1/game), Banishment, Penalty `-1`, Ambassador death/blocked return (`12.1.5`), deactivation grace (`12.6.5`) | `events-and-diplomacy.test.ts`, `rulebook-coverage.test.ts`, `epic3-rules.test.ts` |
| 13 | Diplomacy Cards | `covered` | Exact 32 Basic card counts, discard on play, reshuffle when exhausted | `setup.test.ts`, `events-and-diplomacy.test.ts` |
| 14 | Personality Cards | `covered` | All 20 personalities (`1..20`) modifiers & traits including Incompetent 2/turn mobilization | `events-and-diplomacy.test.ts`, `rulebook-coverage.test.ts`, `scenarios-and-regression.test.ts`, `epic3-rules.test.ts` |
| 15 | Activating Violated Kingdom | `covered` | Adjacent placement when starting hex occupied; neutral castle siege instant activation & re-evaluation (`15.4`) | `rulebook-coverage.test.ts`, `epic4-rules.test.ts` |
| 16 | Allied Forces | `covered` | Controlled by ally player, no cross-kingdom end-of-move stacking, mercenary stacking allowed | `movement-and-combat.test.ts`, `invariants-and-soak.test.ts` |
| 17 | Sieges | `covered` | 3 requirements, Zone of Siege, port fleet requirement, `17.9` ratio math, sorties (`17.7`), post-siege advance (`17.8.4.6`), relief 2-hex advance (`17.12`), plunder VP, forced peace (`17.13`), continuous reconciliation | `scenarios-and-regression.test.ts`, `invariants-and-soak.test.ts`, `rulebook-coverage.test.ts`, `epic4-rules.test.ts` |
| 18 | Movement | `covered` | Turn ownership, minimum 1-hex move, besieged/activated/deactivated restrictions, stack slowest speed | `movement-and-combat.test.ts`, `movement-restrictions.test.ts`, `map-audit-and-math.test.ts` |
| 19 | Terrain | `covered` | Cumulative MP costs, Forest, Hill, Mountain stop, Pass `2×`, Minor/Major River (`+2` + start-in-hex), audited coastal/lake/fleet-land blocks, Isle of Fright | `movement-and-combat.test.ts`, `movement-restrictions.test.ts`, `map-audit-and-math.test.ts` |
| 20 | Ports | `covered` | Castle-ports & non-castle ports (Freeport, Bartertown), plundered ports still operate, mercenary fleet port placement (`20.4`), storm shelter (`20.2.4` unlimited / `20.3.3` 1 fleet) | `movement-and-combat.test.ts`, `movement-restrictions.test.ts`, `rulebook-coverage.test.ts`, `epic4-rules.test.ts` |
| 21 | Fleet Movement | `covered` | Sea/seashore/friendly port entry (`1 MP`), all-land hexside block, seashore enemy-land pass-through but no end | `movement-and-combat.test.ts`, `movement-restrictions.test.ts`, `map-audit-and-math.test.ts` |
| 22 | Sea Transport | `covered` | Capacity `1 army + unlimited leaders`, `0 MP` embark/debark, non-mountain shore/port debark | `movement-and-combat.test.ts`, `scenarios-and-regression.test.ts` |
| 23 | Zones of Control | `covered` | No ZOC in DR3; adjacent movement incurs no penalty | `movement-and-combat.test.ts`, `rulebook-coverage.test.ts` |
| 24 | Stacking | `covered` | Same-kingdom + mercenaries unlimited; different allied kingdoms forbidden at end of move | `invariants-and-soak.test.ts`, `rulebook-coverage.test.ts` |
| 25 | Combat | `covered` | Declaration/close/resolve order, Rule `25.12.1` hex completeness, Retreat Before Combat (`17.4.4` inside castle, `25.2.3` partial mixed-stack, `25.2.6`–`25.2.8` allied displacement), cross-boundary enforcement, ratio mod, pass `2×`, mountain `+1`, tie losses, advance | `movement-and-combat.test.ts`, `movement-restrictions.test.ts`, `scenarios-and-regression.test.ts`, `rulebook-coverage.test.ts`, `epic3-rules.test.ts` |
| 26 | Leaders | `covered` | Multi-hop leader-assisted MP & inherited mercenary home-country bonuses (`26.3.2`), independent-move lock, Genius `+1`, Leader Fate rolls (`1` kill, `6` capture), lone leader passage fate rolls (`26.5`–`26.6`, max 1/turn) | `movement-and-combat.test.ts`, `rulebook-coverage.test.ts`, `epic3-rules.test.ts`, `epic4-rules.test.ts` |
| 27 | Leader Adrift at Sea | `covered` | Fleet destruction Leader Fate / event shipwreck to Isle of Fright `(2,24)` as `castaway`, `-1` combat/siege penalty, friendly fleet rescue (`27.5`), combat debark reef block (`27.7`) | `rulebook-coverage.test.ts`, `epic4-rules.test.ts` |
| 28 | Death & Capture of Monarchs | `covered` | Player elimination & ally deactivation, confusion lasting the full roll & a new monarch (assassination included, bans lifted), optional re-entry vote (`28.2.7`), nearest prison castle (`28.3.1`), 0-castle capture choice (`28.3.2`), prisoner release (`28.3.5`), execution & permanent `-1` penalty in the victim's kingdom (`28.4`), Forced Peace (`28.5`) | `rulebook-coverage.test.ts`, `epic4-rules.test.ts` |
| 29 | Victory Conditions | `covered` | Royal/non-royal castle plunder VP (`10×`/`5×`), monarch kill/capture VP (`70`/`40`/`30`), rankings & ties, causal log audit | `invariants-and-soak.test.ts`, `rulebook-coverage.test.ts` |
| 30 | Special Kingdom Rules | `covered` | Troll regeneration at turn start (`30.1.4`), Zorn non-adjacent Nithmere deployment (`30.2.1`) | `setup.test.ts`, `hex-grid.test.ts`, `rulebook-coverage.test.ts` |
| 31 | Cities vs Castles | `covered` | Only castled cities have intrinsic defense and can be besieged; non-castle cities (Farnot, Yando, Lepers, Gorpin, Troll cities) excluded | `setup.test.ts`, `rulebook-coverage.test.ts` |
