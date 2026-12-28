import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY,
  EMBARGO,
  validatePlan,
  scenarios,
  windows,
  regimeAt,
  breakdown,
  screen,
} from './atc001-benchmark.mjs';

const t = 1800000000;
const config = {
  mode: 'strict',
  delayMs: 250,
  slippageTicks: 1,
  maxSpreadTicks: 50,
  maxGapMs: 60000,
  commissionPerOunce: 0.05,
  newsBlackoutMinutes: 30,
  costAssumptions: 'synthetic research costs',
  offsetEvidence: 'synthetic verified offset',
  tickEvidence: 'synthetic tick evidence',
  costEvidence: 'synthetic cost evidence',
  calendar: {
    complete: true,
    source: 'synthetic archived calendar',
    startUtc: t - 100 * DAY,
    endUtc: t + 100 * DAY,
    events: [],
  },
};
const plan = {
  splitUtc: t,
  baseline: config,
  thresholds: {
    minClosedPerPartition: 30,
    minObservedDays: 30,
    minProfitFactor: 1.2,
    maxDrawdownR: 10,
    maxUnresolvedFraction: 0.05,
  },
};
test('fixed grid preserves frozen baseline and strips evidence from every variant', () => {
  validatePlan(plan);
  const grid = scenarios(config);
  assert.equal(grid.length, 9);
  assert.equal(grid[0].config.mode, 'strict');
  assert.equal(grid[0].config.targetR, 2);
  assert.equal(grid[0].config.stopBufferTicks, 1);
  assert.ok(
    grid.slice(1).every((s) => s.config.mode === 'exploratory' && s.config.costEvidence === null),
  );
  assert.equal(grid.find((s) => s.id === 'target-3R').config.targetR, 3);
  assert.throws(() => validatePlan({ ...plan, baseline: { ...config, targetR: 3 } }), /baseline/);
  assert.throws(
    () => validatePlan({ ...plan, thresholds: { ...plan.thresholds, minClosedPerPartition: 1 } }),
    /minimum closed/,
  );
});

test('date split is chronological, embargoed, with explicit range coverage', () => {
  const runs = [
    { id: 1, from: t - 90 * DAY, until: t },
    { id: 2, from: t, until: t + 40 * DAY },
  ];
  const w = windows(runs, t);
  assert.equal(w.blocks.length, 2);
  assert.equal(w.blocks[0].untilUtc, t - EMBARGO);
  assert.equal(w.blocks[1].fromUtc, t);
  assert.equal(w.contiguous, true);
  assert.deepEqual(
    w.horizons.map((h) => h.declaredRangeCovered),
    [true, true, false],
  );
  const same = windows([{ id: 1, from: t - DAY, until: t + DAY }], t);
  assert.equal(same.blocks.length, 2);
  assert.equal(same.blocks[0].run.id, same.blocks[1].run.id);
  assert.throws(
    () =>
      windows(
        [
          { from: t - DAY, until: t + DAY },
          { from: t, until: t + 2 * DAY },
        ],
        t,
      ),
    /overlapping/,
  );
  const gapped = windows(
    [
      { from: t - 40 * DAY, until: t - 10 * DAY },
      { from: t, until: t + 5 * DAY },
    ],
    t,
  );
  assert.equal(gapped.contiguous, false);
  assert.equal(gapped.horizons[0].declaredRangeCovered, false);
});

test('regime only uses already closed contiguous bars; future spikes do not change classification', () => {
  const bars = Array.from({ length: 48 }, (_, i) => ({
    time: t - (48 - i) * 300,
    close: 100 + i,
    high: 101 + i,
    low: 99 + i,
  }));
  assert.equal(regimeAt(bars, t), 'up/normal-vol');
  assert.equal(
    regimeAt([...bars, { time: t, close: 10000, high: 10001, low: 0 }], t),
    'up/normal-vol',
  );
  assert.equal(regimeAt(bars.slice(1), t), 'unknown');
  assert.equal(
    regimeAt(
      bars.filter((_, i) => i !== 12),
      t,
    ),
    'unknown',
  );
  const volatile = bars.map((b, i) => (i < 24 ? b : { ...b, high: b.close + 3, low: b.close - 3 }));
  assert.equal(regimeAt(volatile, t), 'up/high-vol');
});

const rows = Array.from({ length: 30 }, (_, i) => ({
  kind: 'breakout',
  status: 'closed',
  netR: i % 3 === 0 ? -1 : 2,
  exitTimeMs: i + 1,
  sequence: i,
  session: '07–13 UTC',
  regime: 'up/normal-vol',
  eligibility: [],
}));
test('screen requires both partitions, independent evidence, resolved outcomes and observed span', () => {
  const good = { contiguous: true, observedDays: 90 };
  assert.equal(screen('breakout', rows, rows, plan, good).status, 'passes-research-screen');
  assert.equal(screen('breakout', rows, [], plan, good).status, 'not-qualified');
  assert.equal(
    screen('breakout', rows, rows, { ...plan, baseline: { ...config, mode: 'exploratory' } }, good)
      .status,
    'not-qualified',
  );
  assert.equal(
    screen('breakout', rows, rows, plan, { ...good, observedDays: 9 }).status,
    'not-qualified',
  );
  assert.equal(
    screen('breakout', rows, rows, plan, { ...good, contiguous: false }).status,
    'not-qualified',
  );
  assert.equal(
    screen(
      'breakout',
      rows,
      [
        ...rows,
        { kind: 'breakout', status: 'skipped', eligibility: ['calendar coverage unavailable'] },
      ],
      plan,
      good,
    ).status,
    'not-qualified',
  );
  assert.equal(
    screen(
      'breakout',
      rows,
      [
        ...rows,
        ...Array.from({ length: 4 }, () => ({
          kind: 'breakout',
          status: 'unresolved',
          eligibility: [],
        })),
      ],
      plan,
      good,
    ).status,
    'not-qualified',
  );
  const negative = rows.map((r) => ({ ...r, netR: -1 }));
  assert.equal(screen('breakout', rows, negative, plan, good).status, 'not-qualified');
});
test('breakdowns preserve independent strategies, unknown regimes and no-trade nulls', () => {
  const b = breakdown([...rows, { ...rows[0], kind: 'breakout20', regime: 'unknown' }]);
  assert.equal(b.overall.breakout.closed, 30);
  assert.equal(b.overall.breakout20.closed, 1);
  assert.equal(b.overall.retest.netR, null);
  assert.equal(b.sessions['07–13 UTC'].breakout.closed, 30);
  assert.equal(b.regimes.unknown.breakout20.closed, 1);
});
