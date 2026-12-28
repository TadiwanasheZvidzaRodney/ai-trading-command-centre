// Offline Node 24 CLI: predeclared scenarios, independent historical ledgers, private report.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, statSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, URL } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import console from 'node:console';
import { barHeader, csv, validateBars } from './verify-atc001-research.mjs';
import { kinds } from './atc001-tick-simulation.mjs';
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

const [planPath, outputPath, ...directories] = process.argv.slice(2);
assert.ok(
  planPath && outputPath && directories.length,
  'Usage: node scripts/benchmark-atc001-research.mjs PLAN.json REPORT.json RUN_DIR [RUN_DIR...]',
);
assert.ok(!existsSync(outputPath), 'report already exists');
const small = (p) => {
  assert.ok(statSync(p).size <= 64 * 1024 * 1024, 'metadata exceeds size limit');
  return readFileSync(p, 'utf8');
};
const plan = validatePlan(JSON.parse(small(planPath)));
const header =
  'version,symbol,offset_minutes,offset_from,offset_until,tick_size,ticks,bars,events,failed,reason,export_ticks,terminal_build';
const runs = directories.map((directory, i) => {
  const dir = resolve(directory);
  const file = (n) => join(dir, 'ATC-Research-' + n + '.csv');
  const rows = csv(small(file('run')), header);
  assert.equal(rows.length, 1, 'incomplete run manifest');
  const [version, symbol, offset, from, until, tickSize] = rows[0];
  assert.equal(version, 'ATC-RESEARCH/1.1');
  const start = Number(from) - Number(offset) * 60,
    end = Number(until) - Number(offset) * 60;
  assert.ok(
    symbol && Number.isFinite(Number(tickSize)) && Number(tickSize) > 0,
    'invalid symbol/tick size',
  );
  return { id: i + 1, dir, file, symbol, tickSize: Number(tickSize), from: start, until: end };
});
assert.ok(
  runs.every((r) => r.symbol === runs[0].symbol && r.tickSize === runs[0].tickSize),
  'mixed symbols or price grids',
);
const schedule = windows(runs, plan.splitUtc);
assert.ok(
  runs.every((r) => schedule.blocks.some((b) => b.run.id === r.id)),
  'a supplied run is wholly excluded by embargo',
);
const baselineRuns = new Map();
const regimeBars = new Map();
const script = fileURLToPath(new URL('./simulate-atc001-research.mjs', import.meta.url));
const folder = mkdtempSync(join(tmpdir(), 'atc-benchmark-'));
const evaluations = [];
try {
  let seq = 0;
  for (const scenario of scenarios(plan.baseline)) {
    const groups = { train: [], holdout: [] };
    for (const b of schedule.blocks) {
      const config = {
        ...scenario.config,
        signalWindow: { fromUtc: b.fromUtc, untilUtc: b.untilUtc },
      };
      const cfg = join(folder, 'config-' + seq + '.json'),
        report = join(folder, 'report-' + seq + '.json');
      seq++;
      writeFileSync(cfg, JSON.stringify(config), { flag: 'wx', mode: 0o600 });
      const result = spawnSync(process.execPath, [script, b.run.dir, cfg, report], {
        encoding: 'utf8',
        timeout: 300000,
        maxBuffer: 1024 * 1024,
      });
      assert.ok(
        result.status === 0,
        'simulation failed: ' + (result.error?.message ?? result.stderr),
      );
      const r = JSON.parse(small(report));
      assert.equal(r.schema, 'ATC-TICK-SIMULATION/1');
      assert.equal(r.symbol, b.run.symbol);
      assert.equal(r.tickSize, b.run.tickSize);
      assert.equal(r.offsetFromBroker - r.offsetMinutes * 60, b.run.from);
      assert.equal(r.offsetUntilBroker - r.offsetMinutes * 60, b.run.until);
      assert.ok(
        Number.isSafeInteger(r.firstTickMs) &&
          Number.isSafeInteger(r.lastTickMs) &&
          r.firstTickMs >= b.run.from * 1000 &&
          r.lastTickMs < b.run.until * 1000 &&
          r.lastTickMs >= r.firstTickMs,
        'invalid observed bounds',
      );
      const evidence = {
        id: b.run.id,
        fromUtc: b.run.from,
        untilUtc: b.run.until,
        firstTickMs: r.firstTickMs,
        lastTickMs: r.lastTickMs,
        offsetMinutes: r.offsetMinutes,
        terminalBuild: r.terminalBuild,
        ticks: r.ticks,
        parity: r.parity,
        sourceHashes: r.sourceHashes,
      };
      const previous = baselineRuns.get(b.run.id);
      if (previous) assert.deepEqual(evidence, previous, 'source files changed between replays');
      else {
        assert.equal(scenario.id, 'baseline');
        baselineRuns.set(b.run.id, evidence);
        const raw = small(b.run.file('bars'));
        assert.equal(
          createHash('sha256').update(raw).digest('hex'),
          r.sourceHashes.bars,
          'bar file changed',
        );
        regimeBars.set(b.run.id, validateBars(csv(raw, barHeader)));
      }
      for (const row of r.results) {
        assert.ok(
          row.signalTime >= b.fromUtc && row.signalTime < b.untilUtc,
          'signal outside partition',
        );
        if (b.partition === 'train' && row.status === 'closed')
          assert.ok(row.exitTimeMs < plan.splitUtc * 1000, 'training exit crossed holdout');
        groups[b.partition].push({
          ...row,
          runId: b.run.id,
          regime: regimeAt(regimeBars.get(b.run.id), row.signalTime),
        });
      }
      rmSync(cfg);
      rmSync(report);
      console.log('Completed', scenario.id, b.partition, 'run', b.run.id);
    }
    evaluations.push({
      id: scenario.id,
      config: scenario.config,
      rows: groups,
      metrics: Object.fromEntries(
        Object.entries(groups).map(([key, rows]) => [key, breakdown(rows)]),
      ),
    });
  }
  const evidence = [...baselineRuns.values()].sort((a, b) => a.fromUtc - b.fromUtc);
  const coverage = {
    contiguous: schedule.contiguous,
    observedDays:
      (Math.max(...evidence.map((r) => r.lastTickMs)) -
        Math.min(...evidence.map((r) => r.firstTickMs))) /
      (1000 * DAY),
    declaredSpanDays: (evidence.at(-1).untilUtc - evidence[0].fromUtc) / DAY,
  };
  const baseline = evaluations[0];
  const horizons = schedule.horizons.map((h) => ({
    ...h,
    metrics: h.declaredRangeCovered
      ? Object.fromEntries(
          Object.entries(baseline.rows).map(([name, rows]) => [
            name,
            breakdown(rows.filter((r) => r.signalTime >= h.fromUtc && r.signalTime < h.untilUtc)),
          ]),
        )
      : null,
  }));
  const report = {
    schema: 'ATC-BENCHMARK/1',
    symbol: runs[0].symbol,
    tickSize: runs[0].tickSize,
    plan,
    embargoSeconds: EMBARGO,
    coverage,
    runs: evidence,
    partitions: schedule.blocks.map((b) => ({
      runId: b.run.id,
      partition: b.partition,
      fromUtc: b.fromUtc,
      untilUtc: b.untilUtc,
    })),
    horizons,
    evaluations,
    qualification: Object.fromEntries(
      kinds.map((k) => [k, screen(k, baseline.rows.train, baseline.rows.holdout, plan, coverage)]),
    ),
    limitations: [
      'Fixed, one-factor sensitivity grid; no parameter selection, optimization or promised returns.',
      'Only the frozen baseline can pass the research screen; all sensitivity variants are exploratory.',
      'Holdout is chronological and independently replayed, but previously viewed historical data is not a genuinely unseen prospective validation.',
      'Each run and partition resets independent strategy ledgers. Boundary positions are not stitched; unresolved outcomes are excluded from realized metrics and explicitly counted.',
      'Declared range coverage and first/last tick span do not certify uninterrupted real-tick history. Sessions use fixed UTC buckets, not DST-aware exchange hours.',
      'Regimes are descriptive, based only on 48 contiguous closed M5 candles; no future information or automatic strategy selection.',
      'Research screening is not evidence of tradability, live readiness or a recommendation to execute orders.',
    ],
  };
  writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log('Report saved:', outputPath);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
