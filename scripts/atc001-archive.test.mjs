import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DAY, validateArchive, validateSchedule } from './atc001-archive.mjs';
import { register, validateRegistration, evaluate, screen } from './atc001-forward.mjs';
import { kinds } from './atc001-tick-simulation.mjs';

const header =
  'version,symbol,offset_minutes,offset_from,offset_until,tick_size,ticks,bars,events,failed,reason,export_ticks,terminal_build';
const schedule = {
  symbol: 'XAUUSD',
  offsetMinutes: 120,
  fromBroker: DAY * 20000,
  untilBroker: DAY * 20020,
  chunkDays: 10,
};
const setup = (t) => {
  const root = mkdtempSync(join(tmpdir(), 'atc-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (let from = schedule.fromBroker; from < schedule.untilBroker; from += 10 * DAY) {
    const dir = join(root, 'chunk-' + from);
    mkdirSync(dir);
    for (const n of ['ticks', 'bars', 'events'])
      writeFileSync(join(dir, 'ATC-Research-' + n + '.csv'), 'fixture');
    writeFileSync(
      join(dir, 'ATC-Research-run.csv'),
      header +
        '\n' +
        [
          'ATC-RESEARCH/1.1',
          'XAUUSD',
          120,
          from,
          from + 10 * DAY,
          0.01,
          3000,
          200,
          3,
          0,
          1,
          1,
          5500,
        ].join(',') +
        '\n',
    );
  }
  return root;
};
test('exact schedule accepted, missing and unexpected chunks rejected', (t) => {
  const root = setup(t);
  assert.equal(validateArchive(root, schedule).length, 2);
  mkdirSync(join(root, 'extra'));
  assert.throws(() => validateArchive(root, schedule), /unexpected/);
  rmSync(join(root, 'extra'), { recursive: true });
  rmSync(join(root, 'chunk-' + schedule.fromBroker), { recursive: true });
  assert.throws(() => validateArchive(root, schedule), /missing/);
});
test('failed chunk and wrong manifest dates rejected', (t) => {
  const root = setup(t),
    p = join(root, 'chunk-' + schedule.fromBroker, 'ATC-Research-run.csv');
  const old = readFileSync(p, 'utf8');
  writeFileSync(p, old.replace(',3,0,1,1,', ',3,1,1,1,'));
  assert.throws(() => validateArchive(root, schedule), /unsuccessful/);
  writeFileSync(p, old.replace(String(schedule.fromBroker), String(schedule.fromBroker - 1)));
  assert.throws(() => validateArchive(root, schedule));
});
test('schedule bounded to midnight and 180 days', () => {
  assert.throws(() => validateSchedule({ ...schedule, fromBroker: schedule.fromBroker + 1 }));
  assert.throws(() =>
    validateSchedule({ ...schedule, untilBroker: schedule.fromBroker + 181 * DAY }),
  );
});
const config = {
  mode: 'strict',
  delayMs: 250,
  slippageTicks: 1,
  maxSpreadTicks: 50,
  maxGapMs: 60000,
  commissionPerOunce: 0.05,
  newsBlackoutMinutes: 30,
  costAssumptions: 'Illustrative costs only',
  offsetEvidence: null,
  tickEvidence: null,
  costEvidence: null,
  calendar: null,
};
test('forward starts strictly after registration, freezes 30 days and rejects mutations', () => {
  const reg = register(config, 120, DAY * 20000);
  assert.ok(reg.startUtc > reg.registeredAtUtc);
  assert.equal(reg.endUtc - reg.startUtc, 30 * DAY);
  assert.equal(validateRegistration(reg).digest, reg.digest);
  assert.throws(
    () => validateRegistration({ ...reg, config: { ...config, delayMs: 0 } }),
    /digest/,
  );
  assert.throws(() => register({ ...config, mode: 'exploratory' }, 120), /strict/);
  assert.throws(() => register({ ...config, tickEvidence: 'claimed evidence' }, 120), /prefilled/);
});
test('no evaluation before end, no changing frozen assumptions after end', () => {
  const reg = register(config, 120, DAY * 20000);
  assert.equal(evaluate(reg, reg.endUtc - 1, 'missing', {}).status, 'pending');
  assert.throws(() => evaluate(reg, reg.endUtc, 'missing', { delayMs: 0 }), /frozen/);
  assert.throws(() => evaluate(reg, reg.endUtc, 'missing', {}), /missing/);
});
test('screen fails zero sample, negative expectancy, weak PF, high drawdown and unresolved', () => {
  const good = {
    closed: 40,
    opportunities: 40,
    unresolved: 0,
    profitFactor: 1.5,
    expectancyR: 0.2,
    realizedDrawdownR: 5,
  };
  const group = (x) => Object.fromEntries(kinds.map((k) => [k, x]));
  assert.equal(screen(group(good), group(good), true).breakout.status, 'candidate-for-review');
  assert.equal(screen(group(good)).breakout.status, 'not-qualified');
  for (const patch of [
    { closed: 0 },
    { profitFactor: 1 },
    { expectancyR: -0.1 },
    { realizedDrawdownR: 11 },
    { unresolved: 3 },
  ]) {
    assert.equal(
      screen(group({ ...good, ...patch }), group({ ...good, ...patch }), true).breakout.status,
      'not-qualified',
    );
  }
});
