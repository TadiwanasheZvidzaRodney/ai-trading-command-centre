// Collect bounded, redacted local evidence. Hash matching is not independent certification.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import console from 'node:console';
import { DAY, validateArchive, writeJson } from './atc001-archive.mjs';
import { validateRegistration } from './atc001-forward.mjs';
import { csv } from './verify-atc001-research.mjs';
import { verifyShadow } from './verify-atc-shadow.mjs';

const MAX_REPORT = 32 * 1024 * 1024;
const hash = (v) => createHash('sha256').update(v).digest('hex');
const bounded = (p, max = MAX_REPORT) => {
  assert.ok(statSync(p).size <= max, 'input too large');
  return readFileSync(p);
};
const iso = (n) => new Date(n).toISOString();
const h = /^[a-f0-9]{64}$/;
const count = (v) => Number.isSafeInteger(v) && v >= 0;
const kinds = ['breakout', 'retest', 'breakout20'];
const sourceNames = ['bars', 'events', 'run', 'ticks'];
export const BROKER_HEADER =
  'schema,utc_seconds,positions,pending_orders,reserved_margin,profit_available,profit_matches,margin_available,margin_within_free,synthetic_drills';
export function brokerReference(body, now) {
  const rows = csv(body.toString('utf8'), BROKER_HEADER);
  assert.equal(rows.length, 1, 'incomplete broker reference');
  const [
    schema,
    seconds,
    positions,
    orders,
    reserved,
    profit,
    matches,
    margin,
    affordable,
    drills,
  ] = rows[0];
  assert.equal(schema, 'ATC-BROKER-REFERENCE/1');
  for (const v of [seconds, positions, orders, drills])
    assert.ok(/^\d+$/.test(v) && count(Number(v)), 'invalid count');
  assert.ok(+seconds > 0 && +seconds * 1000 <= now && +drills <= 18);
  for (const v of [reserved, profit, matches, margin, affordable])
    assert.ok(v === '0' || v === '1', 'invalid boolean');
  assert.ok(matches === '0' || profit === '1');
  assert.ok(affordable === '0' || margin === '1');
  if (+positions || +orders || reserved === '1')
    assert.ok(profit === '0' && margin === '0', 'exposure blocks calculation');
  return {
    hash: hash(body),
    checkedAtUtc: iso(+seconds * 1000),
    positions: +positions,
    pendingOrders: +orders,
    reservedMargin: reserved === '1',
    profitAvailable: profit === '1',
    profitMatches: matches === '1',
    marginAvailable: margin === '1',
    marginWithinFree: affordable === '1',
    syntheticDrills: +drills,
    costsVerified: false,
  };
}
export async function collectQualification(
  { archivePath, benchmarkPath, registrationPath, archiveRoot, brokerPath, journals = [] },
  now = Date.now(),
) {
  const archiveBody = bounded(archivePath),
    benchmarkBody = bounded(benchmarkPath);
  const archive = JSON.parse(archiveBody),
    benchmark = JSON.parse(benchmarkBody);
  const reg = validateRegistration(JSON.parse(bounded(registrationPath, 65536)));
  assert.equal(archive.schema, 'ATC-ARCHIVE/1');
  assert.equal(benchmark.schema, 'ATC-BENCHMARK/1');
  assert.equal(archive.config.mode, benchmark.plan.baseline.mode);
  assert.ok(['exploratory', 'strict'].includes(archive.config.mode));
  assert.equal(archive.schedule.symbol, benchmark.symbol);
  const manifest = validateArchive(archiveRoot, archive.schedule);
  assert.equal(archive.chunks.length, manifest.length);
  assert.equal(benchmark.runs.length, manifest.length);
  let ticks = 0;
  for (let i = 0; i < manifest.length; i++) {
    const m = manifest[i],
      c = archive.chunks[i],
      b = benchmark.runs[i];
    assert.equal(c.fromBroker, m.fromBroker);
    assert.equal(c.untilBroker, m.untilBroker);
    assert.equal(c.ticks, m.ticks);
    assert.equal(c.bars, m.bars);
    assert.equal(c.events, m.events);
    assert.equal(b.ticks, c.ticks);
    assert.equal(b.fromUtc, m.fromBroker - archive.schedule.offsetMinutes * 60);
    assert.equal(b.untilUtc, m.untilBroker - archive.schedule.offsetMinutes * 60);
    assert.equal(b.firstTickMs, c.firstTickMs);
    assert.equal(b.lastTickMs, c.lastTickMs);
    assert.ok(count(c.firstTickMs) && count(c.lastTickMs) && c.lastTickMs >= c.firstTickMs);
    assert.ok(c.firstTickMs >= b.fromUtc * 1000 && c.lastTickMs < b.untilUtc * 1000);
    assert.deepEqual(Object.keys(c.sourceHashes).sort(), sourceNames);
    assert.deepEqual(b.sourceHashes, c.sourceHashes);
    for (const name of sourceNames) {
      const expected = c.sourceHashes[name];
      assert.ok(h.test(expected));
      const stream = createHash('sha256');
      for await (const block of createReadStream(
        join(m.directory, 'ATC-Research-' + name + '.csv'),
      ))
        stream.update(block);
      assert.equal(stream.digest('hex'), expected, 'source hash mismatch: chunk ' + i + ' ' + name);
    }
    ticks += c.ticks;
  }
  const observed = (archive.chunks.at(-1).lastTickMs - archive.chunks[0].firstTickMs) / 86400000;
  const declared = (archive.schedule.untilBroker - archive.schedule.fromBroker) / DAY;
  assert.ok(observed >= 0 && observed <= declared && count(ticks));
  const screening = Object.fromEntries(
    kinds.map((k) => {
      const status = benchmark.qualification?.[k]?.status;
      assert.ok(['not-qualified', 'candidate-for-review'].includes(status), 'invalid screening');
      return [k, status];
    }),
  );
  assert.ok(reg.registeredAtUtc * 1000 <= now);
  assert.ok(journals.length <= 64);
  const audit = journals.length
    ? verifyShadow(journals.map((p) => bounded(p, 16 * 1024 * 1024).toString('utf8')))
    : null;
  return {
    schema: 'ATC-QUALIFICATION/1',
    collectedAtUtc: iso(now),
    origin: 'local-unattested',
    readiness: 'not-qualified',
    executionAllowed: false,
    historical: {
      archiveHash: hash(archiveBody),
      benchmarkHash: hash(benchmarkBody),
      sourceHashesMatched: true,
      chunks: manifest.length,
      declaredDays: declared,
      observedSpanDays: observed,
      ticks,
      mode: archive.config.mode,
      evidenceIndependent: false,
      screening,
    },
    forward: {
      registrationDigest: reg.digest,
      registeredAtUtc: iso(reg.registeredAtUtc * 1000),
      startUtc: iso(reg.startUtc * 1000),
      endUtc: iso(reg.endUtc * 1000),
      state: now < reg.endUtc * 1000 ? 'pending' : 'evaluation-required',
      independentlyTimestamped: false,
    },
    broker: brokerPath ? brokerReference(bounded(brokerPath, 4096), now) : null,
    shadow: audit
      ? {
          files: audit.files,
          scans: audit.scans,
          candidates: audit.candidates,
          gaps: audit.gaps,
          halts: audit.halts,
          authenticated: false,
        }
      : null,
  };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [archivePath, benchmarkPath, registrationPath, archiveRoot, output, broker, ...journals] =
    process.argv.slice(2);
  assert.ok(
    output,
    'Usage: node scripts/collect-atc-qualification.mjs ARCHIVE.json BENCHMARK.json REGISTRATION.json ARCHIVE_DIR OUTPUT.json [BROKER.csv|-] [SHADOW.csv...]',
  );
  const result = await collectQualification({
    archivePath,
    benchmarkPath,
    registrationPath,
    archiveRoot,
    brokerPath: broker && broker !== '-' ? broker : undefined,
    journals,
  });
  writeJson(output, result);
  console.log('Collected local evidence; readiness remains not-qualified.');
}
