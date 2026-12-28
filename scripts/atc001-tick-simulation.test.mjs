import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulate, summarize } from './atc001-tick-simulation.mjs';

const t = 1800000000;
const m = t * 1000;
const config = {
  mode: 'strict',
  delayMs: 0,
  slippageTicks: 1,
  maxSpreadTicks: 3,
  maxGapMs: 60000,
  commissionPerOunce: 0.4,
  newsBlackoutMinutes: 30,
  costAssumptions: 'Synthetic costs for regression',
  offsetEvidence: 'synthetic known offset',
  tickEvidence: 'synthetic complete ticks',
  costEvidence: 'synthetic known costs',
  calendar: {
    complete: true,
    source: 'synthetic calendar fixture',
    startUtc: t - 10000,
    endUtc: t + 10000,
    events: [],
  },
};
const anchor = { time: t - 300, tickTimeMs: m, bid: 100, ask: 101, adjacent: true };
const signal = { time: t, kind: 'breakout', floor: 95, context: 'continuation' };
const tick = (offset, bid, ask = bid + 1) => ({ timeMs: m + offset, bid, ask });
const run = (ticks, opts = {}) =>
  simulate({
    anchors: [anchor],
    signals: [signal],
    ticks,
    tickSize: 1,
    config,
    fromMs: m - 300000,
    untilMs: m + 20000000,
    expectedTicks: ticks.length,
    ...opts,
  });

test('uses ask entry, bid exit, conservative target and commission once', async () => {
  const r = await run([tick(0, 100), tick(1000, 120)]);
  const x = r.results[0];
  assert.equal(x.entryPrice, 102);
  assert.equal(x.stopPrice, 94);
  assert.equal(x.targetPrice, 118);
  assert.equal(x.exitPrice, 117);
  assert.equal(x.reason, 'target');
  assert.equal(x.netR, 14.6 / 8);
  assert.equal(r.metrics.eligible.breakout.closed, 1);
});
test('adverse stop and same-millisecond ticks preserve event order', async () => {
  const x = (await run([tick(0, 100), tick(0, 90), tick(0, 150)])).results[0];
  assert.equal(x.reason, 'stop');
  assert.equal(x.exitPrice, 89);
  assert.ok(x.netR < -1);
});
test('delay uses next tick without backfilling; spread limit blocks entry', async () => {
  const r = await run([tick(0, 100), tick(500, 120), tick(1000, 105, 109)], {
    config: { ...config, delayMs: 1000 },
  });
  assert.equal(r.results[0].reason, 'spread limit');
  const x = (
    await run([tick(0, 100), tick(500, 120), tick(1000, 105), tick(2000, 140)], {
      config: { ...config, delayMs: 1000 },
    })
  ).results[0];
  assert.equal(x.entryTimeMs, m + 1000);
  assert.equal(x.entryPrice, 107);
});
test('gap and incomplete coverage never fabricate exits', async () => {
  assert.equal(
    (await run([tick(0, 100), tick(61000, 120)])).results[0].reason,
    'tick coverage gap',
  );
  assert.equal((await run([tick(0, 100)])).results[0].reason, 'end of tick coverage');
  const ticks = [
    tick(0, 100),
    ...Array.from({ length: 240 }, (_, i) => tick((i + 1) * 60000, 100)),
  ];
  const x = (await run(ticks)).results[0];
  assert.equal(x.reason, 'expiry');
  assert.equal(x.exitTimeMs, m + 48 * 300000);
});
test('strict unknown evidence blocks; exploratory results never become eligible', async () => {
  const c = { ...config, offsetEvidence: null, calendar: null };
  const ticks = [tick(0, 100), tick(1000, 120)];
  assert.equal((await run(ticks, { config: c })).results[0].reason, 'eligibility blocked');
  const r = await run(ticks, { config: { ...c, mode: 'exploratory' } });
  assert.equal(r.metrics.eligible.breakout.closed, 0);
  assert.equal(r.metrics.exploratory.breakout.closed, 1);
});
test('known USD high-impact window blocks even exploratory simulations', async () => {
  for (const d of [-1800, 1800]) {
    const c = {
      ...config,
      mode: 'exploratory',
      calendar: {
        ...config.calendar,
        events: [{ timeUtc: t + d, currency: 'USD', impact: 'high' }],
      },
    };
    assert.equal(
      (await run([tick(0, 100), tick(1000, 120)], { config: c })).results[0].reason,
      'eligibility blocked',
    );
  }
});
test('deduplicates same-kind setups and keeps benchmark separate', async () => {
  const r = await run([tick(0, 100), tick(1000, 120)], {
    signals: [signal, signal, { ...signal, kind: 'breakout20' }],
  });
  assert.equal(r.results[1].reason, 'duplicate signal kind/time');
  assert.equal(r.metrics.eligible.breakout20.closed, 1);
});
test('skips non-adjacent entry and rejects bad ticks, anchors, count and range', async () => {
  assert.equal(
    (await run([tick(0, 100)], { anchors: [{ ...anchor, adjacent: false }] })).results[0].reason,
    'non-adjacent entry tick',
  );
  await assert.rejects(run([tick(0, 100), tick(-1, 100)]), /tick order/);
  await assert.rejects(run([tick(1, 100)]), /missing first observed/);
  await assert.rejects(run([tick(0, 101)]), /anchor bid/);
  await assert.rejects(run([tick(0, 100)], { expectedTicks: 2 }), /count mismatch/);
  await assert.rejects(run([tick(0, 100, 99)]), /crossed tick/);
});
test('metrics are realized R in exit order, null when no evidence', () => {
  const rows = [-1, -1, 2].map((netR, sequence) => ({
    status: 'closed',
    netR,
    exitTimeMs: sequence,
    sequence,
  }));
  const r = summarize(rows);
  assert.equal(r.longestLosingStreak, 2);
  assert.equal(r.realizedDrawdownR, 2);
  assert.equal(r.expectancyR, 0);
  assert.equal(r.profitFactor, 1);
  assert.equal(summarize([]).expectancyR, null);
});

test('configurable stop and target respect broker tick grid; frozen defaults unchanged', async () => {
  const r = await run([tick(0, 100), tick(1000, 120)], {
    config: { ...config, stopBufferTicks: 3, targetR: 1.25 },
  });
  const row = r.results[0];
  assert.equal(row.stopPrice, 92);
  assert.equal(row.targetPrice, 115);
  assert.equal(row.exitPrice, 114);
  await assert.rejects(run([tick(0, 100)], { config: { ...config, targetR: 0 } }), /targetR/);
  await assert.rejects(
    run([tick(0, 100)], { config: { ...config, stopBufferTicks: 0 } }),
    /stopBufferTicks/,
  );
});

test('signal windows filter independent ledgers without bypassing tick validation', async () => {
  const ticks = [tick(0, 100), tick(1000, 120)];
  const c = { ...config, signalWindow: { fromUtc: t + 300, untilUtc: t + 600 } };
  const r = await run(ticks, { config: c });
  assert.equal(r.results.length, 0);
  assert.equal(r.firstTickMs, m);
  assert.equal(r.lastTickMs, m + 1000);
  await assert.rejects(run([tick(0, 101)], { config: c }), /anchor bid mismatch/);
  const included = await run(ticks, {
    config: { ...config, signalWindow: { fromUtc: t, untilUtc: t + 300 } },
  });
  assert.equal(included.results.length, 1);
});
