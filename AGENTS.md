# DR3 - Divine Right Webapp

## Current Baseline

- Pure TypeScript Basic Game engine (`src/engine/`), React 18 + Vite tabletop UI (`src/ui/`), strategic CPU driver (`src/ai/cpu-driver.ts`), and versioned localStorage/JSON persistence (`src/persistence/save-load.ts`).
- Epics 1–4 (map viewport/tabletop UX, dev audit overlays, rulebook coverage matrix, global & transition invariants, 250-game seeded soak/fuzz suite, combat/retreat/diplomacy edge cases, sea transport UI/CPU, lone leader passage, Isle of Fright castaways, full siege interactions, Forced Peace & prisoner lifecycle, storm shelter & depleted mercenary stealing, and optional player re-entry) are complete; see `docs/backlog.md` for remaining Epic 5–6 items and `docs/rulebook-coverage-matrix.md` for section-by-section rule status.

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
- **Local reference PDFs:** Keep local reference PDFs (such as `docs/refs/DR3_Rulebook.pdf`) uncommitted and ignored (`docs/refs/*.pdf`) unless explicitly authorized.
- **Remote CI verification:** After pushing commits or updating a PR, monitor GitHub Actions checks until all workflows pass; do not assume a remote branch is healthy solely from local checks.

## Toolchain

- Node `24.x` (`.nvmrc`)
- npm `11.x` (`package.json#engines`)
- Bootstrap with `npm run bootstrap`

## Verification

- Base gate: `npm run verify:base` (`lint`, `test:coverage`, `build`)
- Required local gate before completion: `npm run test:local:gate` (`verify:base` + `test:e2e:portable`)
- Full Playwright suite (Chromium + iOS Safari/WebKit): `npm run test:e2e`
- 250-game seeded CPU soak/fuzz suite: `npm run test:soak`
- Conformance fixture validation: `python3 scripts/validate_conformance_suite.py`

## Workflow

1. Create a branch off `main` before making changes.
2. Run `npm run test:local:gate` (and `npm run test:soak` when changing engine/CPU rules).
3. Review the diff and update the Learnings section if anything new was discovered.
4. Commit locally, push the branch to `origin`, and open a PR against `main`.
5. Monitor GitHub Actions checks on the PR until all workflows pass.
