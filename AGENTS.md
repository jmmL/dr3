# DR3 - Divine Right Webapp

## Current Baseline

- Pure TypeScript Basic Game engine (`src/engine/`), React 18 + Vite tabletop UI (`src/ui/`), strategic CPU driver (`src/ai/cpu-driver.ts`), Web Worker evaluator (`src/ai/cpu.worker.ts`), and versioned localStorage/JSON persistence (`src/persistence/save-load.ts`).
- Epics 1–5 (Basic Game engine rules, map viewport/tabletop UX, dev audit overlays, rulebook coverage matrix, global & transition invariants, 250-game seeded soak/fuzz suite, strategic CPU siege/multi-hex/monarch planning with Web Worker offloading, full keyboard navigation, ARIA semantics, colorblind-safe faction badges, and cross-browser Chromium/WebKit/Firefox CI-gated Pages deployment) are complete; see `docs/backlog.md` for remaining Epic 6 icebox items and `docs/rulebook-coverage-matrix.md` for section-by-section rule status.

## Source of Truth

- `docs/refs/` contains the canonical Basic Game datasets and schema validators. Never modify files under `docs/refs/` unless explicitly authorized, and keep local reference PDFs (such as `docs/refs/DR3_Rulebook.pdf`) uncommitted and ignored by git.
- `docs/conformance/` is a read-only edge-case checklist validated by `scripts/validate_conformance_suite.py`.

## Conventions & Architecture

- **Pure deterministic reducer:** All state transitions go through `applyAction` in `src/engine/reduce.ts` using deterministic PRNG state (`src/engine/rng.ts`), with derived legal moves in `src/engine/legal.ts` and hidden-information masking in `src/engine/view.ts`.
- **Rule validation pattern:** Rule validators return `DomainResult<T>` (`ok(value)` / `fail(reason, ruleRef)` in `src/engine/types/common.ts`) — never throw for rule violations. Reserve throwing for programmer errors (invalid state, missing catalog data).
- **Invariants:** Keep `validateStateInvariants` and `validateActionTransition` in `src/engine/invariants.ts` passing across all engine actions and soak suites.
- **Canonical map boundaries:** `src/engine/map/audited-edges.ts` is the single source of truth for blocked water, fleet-land, and major-river hexsides across movement, pathfinding, combat, retreat, advance, siege, relocation, CPU, and UI.
- **Code quality:** Follow TDD, keep `.tsx` components concise (ESLint `max-lines` warns at 400 lines), and prefer small patch-style edits over broad rewrites.

## Learnings

