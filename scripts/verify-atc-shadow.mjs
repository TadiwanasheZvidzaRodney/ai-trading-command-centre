// Offline audit only. Never interprets a shadow candidate as an executed trade.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import process from 'node:process';
import console from 'node:console';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { csv } from './verify-atc001-research.mjs';

export const HEADER =
  'version,record,signal_id,utc_seconds,kind,context,rim,floor,status,local_gate,reason';
const gates = [
  'local checks passed',
  'shadow disabled',
  'not demo',
  'account binding mismatch',
  'terminal disconnected',
  'clock unverified',
  'quote invalid',
  'quote stale',
  'spread limit',
  'existing account exposure',
  'history gap',
];
export function verifyShadow(exports) {
  assert.ok(Array.isArray(exports) && exports.length > 0, 'at least one export required');
  const ids = new Set(),
    reasons = {};
  let scans = 0,
    gaps = 0,
    candidates = 0,
    halts = 0;
  for (const body of exports) {
    let previous = 0,
      scanTime = 0,
      activeScan = false,
      halted = false;
    for (const [version, record, id, time, kind, context, rim, floor, status, local, reason] of csv(
      body,
      HEADER,
    )) {
      assert.equal(version, 'ATC-SHADOW/1');
      assert.equal(status, 'blocked', 'shadow cannot execute');
      assert.ok(!halted, 'record after emergency halt');
      assert.ok(
        gates.includes(local) || (record === 'halt' && local === 'emergency halt'),
        'invalid local gate',
      );
      const t = Number(time);
      assert.ok(
        /^\d+$/.test(time) && Number.isSafeInteger(t) && t > 0 && t >= previous && t % 300 === 0,
        'invalid time/order',
      );
      previous = t;
      if (record === 'halt') {
        assert.equal(local, 'emergency halt');
        assert.ok(!id && !kind && !context && !rim && !floor);
        assert.ok(
          [
            'shadow disabled',
            'demo/account binding changed',
            'terminal disconnected',
            'clock unverified',
            'existing account exposure',
            'broker clock moved backward',
            'journal write failed',
            'detector capacity exceeded',
          ].includes(reason),
          'invalid emergency reason',
        );
        halted = true;
        halts++;
        continue;
      }
      if (record === 'gap') {
        assert.ok(
          t > scanTime &&
            local === 'history gap' &&
            [
              'no replay after missed bars',
              'closed history unavailable',
              'noncontiguous or invalid warmup',
            ].includes(reason),
        );
        assert.ok(!id && !kind && !context && !rim && !floor);
        gaps++;
        activeScan = false;
        scanTime = t;
        continue;
      }
      assert.equal(
        reason,
        local === 'local checks passed' ? 'research qualification unresolved' : local,
        'decision does not fail closed',
      );
      if (record === 'scan') {
        assert.ok(t > scanTime && !id && !kind && !context && !rim && !floor, 'invalid scan');
        scans++;
        activeScan = true;
        scanTime = t;
        continue;
      }
      assert.equal(record, 'candidate');
      assert.ok(activeScan && t === scanTime, 'candidate without current scan');
      assert.ok(['breakout', 'retest'].includes(kind));
      assert.ok(['continuation', 'reversal', 'unclear'].includes(context));
      const pieces = id.split(':');
      assert.ok(
        pieces.length === 5 &&
          pieces[0] === 'ATC-001/1.0.0' &&
          /^[A-Za-z0-9._-]+$/.test(pieces[1]) &&
          pieces[2] === kind &&
          pieces[3] === time &&
          /^\d+$/.test(pieces[4]),
        'invalid signal identifier',
      );
      assert.ok(!ids.has(id), 'duplicate candidate');
      ids.add(id);
      assert.ok(
        Number.isFinite(Number(rim)) &&
          Number.isFinite(Number(floor)) &&
          Number(floor) > 0 &&
          Number(rim) > Number(floor),
        'invalid setup bounds',
      );
      candidates++;
      reasons[reason] = (reasons[reason] ?? 0) + 1;
    }
  }
  return {
    schema: 'ATC-SHADOW-AUDIT/1',
    files: exports.length,
    scans,
    gaps,
    halts,
    candidates,
    blocked: candidates,
    reasons,
    qualification: 'not-qualified',
    note: 'Local observational records only; not authenticated execution or broker evidence.',
  };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2);
  assert.ok(files.length, 'Usage: node scripts/verify-atc-shadow.mjs JOURNAL.csv [JOURNAL.csv...]');
  console.log(
    JSON.stringify(
      verifyShadow(
        files.map((p) => {
          assert.ok(statSync(p).size <= 16 * 1024 * 1024, 'journal too large');
          return readFileSync(p, 'utf8');
        }),
      ),
      null,
      2,
    ),
  );
}
