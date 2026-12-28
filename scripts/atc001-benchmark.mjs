// Research-only evaluation. All thresholds are predeclared screening rules, not live readiness.
import assert from 'node:assert/strict';
import { kinds, summarize, validateConfig } from './atc001-tick-simulation.mjs';

export const DAY = 86400;
export const EMBARGO = 48 * 300 + 300;
const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const int = (n) => Number.isSafeInteger(n);
export function validatePlan(plan) {
  assert.ok(
    plan && int(plan.splitUtc) && plan.splitUtc > EMBARGO && plan.splitUtc % 300 === 0,
    'splitUtc must be a UTC M5 boundary',
  );
  validateConfig(plan.baseline);
  assert.ok(
    plan.baseline.signalWindow === undefined &&
      (plan.baseline.stopBufferTicks ?? 1) === 1 &&
      (plan.baseline.targetR ?? 2) === 2,
    'baseline must use the frozen stop and target, without a signal window',
  );
  const t = plan.thresholds;
  assert.ok(
    t && int(t.minClosedPerPartition) && t.minClosedPerPartition >= 30,
    'minimum closed trades must be at least 30 per partition',
  );
  assert.ok(
    int(t.minObservedDays) && t.minObservedDays >= 30,
    'minimum observed span must be at least 30 days',
  );
  assert.ok(finite(t.minProfitFactor) && t.minProfitFactor >= 1, 'minimum profit factor');
  assert.ok(finite(t.maxDrawdownR) && t.maxDrawdownR > 0, 'maximum realized drawdown');
  assert.ok(
    finite(t.maxUnresolvedFraction) &&
      t.maxUnresolvedFraction >= 0 &&
      t.maxUnresolvedFraction <= 0.1,
    'maximum unresolved fraction',
  );
  return plan;
}

// One factor at a time. Hypothetical costs/parameters can never inherit verified cost evidence.
export function scenarios(baseline) {
  const b = { ...baseline, stopBufferTicks: 1, targetR: 2 };
  const variants = [
    ['spread-tight', { maxSpreadTicks: Math.max(1, Math.floor(b.maxSpreadTicks / 2)) }],
    ['spread-wide', { maxSpreadTicks: Math.min(100000, b.maxSpreadTicks * 2) }],
    ['slippage-stress', { slippageTicks: Math.min(10000, b.slippageTicks + 2) }],
    ['commission-stress', { commissionPerOunce: b.commissionPerOunce * 2 + 0.05 }],
    ['latency-stress', { delayMs: Math.min(299999, b.delayMs + 750) }],
    ['stop-buffer-wide', { stopBufferTicks: 3 }],
    ['target-1R', { targetR: 1 }],
    ['target-3R', { targetR: 3 }],
  ];
  return [
    { id: 'baseline', config: b },
    ...variants.map(([id, patch]) => {
      const config = {
        ...b,
        ...patch,
        mode: 'exploratory',
        costEvidence: null,
        costAssumptions: 'Hypothetical one-factor sensitivity; ' + b.costAssumptions,
      };
      validateConfig(config);
      return { id, config };
    }),
  ];
}

// Manifest bounds are declared research windows, not independently certified tick coverage.
export function windows(runs, splitUtc) {
  assert.ok(runs.length > 0 && runs.length <= 64, 'one to 64 runs required');
  const ordered = [...runs].sort((a, b) => a.from - b.from);
  for (let i = 0; i < ordered.length; i++) {
    const r = ordered[i];
    assert.ok(int(r.from) && int(r.until) && r.from > 0 && r.until > r.from, 'invalid run range');
    if (i) assert.ok(r.from >= ordered[i - 1].until, 'overlapping historical ranges');
  }
  assert.ok(
    ordered[0].from < splitUtc - EMBARGO && splitUtc < ordered.at(-1).until,
    'split must leave train and holdout windows',
  );
  const blocks = ordered.flatMap((r) => {
    const trainEnd = Math.min(r.until, splitUtc - EMBARGO);
    const testStart = Math.max(r.from, splitUtc);
    return [
      ...(r.from < trainEnd
        ? [{ run: r, partition: 'train', fromUtc: r.from, untilUtc: trainEnd }]
        : []),
      ...(testStart < r.until
        ? [{ run: r, partition: 'holdout', fromUtc: testStart, untilUtc: r.until }]
        : []),
    ];
  });
  assert.ok(
    blocks.some((b) => b.partition === 'train') && blocks.some((b) => b.partition === 'holdout'),
    'both partitions must contain a run',
  );
  const last = ordered.at(-1).until;
  const horizons = [30, 90, 180].map((days) => {
    const start = last - days * DAY;
    let cursor = start;
    for (const r of ordered) {
      if (r.until <= cursor) continue;
      if (r.from > cursor) break;
      cursor = r.until;
      if (cursor >= last) break;
    }
    return { days, fromUtc: start, untilUtc: last, declaredRangeCovered: cursor >= last };
  });
  return {
    blocks,
    horizons,
    contiguous: ordered.every((r, i) => !i || r.from === ordered[i - 1].until),
  };
}

