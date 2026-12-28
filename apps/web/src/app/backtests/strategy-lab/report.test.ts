import { describe, expect, it } from 'vitest';
import { SCENARIOS, parseReport, metrics, curve, coverage, screening } from './report';

const split = 1800000000,
  from = split - 40 * 86400,
  until = split + 40 * 86400;
function fixture() {
  const config = {
    mode: 'exploratory',
    delayMs: 250,
    slippageTicks: 1,
    maxSpreadTicks: 50,
    maxGapMs: 60000,
    commissionPerOunce: 0.05,
    newsBlackoutMinutes: 30,
    costAssumptions: 'Synthetic test assumptions',
    offsetEvidence: null,
    tickEvidence: null,
    costEvidence: null,
    calendar: null,
  };
  const row = (signalTime: number, sequence: number, netR: number) => ({
    runId: 1,
    sequence,
    kind: 'breakout',
    signalTime,
    session: '07–13 UTC',
    regime: 'up/normal-vol',
    status: 'closed',
    eligibility: ['historical UTC unverified'],
    reason: 'target',
    entryTimeMs: signalTime * 1000,
    exitTimeMs: signalTime * 1000 + 1000,
    netR,
  });
  const data = {
    schema: 'ATC-BENCHMARK/1',
    symbol: 'SYNTHETIC',
    tickSize: 0.01,
    plan: {
      splitUtc: split,
      baseline: config,
      thresholds: {
        minClosedPerPartition: 30,
        minObservedDays: 30,
        minProfitFactor: 1.2,
        maxDrawdownR: 10,
        maxUnresolvedFraction: 0.05,
      },
    },
    embargoSeconds: 14700,
    runs: [
      {
        id: 1,
        fromUtc: from,
        untilUtc: until,
        firstTickMs: from * 1000,
        lastTickMs: until * 1000 - 1,
        offsetMinutes: 0,
        terminalBuild: 1234,
        ticks: 1000,
        parity: { bars: 200, events: 10 },
        sourceHashes: {
          bars: 'a'.repeat(64),
          events: 'b'.repeat(64),
          ticks: 'c'.repeat(64),
          run: 'd'.repeat(64),
        },
      },
    ],
    partitions: [
      { runId: 1, partition: 'train', fromUtc: from, untilUtc: split - 14700 },
      { runId: 1, partition: 'holdout', fromUtc: split, untilUtc: until },
    ],
    evaluations: SCENARIOS.map((id) => ({
      id,
      config: { ...config, stopBufferTicks: 1, targetR: 2 },
      rows: {
        train: [row(from + 300, 0, 2), row(from + 600, 1, -1)],
        holdout: [row(split + 300, 0, -2)],
      },
    })),
    coverage: { observedDays: 9999 },
    qualification: { breakout: { status: 'passes-research-screen' } },
    metrics: { netR: 99999 },
  };
  return data;
}
const parse = (data: unknown) => parseReport(JSON.stringify(data));
describe('Strategy Lab local report boundary', () => {
  it('validates the version and recomputes outcomes instead of trusting aggregates', () => {
    const report = parse(fixture()),
      base = report.evaluations[0]!;
    expect(metrics(base.rows.train)).toMatchObject({
      closed: 2,
      netR: 1,
      drawdown: 1,
      expectancy: 0.5,
      profitFactor: 2,
    });
    expect(metrics(base.rows.holdout)).toMatchObject({ closed: 1, netR: -2, drawdown: 2 });
    expect(curve(base.rows.train)).toEqual([
      { index: 0, net: 0, drawdown: 0 },
      { index: 1, net: 2, drawdown: 0 },
      { index: 2, net: 1, drawdown: 1 },
    ]);
    expect(screening(report, 'breakout').passes).toBe(false);
    expect(coverage(report).horizons.map((h) => h.covered)).toEqual([true, false, false]);
    expect(coverage(report).observedDays).toBeLessThan(80);
  });
  it('keeps absent outcomes null rather than claiming zero R performance', () => {
    expect(metrics([])).toMatchObject({
      closed: 0,
      netR: null,
      drawdown: null,
      profitFactor: null,
    });
  });
  it('rejects duplicate scenarios, invalid timestamps and incorrect partition bounds', () => {
    const a = fixture();
    a.evaluations[1]!.id = 'baseline';
    expect(() => parse(a)).toThrow(/Invalid/);
    const b = fixture();
    b.evaluations[0]!.rows.train[0]!.signalTime = split + 300;
    expect(() => parse(b)).toThrow(/Invalid/);
    const c = fixture();
    c.partitions[0]!.untilUtc -= 300;
    expect(() => parse(c)).toThrow(/Invalid/);
    const d = fixture();
    d.evaluations[0]!.rows.train[0]!.exitTimeMs = split * 1000;
    expect(() => parse(d)).toThrow(/Invalid/);
  });
  it('rejects invalid closed outcomes, duplicate rows and changed baseline assumptions', () => {
    const a = fixture();
    a.evaluations[0]!.rows.train[0]!.netR = Infinity;
    expect(() => parse(a)).toThrow(/Invalid/);
    const b = fixture();
    b.evaluations[0]!.rows.train.push(b.evaluations[0]!.rows.train[0]!);
    expect(() => parse(b)).toThrow(/Invalid/);
    const c = fixture();
    c.evaluations[0]!.config.delayMs = 900;
    expect(() => parse(c)).toThrow(/Invalid/);
    const d = fixture();
    d.evaluations[0]!.rows.train[0]!.status = 'unresolved';
    expect(() => parse(d)).toThrow(/Invalid/);
  });
  it('rejects invalid JSON, unsupported schemas, and missing fields with a generic error', () => {
    expect(() => parseReport('{oops')).toThrow(/Invalid or unsupported/);
    expect(() => parse({ ...fixture(), schema: 'unknown' })).toThrow(/Invalid or unsupported/);
    expect(() => parse({ ...fixture(), runs: [] })).toThrow(/Invalid or unsupported/);
  });
});
