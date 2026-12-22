# DR3 Web App Architecture

## Scope

Single-player web implementation of **Divine Right (3rd Edition — Basic Game)** running as a static React + Vite application backed by a pure, deterministic TypeScript rules engine.

## Technology Stack

- **Engine:** Pure TypeScript immutable state reducer (`src/engine/reduce.ts`) with deterministic `xoshiro128**` PRNG (`src/engine/rng.ts`)
- **UI:** React 18 + TypeScript + Vite (`src/App.tsx`, `src/ui/`)
- **Map Rendering:** Hybrid hardware-accelerated `<canvas>` map layer (`public/assets/minaria-map.jpg`, 2208×1680) + odd-r pointy-top SVG hex/counter overlay (`src/ui/components/HexBoard.tsx`, `src/ui/map-calibration.ts`)
- **Testing:** Vitest (unit, rulebook coverage, invariants, and 250-game soak/fuzz suite) + Playwright (Chromium & WebKit/iOS Safari E2E)
- **Hosting:** Static bundle deployed to GitHub Pages via `.github/workflows/deploy-pages.yml`

## System Overview

```text
React UI (App + HexBoard + Side Drawer)
        |
useGameSession / useMapCamera hooks
        |
Pure Engine API (applyAction / getLegalActions / getPlayerView)
        |
Rules, Map & Invariants (src/engine/rules/*, map/*, invariants.ts)
        |
Reference Catalog (src/data/load-refs.ts <- docs/refs/*.json)
```

## Module Boundaries

### Engine Core (`src/engine/`)

- `types/` — strongly typed game state (`STATE_SCHEMA_VERSION = 3`), actions, catalog definitions, and `DomainResult<T>` (`ok` / `fail`).
- `reduce.ts` — single authoritative `applyAction(state, action, catalog)` entrypoint dispatching across rules modules, updating `revision` / logs, and reconciling active sieges.
- `legal.ts` — `getLegalActions(state, playerId, catalog)` providing the shared action contract for UI and CPU.
- `view.ts` — `getPlayerView(state, viewerPlayerId)` masking opponent hands, unrevealed monarch personalities, deck order, and PRNG internals.
- `invariants.ts` — `validateStateInvariants` and `validateActionTransition` enforcing counter conservation, stacking legality, movement bounds, siege validity, and causal VP accounting.
- `map/` — odd-r hex grid math (`hex-grid.ts`), visually audited water/fleet-land/major-river edge tables (`audited-edges.ts`), terrain/movement helpers (`terrain.ts`), and binary-heap Dijkstra pathfinding (`pathfinding.ts`).
- `rules/` — modular Basic Game mechanics (`setup.ts`, `deployment.ts`, `turns.ts`, `events.ts`, `diplomacy.ts`, `personalities.ts`, `siege.ts`, `movement.ts`, `combat.ts`).
- `scenarios/dev-scenarios.ts` — preset playtest/regression scenarios (*Mountain Pass Ambush*, *Castle Siege*, *Amphibious Landing*, *Treacherous Diplomacy*, *Zorn Setup*).
- `soak/run-soak.ts` — multi-player seeded CPU soak runner with negative-action fuzzing, mid-game save/load round-trips, and `PlayerView` isolation assertions.

### AI Driver (`src/ai/cpu-driver.ts`)

- Operates strictly through `getPlayerView` projections and `getLegalActions` (`pickCpuActionFromState` / `pickCpuActionFromView`) so the CPU never inspects hidden opponent state.

### Data Loading (`src/data/load-refs.ts`)

- Loads and caches the canonical `ReferenceCatalog` from `docs/refs/*.json` and builds the exact 32-card Basic Game diplomacy deck.

### Persistence (`src/persistence/save-load.ts`)

- Versioned `SaveEnvelope` (`SAVE_ENVELOPE_VERSION = 3`) serialization/deserialization validated by `validateStateInvariants`.
- Supports `localStorage` slot saves, JSON file import/export, undo history stacks, and Vitest regression-fixture export.

### UI Layer (`src/ui/`, `src/App.tsx`)

- `useGameSession.ts` manages `GameState`, human/CPU turn stepping, stage gates, selection/hover path previews, undo, and save/load actions.
- `useMapCamera.ts` handles cursor-anchored wheel zoom, pointer/touch pan & pinch-zoom, keyboard navigation, and viewport fit/centering.
- `components/` isolates the top HUD (`TurnHud`), map layers (`HexBoard`, `MapCanvasLayer`, `CounterChitLayer`, `MapAuditLayer`), collapsible 3-tab drawer (`Sidebar`, `HexInspectorSection`, `DiplomacyPanel`, `CombatStagePanel`, `StageActionPanel`, `PendingDecisionPanel`), and modals (`NewGameModal`, `DevScenariosModal`).

## Turn Flow (Basic Game Sequence of Play)

Each round shuffles active players (`roundOrder`) and steps each player through Steps A–F (`TURN_STAGES`):

1. `rollEvents` — A. Random Events (2d6 table, rolls 2–12)
2. `drawCard` — B. Draw Diplomacy Card
3. `diplomacy` — C. Conduct Diplomacy
4. `siegeResolution` — D. Resolve Sieges
5. `movement` — E. Movement (land, fleet, embark/debark)
6. `combat` — F. Resolve Combat (declarations, retreat before combat, resolution, casualties, advance)

## Testing & Quality Gates

- **Base Gate (`npm run verify:base`):** ESLint (`max-lines` warning at 400 lines for non-test `.tsx`), Vitest unit/rulebook tests with v8 coverage thresholds (70% branches, 80% functions/lines/statements), and `tsc && vite build`.
- **Local Gate (`npm run test:local:gate`):** `verify:base` + portable Chromium Playwright E2E (`src/test/e2e/app.spec.ts`).
- **Full E2E (`npm run test:e2e`):** Chromium + WebKit (`ios-safari`) Playwright projects.
- **Soak Telemetry (`npm run test:soak`):** 250 seeded 2P–6P 20-round CPU games (`src/test/soak/soak.spec.ts`).
- **CI Workflows (`.github/workflows/`):**
  - `ci.yml` — runs lint, `test:coverage`, build, and Playwright E2E (`chromium` + `webkit`) on `main` pushes and PRs.
  - `conformance-validation.yml` — runs `scripts/validate_conformance_suite.py` when `docs/conformance/` or the validator changes.
  - `deploy-pages.yml` — builds and deploys `dist/` to GitHub Pages on `main` pushes.