// Only candles closed by confirmation time are observable; fail closed on gaps/warmup.
export function regimeAt(bars, signalTime) {
  let lo = 0,
    hi = bars.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (bars[mid].time + 300 <= signalTime) lo = mid + 1;
    else hi = mid;
  }
  const sample = bars.slice(Math.max(0, lo - 48), lo);
  if (
    sample.length !== 48 ||
    sample.at(-1).time + 300 !== signalTime ||
    sample.some((b, i) => i > 0 && b.time !== sample[i - 1].time + 300)
  )
    return 'unknown';
  const prior = sample.slice(0, 24),
    recent = sample.slice(24);
  const path = recent.reduce(
    (sum, b, i) => sum + (i ? Math.abs(b.close - recent[i - 1].close) : 0),
    0,
  );
  const move = recent.at(-1).close - recent[0].close;
  const efficiency = path ? Math.abs(move) / path : 0;
  const trend = efficiency >= 0.35 ? (move > 0 ? 'up' : 'down') : 'range';
  const range = (xs) => xs.reduce((sum, b) => sum + b.high - b.low, 0);
  const old = range(prior);
  if (!(old > 0)) return 'unknown';
  const relative = range(recent) / old;
  return trend + '/' + (relative > 1.5 ? 'high-vol' : relative < 0.67 ? 'low-vol' : 'normal-vol');
}
const groupKinds = (rows) =>
  Object.fromEntries(kinds.map((k) => [k, summarize(rows.filter((r) => r.kind === k))]));
export function breakdown(rows) {
  const group = (key) =>
    Object.fromEntries(
      [...new Set(rows.map((r) => r[key]))]
        .sort()
        .map((k) => [k, groupKinds(rows.filter((r) => r[key] === k))]),
    );
  return { overall: groupKinds(rows), sessions: group('session'), regimes: group('regime') };
}
export function screen(kind, train, holdout, plan, coverage) {
  const reasons = [];
  const thresholds = plan.thresholds;
  if (plan.baseline.mode !== 'strict') reasons.push('baseline is exploratory');
  if (
    !plan.baseline.offsetEvidence ||
    !plan.baseline.tickEvidence ||
    !plan.baseline.costEvidence ||
    !plan.baseline.calendar
  )
    reasons.push('independent evidence missing');
  if (!coverage.contiguous || coverage.observedDays < thresholds.minObservedDays)
    reasons.push('insufficient contiguous historical span');
  for (const [name, all] of [
    ['train', train],
    ['holdout', holdout],
  ]) {
    const rows = all.filter((r) => r.kind === kind);
    if (rows.some((r) => r.eligibility.some((e) => e !== 'USD news blackout')))
      reasons.push(name + ': unverified eligibility');
    const qualified = rows.filter((r) => r.eligibility.length === 0);
    const m = summarize(qualified);
    if (m.closed < thresholds.minClosedPerPartition)
      reasons.push(name + ': insufficient closed trades');
    if (!(m.expectancyR > 0)) reasons.push(name + ': no positive expectancy');
    if (m.profitFactor === null || m.profitFactor < thresholds.minProfitFactor)
      reasons.push(name + ': profit factor below threshold or undefined');
    if (m.realizedDrawdownR === null || m.realizedDrawdownR > thresholds.maxDrawdownR)
      reasons.push(name + ': drawdown exceeds threshold or undefined');
    if (!m.closed || m.unresolved / (m.closed + m.unresolved) > thresholds.maxUnresolvedFraction)
      reasons.push(name + ': unresolved fraction exceeds threshold or undefined');
  }
  return { status: reasons.length ? 'not-qualified' : 'passes-research-screen', reasons };
}
