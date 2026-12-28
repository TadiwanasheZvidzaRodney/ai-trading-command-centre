// Tester-only research: verify the requested chunk schedule, then replay offline.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import console from 'node:console';
import { csv } from './verify-atc001-research.mjs';
import { kinds, summarize, validateConfig } from './atc001-tick-simulation.mjs';

export const DAY = 86400;
const header =
  'version,symbol,offset_minutes,offset_from,offset_until,tick_size,ticks,bars,events,failed,reason,export_ticks,terminal_build';
export const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
export const writeJson = (p, value) =>
  writeFileSync(p, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
export function validateSchedule(s) {
  assert.ok(s && typeof s.symbol === 'string' && s.symbol.length, 'symbol');
  assert.ok(Number.isSafeInteger(s.offsetMinutes) && Math.abs(s.offsetMinutes) <= 840, 'offset');
  const { fromBroker, untilBroker, chunkDays } = s;
  assert.ok(
    Number.isSafeInteger(fromBroker) &&
      fromBroker > 0 &&
      fromBroker % DAY === 0 &&
      Number.isSafeInteger(untilBroker) &&
      untilBroker % DAY === 0 &&
      untilBroker > fromBroker &&
      untilBroker - fromBroker <= 180 * DAY,
    'bounded broker day schedule',
  );
  assert.ok(Number.isSafeInteger(chunkDays) && chunkDays >= 5 && chunkDays <= 20, 'chunk days');
  return s;
}
export function validateArchive(root, schedule) {
  const { symbol, offsetMinutes, fromBroker, untilBroker, chunkDays } = validateSchedule(schedule);
  const expected = [];
  for (let from = fromBroker; from < untilBroker; from += chunkDays * DAY) {
    const until = Math.min(from + chunkDays * DAY, untilBroker);
    expected.push({ from, until, name: 'chunk-' + from });
  }
  const actual = readdirSync(root, { withFileTypes: true });
  assert.deepEqual(
    actual.map((e) => e.name).sort(),
    expected.map((e) => e.name).sort(),
    'missing or unexpected chunk',
  );
  assert.ok(
    actual.every((e) => e.isDirectory()),
    'non-directory chunk',
  );
  return expected.map(({ from, until, name }) => {
    const directory = join(root, name);
    const p = (n) => join(directory, 'ATC-Research-' + n + '.csv');
    for (const n of ['ticks', 'bars', 'events', 'run']) assert.ok(existsSync(p(n)), 'missing ' + n);
    const rows = csv(readFileSync(p('run'), 'utf8'), header);
    assert.equal(rows.length, 1, 'incomplete manifest');
    const [
      version,
      sym,
      offset,
      a,
      b,
      tickSize,
      ticks,
      bars,
      events,
      failed,
      reason,
      exported,
      build,
    ] = rows[0];
    assert.equal(version, 'ATC-RESEARCH/1.1');
    assert.equal(sym, symbol);
    assert.equal(Number(offset), offsetMinutes);
    assert.equal(Number(a), from);
    assert.equal(Number(b), until);
    assert.ok(failed === '0' && reason === '1' && exported === '1', 'unsuccessful chunk');
    assert.ok(Number(tickSize) > 0 && Number.isFinite(Number(tickSize)), 'tick size');
    for (const [v, min, max] of [
      [ticks, 1, 10000000],
      [bars, 121, 5760],
      [events, 0, 1000000],
      [build, 1, 100000],
    ]) {
      assert.ok(/^\d+$/.test(v) && Number(v) >= min && Number(v) <= max, 'manifest counts');
    }
    return {
      directory,
      fromBroker: from,
      untilBroker: until,
      ticks: Number(ticks),
      bars: Number(bars),
      events: Number(events),
    };
  });
}
export function replayArchive(root, schedule, config) {
  validateConfig(config);
  assert.equal(config.signalWindow, undefined, 'archive replay cannot filter signals');
  const chunks = validateArchive(root, schedule);
  const scratch = mkdtempSync(join(tmpdir(), 'atc-archive-'));
  try {
    const cfg = join(scratch, 'config.json');
    writeJson(cfg, config);
    const reports = chunks.map((c, i) => {
      const out = join(scratch, i + '.json');
      const child = spawnSync(
        process.execPath,
        [
          fileURLToPath(new URL('./simulate-atc001-research.mjs', import.meta.url)),
          c.directory,
          cfg,
          out,
        ],
        {
          encoding: 'utf8',
          timeout: 300000,
          maxBuffer: 1024 * 1024,
        },
      );
      assert.equal(
        child.status,
        0,
        'chunk replay failed: ' + (child.stderr || child.error || child.status),
      );
      const report = readJson(out);
      assert.equal(report.ticks, c.ticks);
      assert.equal(report.parity.bars, c.bars);
      assert.equal(report.parity.events, c.events);
      const offset = schedule.offsetMinutes * 60;
      assert.ok(
        report.firstTickMs >= (c.fromBroker - offset) * 1000 &&
          report.lastTickMs < (c.untilBroker - offset) * 1000,
        'ticks outside chunk',
      );
      console.log('Verified chunk', i + 1, '/', chunks.length, c.ticks, 'ticks');
      return {
        ...c,
        firstTickMs: report.firstTickMs,
        lastTickMs: report.lastTickMs,
        sourceHashes: report.sourceHashes,
        results: report.results,
      };
    });
    const group = (rows) =>
      Object.fromEntries(kinds.map((k) => [k, summarize(rows.filter((r) => r.kind === k))]));
    const horizons = [...new Set([30, 90, 180, (schedule.untilBroker - schedule.fromBroker) / DAY])]
      .sort((a, b) => a - b)
      .map((days) => {
        const from = schedule.untilBroker - days * DAY;
        const selected = reports.filter((r) => r.fromBroker >= from);
        if (!selected.length || selected[0].fromBroker !== from) return { days, available: false };
        const rows = selected.flatMap((r) => r.results);
        return {
          days,
          available: true,
          ticks: selected.reduce((n, r) => n + r.ticks, 0),
          bars: selected.reduce((n, r) => n + r.bars, 0),
          metrics: {
            exploratory: config.mode === 'exploratory' ? group(rows) : null,
            eligible: group(rows.filter((r) => r.eligibility.length === 0)),
          },
        };
      });
    return {
      schema: 'ATC-ARCHIVE/1',
      schedule,
      config,
      horizons,
      chunks: reports.map((r) => ({ ...r, directory: undefined })),
      limitations: [
        'Exact declared chunk schedule verified, not uninterrupted real tick coverage.',
        'Each chunk resets detector warmup and hypothetical positions; boundary positions remain unresolved.',
        'Historical offset, news calendar, tick source and costs require independent evidence.',
        'Hypothetical independent ledgers, not orders or portfolio results.',
      ],
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, schedule, config, output] = process.argv.slice(2);
  assert.ok(
    root && schedule && config && output,
    'Usage: node scripts/atc001-archive.mjs BATCH_DIR SCHEDULE.json CONFIG.json REPORT.json',
  );
  writeJson(output, replayArchive(root, readJson(schedule), readJson(config)));
}
