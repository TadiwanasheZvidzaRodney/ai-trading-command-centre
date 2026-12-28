// Node 24: compare rolling MQL5 detector output with the canonical API implementation.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import console from 'node:console';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { scan } from '../apps/api/src/mt5/atc001.ts';

export const eventHeader =
  'time,kind,reason,left,right,confirmed,origin,context,rim,floor,depth,band';
export const barHeader = 'time,open,high,low,close,tick_time_msc,bid,ask,adjacent';
export function csv(text, header) {
  const [actual, ...lines] = text
    .replace(/^\uFEFF/, '')
    .trimEnd()
    .split(/\r?\n/);
  assert.equal(actual, header, 'unexpected export header');
  return lines.map((line) => {
    const fields = line.split(',');
    assert.equal(fields.length, header.split(',').length, 'malformed export row');
    return fields;
  });
}
export function expected(bars) {
  return bars.flatMap((b, i) =>
    scan(bars.slice(Math.max(0, i - 120), i + 1))
      .filter((e) => e.time === b.time + 300)
      .map((e) => [
        e.time,
        e.kind,
        e.reason,
        e.left ?? 0,
        e.right ?? 0,
        e.confirmed ?? 0,
        e.origin ?? 0,
        e.context,
        e.rim,
        e.floor,
        e.retracement ?? -1,
        (e.band ?? '').replaceAll('–', '-'),
      ]),
  );
}
export function compare(bars, raw) {
  const want = expected(bars);
  const got = csv(eventHeader + '\n' + raw.trimEnd(), eventHeader);
  assert.equal(got.length, want.length, 'audit event count mismatch');
  for (let i = 0; i < want.length; i++) {
    for (let k = 0; k < want[i].length; k++) {
      const e = want[i][k],
        a = got[i][k];
      const message = 'row ' + (i + 1) + ' field ' + eventHeader.split(',')[k];
      if (typeof e === 'number') {
        assert.ok(a !== '' && Number.isFinite(Number(a)), message);
        const tolerance = [8, 9, 10].includes(k) ? 1e-9 : 0;
        assert.ok(Math.abs(Number(a) - e) <= tolerance, message + ': ' + a + ' != ' + e);
      } else assert.equal(a, e, message);
    }
  }
  return want;
}

export function validateBars(rows) {
  return rows.map((row, i) => {
    assert.ok(
      row.every((v) => v !== '' && Number.isFinite(Number(v))),
      'non-numeric bar',
    );
    const [time, open, high, low, close, tick, bid, ask, adjacent] = row.map(Number);
    assert.ok(Number.isSafeInteger(time) && time > 0 && time % 300 === 0);
    assert.ok(i === 0 || time > Number(rows[i - 1][0]), 'bar order/duplicate');
    assert.ok(low > 0 && low <= Math.min(open, close) && high >= Math.max(open, close));
    assert.ok(Number.isSafeInteger(tick) && tick >= (time + 300) * 1000);
    assert.ok(bid > 0 && ask >= bid && [0, 1].includes(adjacent));
    return { time, open, high, low, close };
  });
}
export function fixture() {
  const prices = [
    ...Array(130).fill(95),
    97,
    99,
    97,
    95,
    93,
    92,
    91,
    90,
    91,
    92,
    93,
    95,
    97,
    99,
    98,
    97,
    101,
    102,
  ];
  const start = Date.UTC(2026, 11, 21, 10) / 1000;
  return prices.map((p, i) => ({
    time: start + i * 300,
    open: p,
    high: p + 1,
    low: i === prices.length - 1 ? 100 : p - 1,
    close: p,
  }));
}
function native(executable) {
  const base = fixture();
  const deep = base.map((b) => ({ ...b }));
  deep.at(-3).low = 90;
  const missed = [
    ...base.slice(0, -1),
    ...Array.from({ length: 6 }, (_, i) => ({
      time: base.at(-1).time + i * 300,
      open: 101,
      high: 102,
      low: 101,
      close: 101,
    })),
  ];
  const gap = base.filter((_, i) => i !== 137);
  let seed = 42,
    price = 100;
  const random = Array.from({ length: 2500 }, (_, i) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    price = Math.max(10, price + ((seed % 201) - 100) / 100);
    price = Math.round(price * 100) / 100;
    return {
      time: base[0].time + i * 300 + (i >= 1300 ? 600 : 0),
      open: price,
      high: price + 0.5,
      low: price - 0.5,
      close: price,
    };
  });
  let count = 0;
  const outcomes = [];
  for (const bars of [base, deep, missed, gap, random]) {
    const input = bars.map((b) => [b.time, b.open, b.high, b.low, b.close].join(' ')).join('\n');
    const raw = execFileSync(executable, { input, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    const events = compare(bars, raw);
    count += events.length;
    outcomes.push(events);
  }
  for (const kind of ['breakout', 'retest', 'breakout20'])
    assert.ok(
      outcomes[0].some((e) => e[1] === kind && e[2] === 'setup'),
      kind,
    );
  assert.ok(outcomes[1].some((e) => e[2] === 'handle too deep'));
  assert.ok(outcomes[2].some((e) => e[2] === 'missed retest'));
  assert.ok(!outcomes[3].some((e) => e[1] === 'breakout' && e[2] === 'setup'));
  console.log('Native detector parity passed: five datasets, ' + count + ' audit events.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [first, second] = process.argv.slice(2);
  if (first === '--native' && second) native(second);
  else if (first && second) {
    const bars = validateBars(csv(readFileSync(first, 'utf8'), barHeader));
    assert.ok(bars.length >= 121, 'At least 121 closed bars required for parity review');
    const events = csv(readFileSync(second, 'utf8'), eventHeader);
    const expectedEvents = compare(bars, events.map((row) => row.join(',')).join('\n'));
    console.log(
      'Tester export parity passed: ' +
        bars.length +
        ' bars, ' +
        expectedEvents.length +
        ' audit events.',
    );
    console.log(
      'Signal parity only. Tick model, UTC mapping, news eligibility and fill/cost assumptions require independent evidence.',
    );
  } else
    throw new Error(
      'Usage: node scripts/verify-atc001-research.mjs BARS.csv EVENTS.csv | --native EXECUTABLE',
    );
}
