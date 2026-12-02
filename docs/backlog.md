# DR3 — Implementation & Polish Backlog

Living backlog for the `codex/v2-clean-rebuild` pure-TypeScript implementation of **Divine Right (3rd Edition — Basic Game)**, grounded in `docs/refs/DR3_Rulebook.pdf`.

---

## Epic 1 — Map Viewport, Display, Pan/Zoom & Tabletop UX Redesign

- [x] **Smooth Pan & Zoom Map Canvas**
  - Zoom-to-cursor mouse wheel zoom (instead of scaling only around viewport center).
  - Smooth free panning at all zoom levels (including 100%) with sensible overscroll bounds so the map never gets lost off-screen.
  - Touch pinch-to-zoom and single-finger pan for tablet/mobile browsers.
  - Keyboard shortcuts (`+` / `-` zoom, `0` fit-to-screen, `G` grid toggle, arrow keys to pan) and a `"Center"` active-stack button.
  - Floating bottom-left segmented map controls overlay so the map fills the full canvas without an extra toolbar row stealing height.
- [x] **Layout & Responsiveness Redesign**
  - Compact `44px` single-row top HUD bar (Round, Active Player, Stage Stepper, Undo, Save/Load/Import/Export/New Game menu, Drawer toggle) to maximize vertical board space.
  - Collapsible 3-tab right-hand drawer (`Inspect`, `Realms`, `Chronicle`) with pinned active step card so desktop/laptop viewports dedicate ~75–80% of the screen to Minaria.
  - Clean mobile/tablet responsive layout (map pinned at top + collapsible bottom drawer instead of awkward vertical scroll stacking).
  - Upgraded tabletop visual design: restrained flat matte neutral charcoal chrome harmonizing with the printed Minaria map, geometric SVG iconography (zero Unicode emojis), crisp panel hierarchy, and clear active-turn feedback.
- [x] **Enhanced Board & Counter Legibility**
  - Hover path-preview polyline during Step E Movement showing the exact step-by-step hex route and dynamic terrain/cost/stop tooltip.
  - Distinct die-cut cardboard counter chits differentiating Friendly Home, Friendly Ally (dashed inner frame), Mercenary (corner diamond), and Enemy stacks (plus contrast-aware silhouettes and stack-depth cards).
  - Subtle on-map overlays for active sieges (dashed crimson ring), plundered castles (`RAZED` tag), and embarked fleet cargo indicators (`+N` badge).
  - Filterable Chronicle log (All / Combat / Diplomacy / Events) with inline rulebook citations.

---

## Epic 2 — Rules Confidence & Verification Tooling

- [x] **Visual Map Edge & Terrain Audit Overlay (Dev Mode)**
  - Toggleable overlay on `HexBoard` drawing red bars on every blocked all-sea/all-lake hexside, blue bars on every major-river crossing, and terrain/kingdom labels directly over `minaria-map-hires.jpg`.
  - Visually audit every bay, peninsula, island, lake, and river mouth across all 1,070 hexes against the printed map.
- [x] **Glass-Box Rules Math in UI**
  - Show explicit modifier breakdowns before and after actions:
    - Movement: step-by-step terrain costs, Leader Movement Bonus, Home Country Bonus, mountain stop flags.
    - Diplomacy: card bonus + personality modifier − diplomatic penalty vs. `6+` / `7+` threshold.
    - Combat & Siege: strength ratio formula, mountain pass `2×`, mountain `+1`, personality combat bonuses, and die rolls.
- [x] **Rulebook Coverage Matrix (`DR3_Rulebook.pdf` → Vitest)**
  - Maintain a section-by-section checklist (Sections 1–31) linking each Basic Game rule directly to executable `applyAction` Vitest scenarios (using `docs/conformance/` strictly as a read-only edge-case checklist).
- [x] **Expanded Global Invariants & 250-Game Soak Telemetry**
  - Extend `src/engine/invariants.ts` to assert end-of-movement allied stacking legality, `0 ≤ movementRemaining ≤ movementAllowance`, active siege validity, causal VP accounting, and per-action transition invariants (`validateActionTransition`).
  - Add `npm run test:soak` running 250 seeded 2P–6P 20-round CPU games across all 11 home kingdoms, reporting telemetry (moves, fleet moves, major-river crossings, activations, deactivations, battles, retreats, sieges, plunders, monarch deaths, VP distribution) and asserting 0 illegal actions, 0 stalls, 0 invariant/transition violations, and zero failures under negative-action fuzzing, mid-game save/load round-trips, and `PlayerView` isolation checks.
- [x] **Dev Scenario Picker & Export-as-Regression-Test**
  - One-click test scenarios (*Mountain Pass Ambush*, *Castle Siege*, *Amphibious Landing*, *Treacherous Diplomacy*, *Zorn Setup*) to playtest rare interactions immediately.
  - Keep deterministic JSON save exports compatible with Vitest fixtures so any playtest bug becomes a permanent regression test.

---

## Epic 3 — Tighten Existing Partial Rules & Edge Cases

