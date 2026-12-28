// Node 24, offline: immutable tester evidence -> canonical parity -> tick simulation.
import { readFileSync, writeFileSync, createReadStream, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
import console from 'node:console';
import process from 'node:process';
import { barHeader, eventHeader, csv, compare, validateBars } from './verify-atc001-research.mjs';
import { simulate, validateConfig } from './atc001-tick-simulation.mjs';

const header =
  'version,symbol,offset_minutes,offset_from,offset_until,tick_size,ticks,bars,events,failed,reason,export_ticks,terminal_build';
const [directory, configFile, output] = process.argv.slice(2);
assert.ok(
  directory && configFile && output,
  'Usage: node scripts/simulate-atc001-research.mjs RUN_DIR CONFIG.json REPORT.json',
);
const path = (name) => join(resolve(directory), 'ATC-Research-' + name + '.csv');
const small = (p) => {
  assert.ok(statSync(p).size <= 64 * 1024 * 1024, 'input metadata exceeds size limit');
  return readFileSync(p, 'utf8');
};
const config = validateConfig(JSON.parse(small(configFile)));
const meta = csv(small(path('run')), header);
assert.equal(meta.length, 1, 'missing or incomplete run manifest');
const [
  version,
  symbol,
  offset,
  from,
  until,
  tickSize,
  tickCount,
  barCount,
  eventCount,
  failed,
  reason,
  exported,
  build,
] = meta[0];
assert.equal(version, 'ATC-RESEARCH/1.1');
assert.ok(
  symbol.length && failed === '0' && reason === '1' && exported === '1',
  'run not complete or tick export disabled',
);
const num = (v) => {
  assert.ok(v !== '' && Number.isFinite(Number(v)), 'bad metadata number');
  return Number(v);
};
assert.ok(Number.isSafeInteger(num(offset)) && Math.abs(num(offset)) <= 840);
assert.ok(
  Number.isSafeInteger(num(from)) && Number.isSafeInteger(num(until)) && num(until) > num(from),
);
assert.ok(Number.isSafeInteger(num(build)) && num(build) > 0);
const rawBars = csv(small(path('bars')), barHeader);
const bars = validateBars(rawBars);
assert.ok(bars.length >= 121, 'At least 121 closed bars required');
assert.equal(bars.length, num(barCount), 'bar count mismatch');
const rawEvents = csv(small(path('events')), eventHeader);
assert.equal(rawEvents.length, num(eventCount), 'event count mismatch');
const events = compare(bars, rawEvents.map((r) => r.join(',')).join('\n'));
const anchors = rawBars.map((row) => ({
  time: Number(row[0]),
  tickTimeMs: Number(row[5]),
  bid: Number(row[6]),
  ask: Number(row[7]),
  adjacent: row[8] === '1',
}));
const signals = events
  .filter((r) => r[2] === 'setup')
  .map((r) => ({ time: r[0], kind: r[1], floor: r[9], context: r[7] }));
const fromMs = (num(from) - num(offset) * 60) * 1000,
  untilMs = (num(until) - num(offset) * 60) * 1000;
assert.ok(
  anchors.every((a) => a.time * 1000 >= fromMs && a.tickTimeMs < untilMs),
  'bar outside manifest',
);
assert.ok(statSync(path('ticks')).size <= 1024 * 1024 * 1024, 'tick file exceeds size limit');
async function* ticks() {
  const reader = createInterface({
    input: createReadStream(path('ticks'), { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  let first = true;
  for await (const line of reader) {
    if (first) {
      assert.equal(line.replace(/^\uFEFF/, ''), 'time_msc,bid,ask');
      first = false;
      continue;
    }
    const row = line.split(',');
    assert.equal(row.length, 3, 'malformed tick');
    yield { timeMs: num(row[0]), bid: num(row[1]), ask: num(row[2]) };
  }
  assert.ok(!first, 'empty tick file');
}
async function fingerprint(p) {
  const h = createHash('sha256');
  for await (const bytes of createReadStream(p)) h.update(bytes);
  return h.digest('hex');
}
const result = await simulate({
  anchors,
  signals,
  ticks: ticks(),
  tickSize: num(tickSize),
  config,
  fromMs,
  untilMs,
  expectedTicks: num(tickCount),
});
const hashes = Object.fromEntries(
  await Promise.all(
    ['bars', 'events', 'ticks', 'run'].map(async (n) => [n, await fingerprint(path(n))]),
  ),
);
const report = {
  schema: 'ATC-TICK-SIMULATION/1',
  detector: 'ATC-001/1.0.0',
  symbol,
  terminalBuild: num(build),
  offsetMinutes: num(offset),
  offsetFromBroker: num(from),
  offsetUntilBroker: num(until),
  tickSize: num(tickSize),
  parity: { bars: bars.length, events: events.length },
  sourceHashes: hashes,
  config,
  limitations: [
    'Hypothetical fills only; not broker orders or account P&L.',
    'Calendar, UTC mapping, real-tick coverage and costs are supplied evidence, not independently certified by this script.',
    'Sessions are fixed UTC buckets; cumulative realized R is not mark-to-market equity.',
    'One independent hypothetical position per signal kind; do not combine ledgers as portfolio performance.',
  ],
  ...result,
};
writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
console.log(
  'Parity and anchor verification:',
  bars.length,
  'bars,',
  events.length,
  'audit events,',
  result.ticks,
  'ticks.',
);
console.log('Simulation mode:', config.mode, 'report:', output);
console.log(JSON.stringify(result.metrics, null, 2));