- **Pathfinding performance:** Priority queues in pathfinding hot paths (`src/engine/map/pathfinding.ts`) should use $O(\log n)$ structures (binary heap), not $O(n)$ linear scans.
- **Soak & multi-player invariants:** 250-game seeded CPU soak tests (`npm run test:soak`) paired with multi-player stacking and transition invariants catch rare collisions (such as a `Treacherous` kingdom switching sides while stacked with a former ally's mercenaries). Always relocate conflicting units and reconcile active sieges after ownership transitions.
- **Audited hexside boundaries:** Pure-neighbor geometry misses coastal bays and river mouths where two opposite-shore hexes share two `seashore` neighbors across water (e.g., Hothior `(10,20)` vs. Shucassam `(11,20)`). Enforce the audited edge tables in `src/engine/map/audited-edges.ts` uniformly across movement, combat, retreat, advance, siege, and relocation, backed by graph-connectivity tests and `validateActionTransition`.
- **Intact enemy castles during combat advance:** After defenders retreat inside their own castle (`Rule 17.4.4`), `finalizeBattleAndCheckAdvance` must still exclude intact non-friendly castles (including port castles targeted by fleets) from `combat_advance_choice` so advancing fleets cannot violate multi-player hex ownership invariants.
- **Prisoner preservation on faction deactivation:** `withdrawDeactivatedFactions` (`src/engine/rules/turns.ts`) must not return a monarch held inside an enemy `prison` to `reserve` when the monarch's own faction deactivates; only free them on Forced Peace, prison castle capture/loss, or captor elimination (`Rule 28.3.5`).
- **`PlayerView` structural compatibility:** Shared glass-box math helpers (`computeSiegeMath`, `computeCombatMath`, `listFriendlyMercenaryPlacementHexes`, `listEligibleMercenaryReserves`) should pick `{ readonly players: Readonly<Record<PlayerId, Pick<PlayerState, 'homeFactionId'>>> }` instead of full `PlayerState` so both `GameState` and `PlayerView` are assignable without casts.
- **CPU pathfinding guard:** Check co-location conditions (such as an unmoved co-located army ready to embark in `chooseSeaTransportAction`) before calling `findReachableHexes` for fleets to keep 250-game CPU soak runs fast.
- **CPU Web Worker cancellation & revision guard:** Offloading CPU evaluation to a module Web Worker (`CpuWorkerClient`) must increment a monotonic epoch and terminate the active worker on `startNewGame`/`load`/`importJson`/`loadScenario`/`undo`, and ignore late worker replies whose `requestId` or state `revision` is stale.
- **Cross-faction `aboardFleet` passenger evacuation:** When a `Treacherous` kingdom switches sides (`src/engine/rules/diplomacy.ts`) or a deactivated ally withdraws (`withdrawDeactivatedFactions` in `src/engine/rules/turns.ts`), evacuate any non-owned or stranded `aboardFleet` passengers (`evacuateOrphanedPassenger`) onto a legal landing hex, `startingHex`, Isle of Fright (`castaway` for monarchs), or `reserve`, and enforce passenger-fleet ownership matching in `validateStateInvariants`.
- **Pathfinding & CPU hot-path performance:** Keep `computeTerrainStepCost` (`src/engine/map/terrain.ts`) allocation-free separate from `explainTerrainStepCost`, use integer-packed hexside lookups in `src/engine/map/audited-edges.ts`, deduplicate stack unit profiles cleanly in `findReachableHexes`, and evaluate CPU movement stacks in priority order ($O(N)$) so the 250-game CPU soak completes around ~60s.
- **Eliminated players on the scoreboard:** Keep eliminated players rendered in `Sidebar` (`Turn Order & Standings`) with an `Elim` marker alongside `roundOrder` seats so Rule 29 VP standings remain inspectable after Turn 1 knockouts.
- **Full Playwright suite:** `npm run test:e2e` runs Chromium + iOS Safari/WebKit + Firefox (`npm run test:e2e:portable` runs Chromium; Firefox binary requires `npx playwright install firefox`).
- **Local reference PDFs:** Keep local reference PDFs (such as `docs/refs/DR3_Rulebook.pdf`) uncommitted and ignored (`docs/refs/*.pdf`) unless explicitly authorized.
- **Phone layout & e2e:** At ≤960px the drawer is a short bottom sheet (`sheet-expand-btn` opens units/tabs) and touch taps preview a move before committing. E2E specs use `openSheetDetails` / `closeSheetDetails` (`src/test/e2e/helpers.ts`); `computeViewportInsets` must mirror the CSS breakpoints. Every state change autosaves to `dr3:v3:autosave`.
- **E2E entry:** a first visit opens New Game, and testing aids (Audit, Grid, Dev Scenarios, seed) are hidden. Use `openGame` from `src/test/e2e/helpers.ts`. Replacing a game with unsaved progress shows `confirm-modal`.
- **Remote CI verification:** After pushing commits or updating a PR, monitor GitHub Actions checks until all workflows pass; do not assume a remote branch is healthy solely from local checks.

- **Printed rulebook over paraphrase:** `docs/refs/dr3_rules.json` omits or misstates some rules (elimination victory, assassination ties, mercenary counts). Check the printed rulebook before treating a rule as covered.
- **Measuring CPU strength:** compare old and new over several hundred seeded games with seats and kingdoms rotated, and confirm on seeds not used while tuning; a few dozen games are all noise.
- **CPU personalities:** styles live as knobs in `src/ai/cpu-archetypes.ts`; a CPU with no `archetype` plays as before. A CPU that declines fights must still satisfy mandatory attacks (rule 25.12.1), by joining an existing attack if need be, or the turn has no legal action.
- **Leaving an alliance:** route monarch deaths and successors through `src/engine/rules/succession.ts`, so confusion timing, castle ownership and grudges stay consistent.
- **Board image edits:** `public/assets/minaria-map.jpg` is cropped to the map (the printed key is `map-key.png`). If it is re-cropped or resized, move `MINARIA_MAP_CALIBRATION` and the pinned corners in `hex-grid.test.ts` with it, and rename the file so a cached copy cannot be drawn against new coordinates.

## Toolchain

- Node `24.x` (`.nvmrc`)
- npm `11.x` (`package.json#engines`)
- Bootstrap with `npm run bootstrap`

## Verification

- Base gate: `npm run verify:base` (`lint`, `test:coverage`, `build`)
- Required local gate before completion: `npm run test:local:gate` (`verify:base` + `test:e2e:portable`)
- Full Playwright suite (Chromium + iOS Safari/WebKit + Firefox): `npm run test:e2e`
- 250-game seeded CPU soak/fuzz suite: `npm run test:soak`
- Conformance fixture validation: `python3 scripts/validate_conformance_suite.py`

## Workflow

1. Create a branch off `main` before making changes.
2. Run `npm run test:local:gate` (and `npm run test:soak` when changing engine/CPU rules).
3. Review the diff and update the Learnings section if anything new was discovered.
4. Commit locally, push the branch to `origin`, and open a PR against `main`.
5. Monitor GitHub Actions checks on the PR until all workflows pass.
