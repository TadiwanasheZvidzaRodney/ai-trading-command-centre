import { Buffer } from 'node:buffer';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DAY } from './atc001-archive.mjs';
import { register } from './atc001-forward.mjs';
import {
  collectQualification,
  brokerReference,
  BROKER_HEADER,
} from './collect-atc-qualification.mjs';
const hash = (v) => createHash('sha256').update(v).digest('hex');
const t0 = DAY * 20000;
const config = {
  mode: 'strict',
  delayMs: 250,
  slippageTicks: 1,
  maxSpreadTicks: 50,
  maxGapMs: 60000,
  commissionPerOunce: 0.05,
  newsBlackoutMinutes: 30,
  costAssumptions: 'Illustrative',
  offsetEvidence: null,
  tickEvidence: null,
  costEvidence: null,
  calendar: null,
};
function fixture(t) {
  const d = mkdtempSync(join(tmpdir(), 'atc-qualification-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const root = join(d, 'archive');
  mkdirSync(root);
  const schedule = {
    symbol: 'XAUUSD',
    offsetMinutes: 120,
    fromBroker: t0,
    untilBroker: t0 + 5 * DAY,
    chunkDays: 5,
  };
  const dir = join(root, 'chunk-' + t0);
  mkdirSync(dir);
  const files = {
    bars: 'fixture',
    events: 'fixture',
    ticks: 'fixture',
    run:
      'version,symbol,offset_minutes,offset_from,offset_until,tick_size,ticks,bars,events,failed,reason,export_ticks,terminal_build\n' +
      ['ATC-RESEARCH/1.1', 'XAUUSD', 120, t0, t0 + 5 * DAY, 0.01, 2, 121, 0, 0, 1, 1, 5500].join(
        ',',
      ) +
      '\n',
  };
  for (const [name, body] of Object.entries(files))
    writeFileSync(join(dir, 'ATC-Research-' + name + '.csv'), body);
  const sourceHashes = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, hash(v)]));
  const fromUtc = t0 - 7200,
    untilUtc = t0 + 5 * DAY - 7200;
  const c = {
    fromBroker: t0,
    untilBroker: t0 + 5 * DAY,
    ticks: 2,
    bars: 121,
    events: 0,
    firstTickMs: (fromUtc + 1) * 1000,
    lastTickMs: (untilUtc - 1) * 1000,
    sourceHashes,
  };
  const a = { schema: 'ATC-ARCHIVE/1', schedule, config: { mode: 'exploratory' }, chunks: [c] };
  const b = {
    schema: 'ATC-BENCHMARK/1',
    symbol: 'XAUUSD',
    plan: { baseline: { mode: 'exploratory' } },
    runs: [{ ...c, fromUtc, untilUtc }],
    qualification: Object.fromEntries(
      ['breakout', 'retest', 'breakout20'].map((k) => [k, { status: 'not-qualified' }]),
    ),
  };
  const reg = register(config, 120, t0 + 6 * DAY);
  const paths = {
    archivePath: join(d, 'a.json'),
    benchmarkPath: join(d, 'b.json'),
    registrationPath: join(d, 'r.json'),
    archiveRoot: root,
  };
  for (const [p, x] of [
    [paths.archivePath, a],
    [paths.benchmarkPath, b],
    [paths.registrationPath, reg],
  ])
    writeFileSync(p, JSON.stringify(x));
  return { paths, dir, now: (t0 + 7 * DAY) * 1000 };
}
test('collects only redacted, unverified research facts and rejects changed source', async (t) => {
  const f = fixture(t);
  const report = await collectQualification(f.paths, f.now);
  assert.equal(report.readiness, 'not-qualified');
  assert.equal(report.executionAllowed, false);
  assert.equal(report.historical.ticks, 2);
  assert.equal(report.forward.state, 'pending');
  assert.equal(report.broker, null);
  writeFileSync(join(f.dir, 'ATC-Research-ticks.csv'), 'tampered');
  await assert.rejects(collectQualification(f.paths, f.now), /source hash mismatch/);
});
test('rejects mutated prospective registration', async (t) => {
  const f = fixture(t);
  const reg = JSON.parse(readFileSync(f.paths.registrationPath));
  reg.startUtc++;
  writeFileSync(f.paths.registrationPath, JSON.stringify(reg));
  await assert.rejects(collectQualification(f.paths, f.now), /digest mismatch/);
});
test('broker reference validates no exposure, booleans and timestamp', () => {
  const row = 'ATC-BROKER-REFERENCE/1,1800000000,0,0,0,1,1,1,1,18';
  assert.equal(
    brokerReference(Buffer.from(BROKER_HEADER + '\n' + row + '\n'), 1800000001000).profitMatches,
    true,
  );
  assert.throws(
    () =>
      brokerReference(
        Buffer.from(BROKER_HEADER + '\n' + row.replace(',0,0,0,', ',1,0,0,') + '\n'),
        1800000001000,
      ),
    /exposure/,
  );
  assert.throws(() =>
    brokerReference(Buffer.from(BROKER_HEADER + '\n' + row + '\n'), 1799999999000),
  );
});
