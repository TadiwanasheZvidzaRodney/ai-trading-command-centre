import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyShadow, HEADER } from './verify-atc-shadow.mjs';
const scan =
  'ATC-SHADOW/1,scan,,1800000000,,,,,blocked,local checks passed,research qualification unresolved';
const candidate =
  'ATC-SHADOW/1,candidate,ATC-001/1.0.0:XAUUSD:breakout:1800000000:1799999700,1800000000,breakout,continuation,3000,2990,blocked,local checks passed,research qualification unresolved';
const gap = 'ATC-SHADOW/1,gap,,1800000300,,,,,blocked,history gap,closed history unavailable';
const body = (...rows) => [HEADER, ...rows].join('\n');
test('shadow audits scans, gaps and blocked candidates', () => {
  const r = verifyShadow([body(scan, candidate, gap)]);
  assert.equal(r.scans, 1);
  assert.equal(r.gaps, 1);
  assert.equal(r.blocked, 1);
  assert.equal(r.qualification, 'not-qualified');
});
test('never accepts sent or qualified decisions', () => {
  assert.throws(() => verifyShadow([body(scan, candidate.replace('blocked', 'sent'))]));
  assert.throws(() =>
    verifyShadow([body(scan, candidate.replace('research qualification unresolved', 'approved'))]),
  );
});
test('rejects duplicate, orphan or malformed candidate', () => {
  assert.throws(() => verifyShadow([body(scan, candidate), body(scan, candidate)]));
  assert.throws(() => verifyShadow([body(candidate)]));
  assert.throws(() => verifyShadow([body(gap.replace('1800000300', '1800000000'), candidate)]));
  assert.throws(() => verifyShadow([body(scan, candidate.replace('2990', '4000'))]));
});
test('unavailable and stale quote gates remain blocked', () => {
  for (const reason of [
    'quote stale',
    'terminal disconnected',
    'spread limit',
    'clock unverified',
  ]) {
    assert.equal(
      verifyShadow([
        body(
          scan,
          candidate.replace(
            'local checks passed,research qualification unresolved',
            reason + ',' + reason,
          ),
        ),
      ]).blocked,
      1,
    );
  }
});
