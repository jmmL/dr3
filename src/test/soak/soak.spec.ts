import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog } from '@/data/load-refs';
import { formatSoakReport, runSoakSuite } from '@/engine/soak/run-soak';

describe('DR3 250-Game Multi-Player CPU Soak & Fuzz Telemetry', () => {
  it('completes 250 seeded 2P–6P 20-round games with zero illegal actions, stalls, invariant violations, or fuzz/save/view failures', () => {
    const catalog = loadReferenceCatalog();
    const report = runSoakSuite(
      {
        gamesByPlayerCount: {
          2: 100,
          3: 40,
          4: 40,
          5: 30,
          6: 40,
        },
        seedPrefix: 'epic2-soak-250',
        enableNegativeFuzz: true,
        enableSaveLoadChecks: true,
        enableViewIsolationChecks: true,
      },
      catalog,
    );

    console.info(`\n${formatSoakReport(report)}\n`);

    expect(report.failures).toEqual([]);
    expect(report.totalGames).toBe(250);
    expect(report.completedGames).toBe(250);
    expect(report.factionsPlayed).toHaveLength(11);
    expect(report.illegalActions).toBe(0);
    expect(report.stalls).toBe(0);
    expect(report.invariantViolations).toBe(0);
    expect(report.transitionViolations).toBe(0);
    expect(report.negativeFuzzChecks).toBeGreaterThan(500);
    expect(report.negativeFuzzFailures).toBe(0);
    expect(report.saveLoadChecks).toBeGreaterThan(200);
    expect(report.saveLoadFailures).toBe(0);
    expect(report.viewIsolationChecks).toBeGreaterThan(300);
    expect(report.viewIsolationFailures).toBe(0);
    expect(report.activations).toBeGreaterThan(0);
    expect(report.battles).toBeGreaterThan(0);
  }, 300_000);
});
