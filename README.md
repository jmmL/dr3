# DR3

Browser-based single-player implementation of **Divine Right (3rd Edition — Basic Game)** built in pure TypeScript + React + Vite, with deterministic seeded gameplay, rulebook-aligned invariants, and a tabletop map interface.

Live deployment: https://jmml.github.io/dr3/

## Fan Project & Credits

DR3 is an unofficial, non-commercial fan project, made out of love for *Divine Right* and the world of Minaria. All credit for the game belongs to the people who created it:

- **Game:** *Divine Right*, designed by Glenn Rahman and Kenneth Rahman. The 3rd Edition (2024) is published by [Pungo Games](https://www.worthingtonpublishing.com/pungo-games).
- **Map art:** the beautiful map of Minaria is by **Barry Beadman**, with Kenneth Rahman, David C. Sutherland III and David A. Trampier also credited as artists. Copyright Registration #1135321 2024 Barry Beadman.

Thank you all for such a wonderful game. If you enjoy playing here, please consider buying the board game and supporting its creators.

*Divine Right*, its artwork and its text belong to their respective owners, and nothing in this repository grants a licence to reuse them. This project isn't affiliated with or endorsed by the creators or publisher. If you are one of them and would like anything changed or removed, please [open an issue](https://github.com/jmmL/dr3/issues) and we'll gladly help.

## Playing

Start a new game to face one to five CPU opponents, each with a personality: aggressive, timid, strategist or friendly.

## Quick Start

```bash
nvm use
npm run bootstrap
npm run dev
```

## Verification Commands

```bash
npm run verify:base
npm run test:local:gate
npm run test:e2e
npm run test:soak
python3 scripts/validate_conformance_suite.py
```

Notes:
- Supported toolchain baseline: Node `24.x` (`.nvmrc`) and npm `11.x` (`package.json#engines`).
- `npm run verify:base` runs ESLint, Vitest with coverage thresholds, and TypeScript/Vite production build.
- `npm run test:local:gate` runs `verify:base` plus portable Chromium Playwright E2E tests.
- `npm run test:e2e` runs both `chromium` and `ios-safari` (WebKit) Playwright projects.
- `npm run test:soak` runs 250 seeded 2P–6P 20-round CPU games checking state invariants, action transitions, negative-action fuzzing, save/load round-trips, and `PlayerView` isolation.

## Documentation Index

- [docs/README.md](docs/README.md) — documentation map.
- [docs/architecture/app-architecture.md](docs/architecture/app-architecture.md) — module boundaries and runtime architecture.
- [docs/backlog.md](docs/backlog.md) — prioritized Basic Game implementation backlog (Epics 1–6).
- [docs/rulebook-coverage-matrix.md](docs/rulebook-coverage-matrix.md) — section-by-section DR3 rulebook verification matrix (Sections 1–31).
- [docs/refs/README.md](docs/refs/README.md) — canonical reference datasets and validation scripts.

## Repository Layout

- `src/engine/` — pure TypeScript game state, deterministic RNG, rules (`rules/`), hex map & audited edges (`map/`), reducer (`reduce.ts`), legal action enumeration (`legal.ts`), `PlayerView` masking (`view.ts`), global/transition invariants (`invariants.ts`), dev scenarios (`scenarios/`), and soak harness (`soak/`).
- `src/ai/` — `PlayerView`-bounded strategic CPU driver (`cpu-driver.ts`).
- `src/data/` — reference JSON loader (`load-refs.ts`).
- `src/persistence/` — versioned localStorage save/load, JSON import/export, undo history, and regression fixture export (`save-load.ts`).
- `src/ui/` — React tabletop map canvas + SVG overlay (`HexBoard`, `MapCanvasLayer`, `CounterChitLayer`, `MapAuditLayer`), camera/session hooks, and stage/inspector panels.
- `src/test/` — Playwright E2E tests (`e2e/`) and 250-game soak suite (`soak/`).
- `docs/` — architecture, backlog, rulebook coverage matrix, canonical reference datasets (`refs/`), and read-only conformance edge-case fixtures (`conformance/`).
- `scripts/` — conformance fixture validator (`validate_conformance_suite.py`) and JSON minifier (`minimize_json.py`).
- `.github/workflows/` — CI (`ci.yml`), conformance fixture validation (`conformance-validation.yml`), and GitHub Pages deployment (`deploy-pages.yml`).
