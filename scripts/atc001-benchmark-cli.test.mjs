import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { barHeader, eventHeader, expected, fixture } from './verify-atc001-research.mjs';

test(
  'benchmark CLI replays synthetic exports and refuses an existing report',
  { timeout: 60000 },
  () => {
    const root = mkdtempSync(join(tmpdir(), 'atc-bench-test-'));
    try {
      const rows = fixture();
      const start = rows[0].time;
      const until = rows.at(-1).time + 600;
      const split = until + 14400;
      const dirs = [0, split - start].map((delta, i) => {
        const dir = join(root, 'run-' + i);
        mkdirSync(dir);
        const bars = rows.map((b) => ({ ...b, time: b.time + delta }));
        const events = expected(bars);
        const csv = (name, header, data) =>
          writeFileSync(
            join(dir, 'ATC-Research-' + name + '.csv'),
            header + '\n' + data.map((row) => row.join(',')).join('\n') + '\n',
          );
        csv(
          'bars',
          barHeader,
          bars.map((b) => [
            b.time,
            b.open,
            b.high,
            b.low,
            b.close,
            (b.time + 300) * 1000,
            b.close,
            b.close + 1,
            1,
          ]),
        );
        csv('events', eventHeader, events);
        csv(
          'ticks',
          'time_msc,bid,ask',
          bars.map((b) => [(b.time + 300) * 1000, b.close, b.close + 1]),
        );
        csv(
          'run',
          'version,symbol,offset_minutes,offset_from,offset_until,tick_size,ticks,bars,events,failed,reason,export_ticks,terminal_build',
          [
            [
              'ATC-RESEARCH/1.1',
              'SYNTHETIC',
              0,
              start + delta,
              until + delta,
              1,
              bars.length,
              bars.length,
              events.length,
              0,
              1,
              1,
              1,
            ],
          ],
        );
        return dir;
      });
      const plan = JSON.parse(
        readFileSync(
          new URL('../mt5/Fixtures/research-benchmark.example.json', import.meta.url),
          'utf8',
        ),
      );
      plan.splitUtc = split;
      plan.baseline.maxGapMs = 300000;
      plan.baseline.delayMs = 0;
      const config = join(root, 'plan.json'),
        out = join(root, 'report.json');
      writeFileSync(config, JSON.stringify(plan));
      const script = fileURLToPath(new URL('./benchmark-atc001-research.mjs', import.meta.url));
      const r = spawnSync(process.execPath, [script, config, out, ...dirs], {
        encoding: 'utf8',
        timeout: 55000,
      });
      assert.equal(r.status, 0, r.stderr);
      const report = JSON.parse(readFileSync(out, 'utf8'));
      assert.equal(report.schema, 'ATC-BENCHMARK/1');
      assert.equal(report.evaluations.length, 9);
      assert.equal(report.runs.length, 2);
      assert.ok(report.evaluations[0].rows.train.length > 0);
      assert.ok(report.evaluations[0].rows.holdout.length > 0);
      assert.ok(
        report.evaluations[0].rows.train.every(
          (row) => row.signalTime < split - report.embargoSeconds,
        ),
      );
      assert.ok(report.evaluations[0].rows.holdout.every((row) => row.signalTime >= split));
      assert.ok(Object.values(report.qualification).every((q) => q.status === 'not-qualified'));
      assert.ok(report.horizons.every((h) => h.metrics === null));
      const duplicate = spawnSync(process.execPath, [script, config, out, ...dirs], {
        encoding: 'utf8',
      });
      assert.notEqual(duplicate.status, 0);
      assert.match(duplicate.stderr, /report already exists/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