- [x] **Audited Blocked Coastal Hexside Table (`Rule 19.8.4`)**
  - Locked down visually-audited hexside tables in `src/engine/map/audited-edges.ts` (`66` all-sea/all-lake blocked water hexsides, `32` all-land fleet-blocked coastal hexsides, `21` major-river crossing hexsides) enforced uniformly across movement, pathfinding, combat declarations, retreats, advances, siege Zone of Siege, diplomacy relocation, CPU, and UI, plus Bartertown/Freeport non-castle port recognition (`Rule 20.3.1`).
- [ ] **Combat Completeness & Retreat Edge Cases (`Rule 25`)**
  - Enforce Rule `25.12.1` in `closeAttackDeclarations` (if any combat unit in a hex attacks, all eligible combat units in that hex must be assigned to an attack).
  - Implement allied unit displacement on retreat (`25.2.6`–`25.2.8`, forbidding place-swapping).
  - Allow defenders outside their own castle to retreat *inside* the same castle hex (`17.4.4`).
  - Support partial mixed-stack retreat (`25.2.3`: if humans fail `4+`, non-humans in the same stack may still roll `3+`).
- [ ] **Leader-Assisted Movement Refinement (`Rule 26.3`)**
  - Allow a leader-assisted stack to move in multiple hops within the same movement phase while still stacked together (preventing only *independent* army movement after using leader bonus).
  - Let mercenaries moving with a monarch inherit the monarch's home-country terrain bonus (`26.3.2`).
- [ ] **Diplomacy Edge Cases (`Rules 12, 14`)**
  - **Incompetent (#10):** Mobilize up to 2 additional reserve regulars per turn after initial activation until full.
  - **Deactivation Grace Period (`12.6.5`):** Grant 1 movement phase to exit a newly deactivated ally's territory before applying the `-1` diplomatic penalty.
  - **Ambassador Return Blocked (`12.1.5`):** Handle royal castle enemy-occupied/besieged return fallback.

---

## Epic 4 — Complete Remaining Basic Game Rules

- [ ] **Sea Transport UI & CPU Planning (`Rule 22`)**
  - Wire Embark / Debark buttons and fleet cargo manifests in the UI (`embarkCounter` / `debarkCounter` already work in the engine).
  - Teach the CPU to embark armies and execute amphibious landings.
- [ ] **Lone Leader Passage Fate Rolls (`Rules 26.5–26.6`)**
  - Trigger mandatory Leader Fate die rolls (max 1 per enemy movement phase) when a lone monarch passes through enemies or enemy combat units enter/pass through a lone monarch's hex.
- [ ] **Leader Adrift at Sea & Isle of Fright (`Rule 27`)**
  - On fleet destruction carrying a monarch, roll Leader Fate; surviving uncaptured monarchs become `castaway` on the Isle of Fright (`-1` combat/siege penalty to their forces) until rescued by a friendly fleet.
- [ ] **Full Siege Interactions (`Rules 15.4, 17.6–17.8, 17.12`)**
  - Siege Sorties (besieged garrison attacking out in Step D or Step F to break out through a Zone of Siege).
  - Siege Relief 2-hex advance exception (`17.12.1` / `25.13.4`).
  - Neutral Castle Siege instant activation (`15.4`: neutral kingdom immediately joins a random opponent's alliance).
  - Post-siege Advance choice into plundered castle (`17.8.4.6`).
  - Continuous siege validity re-evaluation after every move, retreat, casualty, or deactivation.
- [ ] **Forced Peace & Prisoner Lifecycle (`Rules 17.13, 28.3–28.5`)**
  - Forced Peace rolls (`5–6`, or `6` if contested) via occupied enemy royal castle or captured enemy-allied monarch.
  - Prisoner execution during diplomacy (with permanent diplomatic penalty), no-castle capture choice (execute vs. free), and automatic prisoner release when prison castle falls or captor deactivates.
- [ ] **Storm Shelter & Mercenary Pool Depletion (`Rules 8.3.9, 20.2.4, 20.3.3`)**
  - Exempt fleets sheltered in friendly castle-ports (unlimited) and non-castle ports (1 fleet) from `Storms` (Roll 3).
  - Allow stealing a mercenary from another player when the mercenary reserve pool is empty.
- [ ] **Optional Player Re-Entry After Elimination (`Rule 28.2.7`)**
  - Game option (off by default): unanimous approval prompt, VP reset, random assignment from available non-confused kingdoms.

---

## Epic 5 — CPU Strength & Release Polish

- [ ] **Strategic CPU Upgrades**
  - Deliberate castle-surrounding logic to assemble legal 3-requirement sieges (including port fleets).
  - Multi-hex combined attack planning and monarch-protection evaluation.
  - Offload CPU evaluation to a Web Worker with thinking indicator and cancellation on load/new-game.
- [ ] **Accessibility & Release Gate**
  - Full keyboard navigation, ARIA labels, and colorblind-safe faction/unit badges.
  - Cross-browser verification (Chromium, WebKit/iOS Safari, Firefox) and CI-gated GitHub Pages deployment.

---

## Epic 6 — Post-Basic Game (Icebox)

- [ ] **Advanced Game Rules:** Special Mercenaries, Barbarian recruitment, Magic Devices, Eaters of Wisdom / Usurper / Black Hand, Scenic Hex restrictions.
- [ ] **Online Multiplayer:** Thin WebSocket / serverless room adapter wrapping the pure `applyAction` reducer and `getPlayerView` boundary.
